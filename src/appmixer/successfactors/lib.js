'use strict';

const crypto = require('crypto');
const pathModule = require('path');
const saml = require('./saml');

// SAP SuccessFactors OData V2 API.
// API guide: https://help.sap.com/docs/SAP_SUCCESSFACTORS_PLATFORM/d599f15995d348a1b45ba5603e2aba9b/84bd9001b3f04142a5635c3b5347f59d.html
//
// Every customer tenant lives on the API server of its data center (https://api17.sapsf.com,
// https://api-eu10.hr.cloud.sap, ...). The account stores that server, and every request -
// the token request with the signed assertion included - goes only to it. The host is checked
// against SAP's API server domains before any request (List of SAP SuccessFactors API Servers,
// KBA 2215682), so a typo or "evil.example/x?" can never receive the token.

const DEFAULT_PREFIX = 'successfactors-objects-export';

const API_HOST_SUFFIXES = [
    '.sapsf.com',
    '.sapsf.eu',
    '.sapsf.cn',
    '.successfactors.com',
    '.successfactors.eu',
    '.hr.cloud.sap'
];
const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

const ODATA_PATH = '/odata/v2';

// OData V2 JSON puts the entity URI and type of a record under this key.
const METADATA_KEY = '__metadata';

// Usage-tracking headers SAP asks integrations to send ("Best Practices for API Integration" in
// the Basic Authentication deprecation notice). The values are free text.
const USAGE_HEADERS = {
    'successfactors-sourcetype': 'Appmixer',
    'X-SF-Process-Name': 'Appmixer'
};

// OData V2 page size: the default and the maximum of $top is 1000.
const MAX_PAGE_SIZE = 1000;

// Rate limits are tenant-wide (600 requests/minute for all integrations together). A 429 carries
// Retry-After (60 s for per-minute policies). Short waits are absorbed here, longer ones fail the
// call with a clear message and the engine retries the message later.
const MAX_429_RETRIES = 2;
const MAX_429_WAIT_SECONDS = 20;

// $metadata is limited to 25 requests/minute per tenant, so entity lists and entity fields are
// cached for an hour; inspector sources fire in bursts and share the cache through a lock.
const METADATA_CACHE_TTL = 60 * 60 * 1000;
const SOURCE_CACHE_TTL = 60 * 60 * 1000;

// Token re-minted after a 401 is kept for slightly less than SAP's 24 hours.
const TOKEN_SAFETY_SECONDS = 5 * 60;

// Polling triggers.
const TRIGGER_MAX_PAGES = 5;
const TRIGGER_KNOWN_LIMIT = 500;
const DEFAULT_POLL_MINUTES = 15;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

const cancelError = (context, message) => {

    const ErrorClass = (context && context.CancelError) || Error;
    return new ErrorClass(message);
};

// API server ------------------------------------------------------------------------------------

/**
 * The https origin of the account's API server. Accepts "api17.sapsf.com" or a URL such as
 * "https://api17.sapsf.com" (a trailing path is ignored). Throws before any request when the host
 * is not an SAP SuccessFactors API server.
 * @param {string} apiServer as typed by the user
 * @returns {string} e.g. https://api17.sapsf.com
 */
const apiOrigin = (apiServer) => {

    const invalid = () => new Error(
        'Invalid API Server URL. Enter the API server of your data center, e.g. https://api17.sapsf.com ' +
        'or https://api-eu10.hr.cloud.sap (see "List of SAP SuccessFactors API Servers").'
    );
    if (typeof apiServer !== 'string' || !apiServer.trim()) {
        throw invalid();
    }
    const value = apiServer.trim();
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
    let parsed;
    try {
        parsed = new URL(candidate);
    } catch (err) {
        throw invalid();
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
        throw invalid();
    }
    const host = parsed.hostname.toLowerCase();
    if (!HOST_PATTERN.test(host) || !API_HOST_SUFFIXES.some(suffix => host.endsWith(suffix))) {
        throw invalid();
    }
    return `https://${host}`;
};

/**
 * The origin of the connected account, as a CancelError when the stored value is invalid.
 */
const accountOrigin = (context) => {

    try {
        return apiOrigin(context.auth && context.auth.apiServer);
    } catch (err) {
        throw cancelError(context, err.message);
    }
};

const tokenUrl = (apiServer) => `${apiOrigin(apiServer)}/oauth/token`;

// Token -----------------------------------------------------------------------------------------

/**
 * Human readable reason from an OAuth or OData error response. Never includes the request.
 */
const errorDetail = (data) => {

    if (!data) {
        return '';
    }
    if (typeof data === 'string') {
        return data.slice(0, 500);
    }
    if (data.error) {
        const { code, message } = data.error;
        const text = message && typeof message === 'object' ? message.value : message;
        return [code, text].filter(Boolean).join(': ');
    }
    if (data.errorMessage || data.error_description) {
        return String(data.errorMessage || data.error_description);
    }
    try {
        return JSON.stringify(data).slice(0, 500);
    } catch (err) {
        return '';
    }
};

/**
 * Sign an assertion and exchange it for a bearer token.
 *
 * POST https://<api-server>/oauth/token (form-encoded): company_id, client_id,
 * grant_type=urn:ietf:params:oauth:grant-type:saml2-bearer, assertion, new_token=true.
 * https://help.sap.com/docs/SAP_SUCCESSFACTORS_PLATFORM/d599f15995d348a1b45ba5603e2aba9b/223bc880027b4da7983e2f60c49d3992.html
 *
 * The assertion and the private key never appear in an error or a log: a failed request is
 * rethrown as a new Error that carries only SAP's error text, not the HTTP client's request.
 * @param {object} context any context with httpRequest
 * @param {{apiServer: string, companyId: string, apiKey: string, userId: string, privateKey: string}} creds
 * @returns {Promise<{token: string, expires: number}>} expires in seconds
 */
const mintToken = async (context, creds) => {

    const { apiServer, companyId, apiKey, userId, privateKey } = creds || {};
    for (const [label, value] of [
        ['API Server URL', apiServer], ['Company ID', companyId], ['API Key', apiKey],
        ['User ID', userId], ['Private Key', privateKey]
    ]) {
        if (typeof value !== 'string' || !value.trim()) {
            throw new Error(`${label} is required.`);
        }
    }
    const url = tokenUrl(apiServer);
    const assertion = saml.createSignedAssertion({
        tokenUrl: url,
        userId: userId.trim(),
        apiKey: apiKey.trim(),
        privateKey
    });

    let response;
    try {
        response = await context.httpRequest({
            method: 'POST',
            url,
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json',
                ...USAGE_HEADERS
            },
            data: new URLSearchParams({
                company_id: companyId.trim(),
                client_id: apiKey.trim(),
                grant_type: 'urn:ietf:params:oauth:grant-type:saml2-bearer',
                assertion,
                new_token: 'true'
            }).toString()
        });
    } catch (err) {
        const status = err && err.response && err.response.status;
        const detail = errorDetail(err && err.response && err.response.data);
        let hint = '';
        if (/VERIFY_SAML_ASSERTION/.test(detail)) {
            hint = ' The private key does not match the X.509 certificate registered for this API key.';
        } else if (/API_KEY_NOT_EXIST|CLIENT_NOT_EXIST|API_KEY_DISABLED/.test(detail)) {
            hint = ' Check the API Key in Admin Center > Manage OAuth2 Client Applications.';
        } else if (/COMPANY_NOT_EXIST|COMPANY_INACTIVE/.test(detail)) {
            hint = ' Check the Company ID and that the API server belongs to its data center.';
        } else if (/VALIDATE_SAML_ASSERTION/.test(detail)) {
            hint = ' The assertion was rejected (issuer, audience or recipient). Check that the API server is the ' +
                'one of your data center.';
        }
        const error = new Error(
            `SAP SuccessFactors did not issue an access token${status ? ` (HTTP ${status})` : ''}` +
            `${detail ? `: ${detail}` : ''}.${hint}`
        );
        error.status = status;
        throw error;
    }

    const data = response && response.data;
    if (!data || !data.access_token) {
        throw new Error('SAP SuccessFactors did not return an access token.');
    }
    const expiresIn = Number(data.expires_in);
    return {
        token: data.access_token,
        expires: expiresIn > 0 ? expiresIn : 24 * 60 * 60
    };
};

const credentialsOf = (auth) => ({
    apiServer: auth && auth.apiServer,
    companyId: auth && auth.companyId,
    apiKey: auth && auth.apiKey,
    userId: auth && auth.userId,
    privateKey: auth && auth.privateKey
});

const reMintedTokenKey = (auth, staleToken) => 'successfactors-token-' + hash([
    auth && auth.apiServer, auth && auth.companyId, auth && auth.apiKey, auth && auth.userId, staleToken || ''
]);

/**
 * The bearer token for a request. The engine keeps the account's token fresh (auth.js validate()
 * returns it with its lifetime). When SAP rejected that token (revoked, or the account was saved
 * without one) a token minted after the 401 is cached per account and per rejected token, so the
 * calls that follow do not mint again.
 */
const currentToken = async (context) => {

    const auth = context.auth || {};
    const cached = await context.staticCache.get(reMintedTokenKey(auth, auth.token));
    if (cached) {
        return cached;
    }
    if (auth.token) {
        return auth.token;
    }
    return reMint(context);
};

const reMint = async (context) => {

    const auth = context.auth || {};
    const { token, expires } = await mintToken(context, credentialsOf(auth));
    const ttl = Math.max(expires - TOKEN_SAFETY_SECONDS, 60) * 1000;
    await context.staticCache.set(reMintedTokenKey(auth, auth.token), token, ttl);
    return token;
};

// Requests --------------------------------------------------------------------------------------

/**
 * An Error with SAP's message. 400/403/404 are not retried (CancelError): they do not get better
 * by repeating the same request. A 403 or an empty answer is often the API user's role-based
 * permissions, so the message says where to look.
 */
const apiError = (context, err) => {

    const response = err && err.response;
    if (!response) {
        return err;
    }
    const status = response.status;
    const detail = errorDetail(response.data);
    let message = `SAP SuccessFactors API error (HTTP ${status})${detail ? `: ${detail}` : ''}`;
    if (status === 403) {
        message += '. Check the role-based permissions of the API user (Admin Center > Manage Permission Roles).';
    }
    const error = [400, 403, 404, 405].includes(status) ? cancelError(context, message) : new Error(message);
    error.status = status;
    error.response = { status, data: response.data, headers: response.headers };
    return error;
};

/**
 * context.httpRequest to the account's API server with the bearer token, JSON, the usage
 * headers, one re-mint on 401 and Retry-After on 429.
 * @param {object} context component context
 * @param {object} options httpRequest options; `path` (relative to the origin) or `url` (absolute,
 *   already pinned to the origin by the caller)
 * @returns {Promise<object>} the httpRequest response
 */
const request = async (context, options) => {

    const { path, url, headers = {}, ...rest } = options;
    const target = url || `${accountOrigin(context)}${path}`;

    let token = await currentToken(context);
    let reMinted = false;
    for (let attempt = 0; ; attempt++) {
        try {
            return await context.httpRequest({
                method: 'GET',
                ...rest,
                url: target,
                headers: {
                    'Accept': 'application/json',
                    ...USAGE_HEADERS,
                    ...headers,
                    'Authorization': `Bearer ${token}`
                }
            });
        } catch (err) {
            const status = err && err.response && err.response.status;
            if (status === 401 && !reMinted) {
                reMinted = true;
                token = await reMint(context);
                continue;
            }
            if (status === 429) {
                const responseHeaders = err.response.headers || {};
                const retryAfter = parseInt(responseHeaders['retry-after'], 10);
                const wait = Number.isFinite(retryAfter) ? retryAfter : MAX_429_WAIT_SECONDS;
                if (attempt < MAX_429_RETRIES && wait <= MAX_429_WAIT_SECONDS) {
                    await sleep(wait * 1000);
                    continue;
                }
                const error = new Error(
                    'SAP SuccessFactors rate limit reached: the tenant allows about 600 API requests per minute ' +
                    `for all integrations together${responseHeaders['ratelimit-policy'] ? ` (${responseHeaders['ratelimit-policy']})` : ''}. ` +
                    `Retry after ${wait} seconds.`
                );
                error.status = 429;
                throw error;
            }
            throw apiError(context, err);
        }
    }
};

// OData helpers ---------------------------------------------------------------------------------

/**
 * An entity set name (User, EmpJob, cust_MyObject). Checked before it becomes part of the path.
 */
const entitySetName = (context, value, label = 'Entity') => {

    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) {
        throw cancelError(context, `${label} is required!`);
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(text)) {
        throw cancelError(context, `${label} must be an OData entity set name such as User or EmpJob, got "${value}".`);
    }
    return text;
};

const quote = (value) => `'${String(value).replace(/'/g, '\'\'')}'`;

/**
 * A filter literal for an ID that is numeric (Edm.Int64) on most tenants: digits stay a number,
 * anything else is quoted.
 */
const numericOrQuoted = (value) => {

    const text = String(value).trim();
    return /^\d+$/.test(text) ? text : quote(text);
};

/**
 * The key predicate between the parentheses of Entity(<key>), percent-encoded for the path.
 *   admin                       -> 'admin'   (a bare word is a string key)
 *   '123'                       -> '123'
 *   123 / 123L                  -> 123 / 123L (numeric keys)
 *   userId='x',startDate=datetime'2020-01-01T00:00:00'  (composite keys, as typed)
 *   ('admin')                   -> 'admin'   (outer parentheses are dropped)
 */
const keyPredicate = (context, value, label = 'Key') => {

    let text = value === undefined || value === null ? '' : String(value).trim();
    if (text.startsWith('(') && text.endsWith(')')) {
        text = text.slice(1, -1).trim();
    }
    if (!text) {
        throw cancelError(context, `${label} is required!`);
    }
    if (/[\u0000-\u001f]/.test(text)) {
        throw cancelError(context, `${label} contains control characters.`);
    }
    const predicate = /['=]/.test(text) || /^-?\d+L?$/.test(text) ? text : quote(text);
    return encodeURIComponent(predicate)
        .replace(/%3D/gi, '=')
        .replace(/%2C/gi, ',')
        .replace(/%3A/gi, ':');
};

/**
 * YYYY-MM-DD from a date input (a date or an ISO date-time; the date part is used as typed).
 */
const dateParam = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (!match) {
        throw cancelError(context, `${label} must be a date in the format YYYY-MM-DD, got "${value}".`);
    }
    return match[1];
};

const toDate = (context, value, label) => {

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        throw cancelError(context, `${label} must be a date and time, got "${value}".`);
    }
    return date;
};

/**
 * Filter literal for an Edm.DateTimeOffset property: datetimeoffset'2026-11-16T00:00:00Z'.
 */
const dateTimeOffsetLiteral = (date) => `datetimeoffset'${date.toISOString().replace(/\.\d{3}Z$/, 'Z')}'`;

/**
 * Filter literal for an Edm.DateTime property: datetime'2026-11-16T00:00:00'. Edm.DateTime has no
 * time zone; SAP reads it in the API server's time zone (UTC on migrated data centers).
 */
const dateTimeLiteral = (date) => `datetime'${date.toISOString().replace(/(\.\d{3})?Z$/, '')}'`;

/**
 * Join filter expressions with "and", each in parentheses.
 */
const andFilters = (...filters) => {

    const parts = filters
        .filter(filter => typeof filter === 'string' && filter.trim())
        .map(filter => filter.trim());
    if (parts.length <= 1) {
        return parts[0];
    }
    return parts.map(part => `(${part})`).join(' and ');
};

/**
 * Comma-separated list of property names ($select, $expand, $orderby items are checked loosely:
 * letters, digits, "_", "/" for navigation paths, and " asc"/" desc" in $orderby).
 */
const fieldList = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const items = (Array.isArray(value) ? value : String(value).split(','))
        .map(item => String(item).trim())
        .filter(Boolean);
    for (const item of items) {
        if (!/^[A-Za-z_][A-Za-z0-9_/]*(?: (?:asc|desc))?$/i.test(item)) {
            throw cancelError(context, `${label} must be a comma-separated list of property names, got "${item}".`);
        }
    }
    return items.length ? items.join(',') : undefined;
};

/**
 * The effective-dating parameters. Without any of them SAP applies asOfDate=today: history and
 * future-dated records are not returned. asOfDate cannot be combined with fromDate/toDate.
 */
const effectiveDating = (context, { asOfDate, fromDate, toDate: to }) => {

    const result = {
        asOfDate: dateParam(context, asOfDate, 'As Of Date'),
        fromDate: dateParam(context, fromDate, 'From Date'),
        toDate: dateParam(context, to, 'To Date')
    };
    if (result.asOfDate && (result.fromDate || result.toDate)) {
        throw cancelError(context, 'As Of Date cannot be combined with From Date or To Date. Use one or the other.');
    }
    return result;
};

/**
 * Query string for an OData request. Keys keep their "$", values are percent-encoded.
 * @param {object} params e.g. { $filter, $select, $top, asOfDate }
 * @returns {string}
 */
const queryString = (params) => {

    return Object.entries({ $format: 'json', ...params })
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
        .join('&');
};

const odataPath = (resource, params) => `${ODATA_PATH}/${resource}?${queryString(params)}`;

/**
 * Records of an OData V2 JSON answer: d.results for a collection, d for a single entity.
 */
const resultsOf = (data) => {

    const d = data && data.d;
    if (!d) {
        return [];
    }
    if (Array.isArray(d.results)) {
        return d.results;
    }
    if (Array.isArray(d)) {
        return d;
    }
    return [d];
};

const ODATA_DATE = /^\/Date\((-?\d+)(?:([+-])(\d{4}))?\)\/$/;

/**
 * "/Date(1398190210000)/" (Edm.DateTime) and "/Date(1398190210000+0000)/" (Edm.DateTimeOffset)
 * as an ISO string. The milliseconds are UTC for both; Edm.DateTime values are in the API
 * server's time zone (UTC on migrated data centers).
 * @returns {string|null} null when the value is not an OData date
 */
const parseODataDate = (value) => {

    if (typeof value !== 'string') {
        return null;
    }
    const match = value.match(ODATA_DATE);
    if (!match) {
        return null;
    }
    const date = new Date(Number(match[1]));
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/**
 * A record as flows want it: no __metadata, no deferred navigation stubs, expanded collections
 * as plain arrays and OData dates as ISO strings.
 */
const cleanRecord = (value) => {

    if (Array.isArray(value)) {
        return value.map(cleanRecord);
    }
    if (typeof value === 'string') {
        const iso = parseODataDate(value);
        return iso === null ? value : iso;
    }
    if (!value || typeof value !== 'object') {
        return value;
    }
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === '__deferred') {
        return undefined;
    }
    if (Array.isArray(value.results) && keys.every(key => ['results', '__next', '__count'].includes(key))) {
        return cleanRecord(value.results);
    }
    const result = {};
    for (const key of keys) {
        if (key === METADATA_KEY) {
            continue;
        }
        const cleaned = cleanRecord(value[key]);
        if (cleaned !== undefined) {
            result[key] = cleaned;
        }
    }
    return result;
};

/**
 * The key part of a record's __metadata.uri, e.g. "User('admin')". Used to deduplicate records.
 */
const recordKey = (record) => {

    const metadata = record && record[METADATA_KEY];
    const uri = metadata && metadata.uri;
    if (typeof uri !== 'string') {
        return null;
    }
    const index = uri.indexOf(`${ODATA_PATH}/`);
    return index === -1 ? uri : uri.slice(index + ODATA_PATH.length + 1);
};

const asArray = (value) => {

    if (Array.isArray(value)) {
        return value;
    }
    if (value && Array.isArray(value.results)) {
        return value.results;
    }
    return value && typeof value === 'object' ? [value] : [];
};

/**
 * One page of an entity set.
 * @param {object} context
 * @param {string} entity entity set name (checked)
 * @param {object} query { filter, select, expand, orderby, top, skip, asOfDate, fromDate, toDate, params }
 * @returns {Promise<object[]>} raw records (with __metadata)
 */
const queryEntity = async (context, entity, query = {}) => {

    const { filter, select, expand, orderby, top, skip, asOfDate, fromDate, toDate: to, params = {} } = query;
    const { data } = await request(context, {
        method: 'GET',
        path: odataPath(entity, {
            $filter: filter,
            $select: select,
            $expand: expand,
            $orderby: orderby,
            $top: top,
            $skip: skip,
            asOfDate,
            fromDate,
            toDate: to,
            ...params
        })
    });
    return resultsOf(data);
};

/**
 * One entity by key.
 * @returns {Promise<object>} raw record
 */
const getEntity = async (context, entity, key, query = {}) => {

    const { select, expand, asOfDate, fromDate, toDate: to } = query;
    const { data } = await request(context, {
        method: 'GET',
        path: odataPath(`${entity}(${key})`, { $select: select, $expand: expand, asOfDate, fromDate, toDate: to })
    });
    const [record] = resultsOf(data);
    if (!record) {
        throw cancelError(context, `No ${entity} record found for the key ${decodeURIComponent(key)}.`);
    }
    return record;
};

// Upsert ----------------------------------------------------------------------------------------

/**
 * Upsert answers HTTP 200 even when a record failed; each entry has status OK or ERROR.
 * https://help.sap.com/docs/SAP_SUCCESSFACTORS_PLATFORM/d599f15995d348a1b45ba5603e2aba9b/767e36cccd9c4b9988446fedbcf7ade8.html
 * @returns {object} the first result entry
 */
const checkUpsertResults = (context, data) => {

    const results = resultsOf(data);
    if (!results.length) {
        throw new Error('SAP SuccessFactors returned no upsert result.');
    }
    const failed = results.find(result => String(result.status || '').toUpperCase() === 'ERROR');
    if (failed) {
        const code = Number(failed.httpCode);
        const message = `SAP SuccessFactors rejected the record${code ? ` (HTTP ${code})` : ''}: ` +
            `${failed.message || 'no message'}`;
        // A rejected record (bad value, missing permission) fails the same way on a retry.
        throw code >= 500 ? new Error(message) : cancelError(context, message);
    }
    return results[0];
};

// Metadata and inspector sources ----------------------------------------------------------------

const accountCacheKey = (context, name) => 'successfactors-' + hash([
    name,
    context.auth && context.auth.apiServer,
    context.auth && context.auth.companyId,
    context.auth && context.auth.apiKey,
    context.auth && context.auth.userId
]);

/**
 * fetch() once per account and key within the TTL, behind a lock: a burst of inspector calls
 * makes one request.
 */
const cached = async (context, name, ttl, fetch) => {

    const key = accountCacheKey(context, name);
    let lock;
    try {
        lock = await context.lock(key, { ttl: 60 * 1000, retryDelay: 500, maxRetryCount: 60 });
        const hit = await context.staticCache.get(key);
        if (hit) {
            return hit;
        }
        const value = await fetch();
        await context.staticCache.set(key, value, ttl);
        return value;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
};

/**
 * Entity set names from the OData service document (GET /odata/v2/, d.EntitySets).
 * @returns {Promise<string[]>}
 */
const listEntitySets = async (context) => {

    return cached(context, 'entity-sets', SOURCE_CACHE_TTL, async () => {
        const { data } = await request(context, { method: 'GET', path: `${ODATA_PATH}/?$format=json` });
        const sets = data && data.d && Array.isArray(data.d.EntitySets) ? data.d.EntitySets : [];
        return sets.filter(name => typeof name === 'string').sort((a, b) => a.localeCompare(b));
    });
};

const xmlAttributes = (text) => {

    const attributes = {};
    const pattern = /([A-Za-z_:][\w:.-]*)="([^"]*)"/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
        attributes[match[1]] = match[2]
            .replace(/&quot;/g, '"').replace(/&apos;/g, '\'')
            .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    }
    return attributes;
};

/**
 * Properties of one entity type from an OData V2 $metadata (EDMX) document.
 * @param {string} xml
 * @param {string} entity
 * @returns {{name: string, type: string, label: string}[]}
 */
const parseEntityProperties = (xml, entity) => {

    if (typeof xml !== 'string') {
        return [];
    }
    const types = [];
    const typePattern = /<EntityType\b([^>]*)>([\s\S]*?)<\/EntityType>/g;
    let match;
    while ((match = typePattern.exec(xml)) !== null) {
        types.push({ name: xmlAttributes(match[1]).Name, body: match[2] });
    }
    const type = types.find(item => item.name === entity) || types[0];
    if (!type) {
        return [];
    }
    const properties = [];
    const propertyPattern = /<Property\b([^>]*?)\/?>/g;
    while ((match = propertyPattern.exec(type.body)) !== null) {
        const attributes = xmlAttributes(match[1]);
        if (attributes.Name) {
            properties.push({
                name: attributes.Name,
                type: attributes.Type || 'Edm.String',
                label: attributes['sap:label'] || attributes.Name
            });
        }
    }
    return properties;
};

/**
 * Properties of an entity from GET /odata/v2/<Entity>/$metadata, cached for an hour.
 */
const getEntityProperties = async (context, entity) => {

    return cached(context, `entity-properties-${entity}`, METADATA_CACHE_TTL, async () => {
        const { data } = await request(context, {
            method: 'GET',
            path: `${ODATA_PATH}/${entity}/$metadata`,
            headers: { 'Accept': 'application/xml' }
        });
        return parseEntityProperties(typeof data === 'string' ? data : String(data || ''), entity);
    });
};

const EDM_TO_SCHEMA = {
    'Edm.Boolean': { type: 'boolean' },
    'Edm.Byte': { type: 'integer' },
    'Edm.SByte': { type: 'integer' },
    'Edm.Int16': { type: 'integer' },
    'Edm.Int32': { type: 'integer' },
    // OData V2 JSON writes Int64 and Decimal as strings.
    'Edm.Int64': { type: 'string' },
    'Edm.Decimal': { type: 'string' },
    'Edm.Double': { type: 'number' },
    'Edm.Single': { type: 'number' },
    'Edm.DateTime': { type: 'string', format: 'date-time' },
    'Edm.DateTimeOffset': { type: 'string', format: 'date-time' }
};

/**
 * Output schema properties for the fields of an entity (variable picker of the generic
 * components). Returns {} when the metadata cannot be read: the record still flows through.
 */
const entityItemSchema = async (context, entity) => {

    if (!entity || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(entity).trim())) {
        return {};
    }
    let properties;
    try {
        properties = await getEntityProperties(context, String(entity).trim());
    } catch (err) {
        return {};
    }
    const schema = {};
    for (const property of properties) {
        schema[property.name] = {
            ...(EDM_TO_SCHEMA[property.type] || { type: 'string' }),
            title: property.label === property.name ? property.name : `${property.label} (${property.name})`
        };
    }
    return schema;
};

// Polling triggers ------------------------------------------------------------------------------

/**
 * Milliseconds of a raw OData date value, or NaN.
 */
const odataDateMs = (value) => {

    const iso = parseODataDate(value);
    if (iso !== null) {
        return new Date(iso).getTime();
    }
    return typeof value === 'string' ? new Date(value).getTime() : NaN;
};

/**
 * Filter literal for a cursor value as SAP returned it. "/Date(ms+0000)/" is an
 * Edm.DateTimeOffset and becomes datetimeoffset'...Z'; "/Date(ms)/" is an Edm.DateTime and becomes
 * datetime'...' - the same wall-clock value SAP wrote, so the comparison happens in the server's
 * own time zone either way.
 */
const cursorLiteral = (raw) => {

    const match = typeof raw === 'string' ? raw.match(ODATA_DATE) : null;
    const date = new Date(match ? Number(match[1]) : raw);
    if (Number.isNaN(date.getTime())) {
        return null;
    }
    return match && !match[2] ? dateTimeLiteral(date) : dateTimeOffsetLiteral(date);
};

/**
 * Whether the trigger's own polling interval has passed. The engine ticks every minute; the
 * tenant shares 600 requests/minute between all its integrations, so triggers poll less often.
 */
const isPollDue = (state, minutes) => {

    const interval = Math.max(Number(minutes) || DEFAULT_POLL_MINUTES, 1) * 60 * 1000;
    const last = Number(state && state.lastPollAt);
    // A few seconds of tolerance so a 1-minute interval does not skip every second engine tick.
    return !last || Date.now() - last >= interval - 5000;
};

/**
 * Run fn unless the previous tick of this component is still running.
 */
const withTickLock = async (context, fn) => {

    let lock;
    try {
        lock = await context.lock(`successfactors-tick-${context.componentId}`, {
            ttl: 5 * 60 * 1000,
            maxRetryCount: 0
        });
    } catch (err) {
        return;
    }
    try {
        return await fn();
    } finally {
        await lock.unlock();
    }
};

/**
 * Keep the newest entries of the known map (key -> timestamp as SAP returned it).
 */
const pruneKnown = (known) => {

    const entries = Object.entries(known);
    if (entries.length <= TRIGGER_KNOWN_LIMIT) {
        return known;
    }
    const ms = (value) => {
        const result = odataDateMs(value);
        return Number.isNaN(result) ? 0 : result;
    };
    entries.sort((a, b) => ms(b[1]) - ms(a[1]));
    return Object.fromEntries(entries.slice(0, TRIGGER_KNOWN_LIMIT));
};

const stamp = (value) => (value === undefined || value === null ? '' : String(value));

/**
 * Polling on a timestamp field ("lastModifiedDateTime", "createdDateTime").
 *
 * First run: remember the newest record and emit nothing (baseline). Later runs read the records
 * with field >= cursor, oldest first, a few pages at most, and emit each record whose key AND
 * a newer timestamp were not emitted before - not the key alone: an updated record keeps its key. The
 * field stays on the LEFT of the comparison: SAP then also searches the audit log, so a deleted
 * time slice of an effective-dated entity counts as a change. Such a match returns the current
 * record, whose own timestamp can be older than the cursor; the known map stops it from firing on
 * every poll.
 *
 * An empty answer keeps the state, so nothing is lost or re-fired after a degraded response.
 * @param {object} context
 * @param {object} spec
 * @param {string} spec.entity
 * @param {string} spec.field timestamp property
 * @param {string} [spec.filter] additional filter
 * @param {object} [spec.query] select / expand / params
 * @param {Function} [spec.keyOf] raw record -> dedupe key (default: __metadata.uri key)
 * @param {Function} spec.map raw record -> output
 * @param {string} [spec.port] output port, default 'out'
 */
const pollByTimestamp = async (context, spec) => {

    const { entity, field, filter, query = {}, keyOf = recordKey, map, port = 'out' } = spec;
    const state = context.state || {};
    const now = Date.now();

    if (!state.initialized) {
        const [newest] = await queryEntity(context, entity, {
            ...query,
            filter,
            orderby: `${field} desc`,
            top: 1
        });
        const known = {};
        if (newest) {
            known[keyOf(newest) || JSON.stringify(newest)] = stamp(newest[field]);
        }
        return context.saveState({
            initialized: true,
            cursor: newest ? newest[field] : null,
            known,
            lastPollAt: now
        });
    }

    const literal = state.cursor ? cursorLiteral(state.cursor) : null;
    const pageFilter = andFilters(filter, literal ? `${field} ge ${literal}` : null);
    const records = [];
    for (let page = 0; page < TRIGGER_MAX_PAGES; page++) {
        const items = await queryEntity(context, entity, {
            ...query,
            filter: pageFilter,
            orderby: `${field} asc`,
            top: MAX_PAGE_SIZE,
            skip: page ? page * MAX_PAGE_SIZE : undefined
        });
        records.push(...items);
        if (items.length < MAX_PAGE_SIZE) {
            break;
        }
    }

    if (!records.length) {
        return context.saveState({ ...state, lastPollAt: now });
    }

    let known = { ...(state.known || {}) };
    let cursor = state.cursor;
    let cursorMs = odataDateMs(cursor);
    for (const record of records) {
        const key = keyOf(record) || JSON.stringify(record);
        const raw = record[field];
        const ms = odataDateMs(raw);
        if (!Number.isNaN(ms) && (Number.isNaN(cursorMs) || ms > cursorMs)) {
            cursor = raw;
            cursorMs = ms;
        }
        if (Object.prototype.hasOwnProperty.call(known, key)) {
            // Emitted already with this timestamp or a newer one (the same record can come back
            // with an older timestamp through the audit log, or twice across shifting pages).
            const knownMs = odataDateMs(known[key]);
            const seen = Number.isNaN(knownMs) || Number.isNaN(ms) ? known[key] === stamp(raw) : knownMs >= ms;
            if (seen) {
                continue;
            }
        }
        known[key] = stamp(raw);
        await context.sendJson(map(record), port);
    }

    known = pruneKnown(known);
    return context.saveState({ initialized: true, cursor, known, lastPollAt: now });
};

/**
 * Polling on an ascending numeric ID (JobApplication.applicationId). Emits records with an ID
 * greater than the highest one seen; the first run only remembers the highest ID.
 */
const pollByNumericId = async (context, spec) => {

    const { entity, field, filter, query = {}, map, port = 'out' } = spec;
    const state = context.state || {};
    const now = Date.now();

    if (!state.initialized) {
        const [newest] = await queryEntity(context, entity, { ...query, filter, orderby: `${field} desc`, top: 1 });
        return context.saveState({
            initialized: true,
            maxId: newest ? String(newest[field]) : null,
            lastPollAt: now
        });
    }

    const idFilter = state.maxId && /^\d+$/.test(state.maxId) ? `${field} gt ${state.maxId}` : null;
    const pageFilter = andFilters(filter, idFilter);
    const records = [];
    for (let page = 0; page < TRIGGER_MAX_PAGES; page++) {
        const items = await queryEntity(context, entity, {
            ...query,
            filter: pageFilter,
            orderby: `${field} asc`,
            top: MAX_PAGE_SIZE,
            skip: page ? page * MAX_PAGE_SIZE : undefined
        });
        records.push(...items);
        if (items.length < MAX_PAGE_SIZE) {
            break;
        }
    }

    let maxId = state.maxId;
    for (const record of records) {
        const id = String(record[field]);
        if (!/^\d+$/.test(id)) {
            continue;
        }
        if (maxId && BigInt(id) <= BigInt(maxId)) {
            continue;
        }
        await context.sendJson(map(record), port);
        maxId = id;
    }
    return context.saveState({ initialized: true, maxId, lastPollAt: now });
};

/**
 * The newest record for a trigger's test(): read-only, no state.
 */
const fetchNewest = async (context, entity, field, filter, query = {}) => {

    const [newest] = await queryEntity(context, entity, { ...query, filter, orderby: `${field} desc`, top: 1 });
    return newest || null;
};

// Entity mappings -------------------------------------------------------------------------------

// User: standard platform fields present on every tenant. Without $select a User carries about 150
// fields, so the core set is selected and more can be added by the user. The manager is a
// navigation; its user ID is flattened into managerId.
const USER_FIELDS = [
    'userId', 'username', 'status', 'firstName', 'lastName', 'email', 'department', 'division', 'location',
    'title', 'jobCode', 'hireDate', 'empId', 'timeZone', 'lastModifiedDateTime'
];

// Every User status: SuccessFactors returns active users only unless the status is filtered.
const ALL_USER_STATUSES_FILTER = 'status in \'t\',\'f\',\'T\',\'F\',\'e\',\'d\'';

const userQuery = (context, additionalFields) => {

    const extra = fieldList(context, additionalFields, 'Additional Fields');
    const fields = [...USER_FIELDS, ...(extra ? extra.split(',') : [])]
        .filter((field, index, all) => all.indexOf(field) === index);
    return {
        select: [...fields, 'manager/userId'].join(','),
        expand: 'manager'
    };
};

const mapUser = (raw) => {

    const record = cleanRecord(raw);
    const manager = record.manager;
    delete record.manager;
    return { ...record, managerId: manager && manager.userId ? manager.userId : null };
};

// PerPerson with the navigations an "employee" view needs. Each is effective-dated or 1:n, so the
// first (current) entry is flattened into the record.
const EMPLOYEE_EXPAND = 'personalInfoNav,emailNav,employmentNav,employmentNav/jobInfoNav';

const pickCurrent = (items) => items.find(item => !item.endDate) || items[0] || {};

const mapEmployee = (raw) => {

    const person = cleanRecord(raw);
    const personal = asArray(person.personalInfoNav)[0] || {};
    const emails = asArray(person.emailNav);
    const email = emails.find(item => item.isPrimary === true || item.isPrimary === 'true') || emails[0] || {};
    const employment = pickCurrent(asArray(person.employmentNav));
    const job = asArray(employment.jobInfoNav)[0] || {};
    return {
        personIdExternal: person.personIdExternal,
        userId: employment.userId || null,
        firstName: personal.firstName || null,
        lastName: personal.lastName || null,
        middleName: personal.middleName || null,
        preferredName: personal.preferredName || null,
        email: email.emailAddress || null,
        employmentStartDate: employment.startDate || null,
        employmentEndDate: employment.endDate || null,
        jobTitle: job.jobTitle || null,
        jobCode: job.jobCode || null,
        department: job.department || null,
        division: job.division || null,
        location: job.location || null,
        company: job.company || null,
        businessUnit: job.businessUnit || null,
        costCenter: job.costCenter || null,
        managerId: job.managerId || null,
        employmentStatus: job.emplStatus || null,
        lastModifiedDateTime: person.lastModifiedDateTime || null
    };
};

// EmpEmployment with its user, for New Employee.
const EMPLOYMENT_EXPAND = 'userNav';

const mapEmployment = (raw) => {

    const record = cleanRecord(raw);
    const user = record.userNav || {};
    delete record.userNav;
    return {
        ...record,
        firstName: user.firstName || null,
        lastName: user.lastName || null,
        email: user.email || null,
        username: user.username || null
    };
};

// MakeApiCall -----------------------------------------------------------------------------------

/**
 * Resolve a user supplied endpoint (relative path or absolute URL) against the account's API
 * server and refuse anything that would send the bearer token somewhere else.
 */
const resolveApiUrl = (context, url) => {

    const origin = accountOrigin(context);
    const value = String(url).trim();
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')
        ? value
        : `${value.startsWith('/') ? '' : '/'}${value}`;

    let parsed;
    try {
        parsed = new URL(candidate, origin);
    } catch (error) {
        throw cancelError(context, `API Endpoint Path is not a valid URL: ${url}`);
    }
    if (parsed.username || parsed.password) {
        throw cancelError(context, 'API Endpoint Path must not contain credentials.');
    }
    if (parsed.origin !== origin) {
        throw cancelError(context, `API Endpoint Path must target ${origin}, got ${parsed.origin}.`);
    }
    return parsed.toString();
};

/**
 * Parse a textarea JSON input. Empty input means "no body"; an object is passed through.
 */
const parseJsonInput = (context, value, label) => {

    if (value === null || value === undefined || value === '') {
        return undefined;
    }
    if (typeof value === 'object') {
        return value;
    }
    try {
        return JSON.parse(value);
    } catch (error) {
        throw cancelError(context, `${label} must be valid JSON.`);
    }
};

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as the
 * JSON string of an object; a plain object and an array of {key, value} rows are accepted too.
 */
const kvToObject = (value) => {

    let input = value;
    if (typeof input === 'string') {
        if (!input.trim()) {
            return {};
        }
        try {
            input = JSON.parse(input);
        } catch (error) {
            throw new Error('Request Headers and Query Parameters must be a JSON object of key-value pairs.');
        }
    }
    if (!input || typeof input !== 'object') {
        return {};
    }
    const entries = Array.isArray(input)
        ? input.filter(row => row && typeof row === 'object').map(row => [row.key, row.value])
        : Object.entries(input);
    const result = {};
    for (const [key, val] of entries) {
        if (typeof key !== 'string' || !key) {
            continue;
        }
        result[key] = val;
    }
    return result;
};

// outputType helpers ----------------------------------------------------------------------------

// One CSV cell per RFC 4180: null/undefined -> empty, objects -> JSON, and a value holding a comma,
// a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {

    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {

    // An empty result set is ordinary: an empty file, not a crash.
    if (!records.length) return '';
    // Columns from every record, cells taken by header column (records differ in their fields).
    const columns = [];
    for (const record of records) {
        for (const column of Object.keys(record)) {
            if (!columns.includes(column)) {
                columns.push(column);
            }
        }
    }
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

const sendArrayOutput = async ({ context, outputPortName = 'out', outputType = 'array', records = [] }) => {

    if (outputType === 'first') {
        if (records.length === 0) {
            throw new context.CancelError('No records available for first output type');
        }
        await context.sendJson({ ...records[0], index: 0, count: records.length }, outputPortName);
    } else if (outputType === 'object') {
        for (let index = 0; index < records.length; index++) {
            await context.sendJson({ ...records[index], index, count: records.length }, outputPortName);
        }
    } else if (outputType === 'array') {
        await context.sendJson({ result: records, count: records.length }, outputPortName);
    } else if (outputType === 'file') {
        const csvString = toCsv(records);
        const buffer = Buffer.from(csvString, 'utf8');
        const componentName = context.flowDescriptor[context.componentId].label || context.componentId;
        const fileName = `${context.config.outputFilePrefix || DEFAULT_PREFIX}-${componentName}.csv`;
        const savedFile = await context.saveFileStream(pathModule.normalize(fileName), buffer);
        await context.log({ step: 'File was saved', fileName, fileId: savedFile.fileId });
        await context.sendJson({ fileId: savedFile.fileId }, outputPortName);
    } else {
        throw new context.CancelError('Unsupported outputType ' + outputType);
    }
};

const getOutputPortOptions = (context, outputType, itemSchema, { label, value }) => {

    if (outputType === 'object' || outputType === 'first') {
        const options = Object.keys(itemSchema)
            .reduce((res, field) => {
                const schema = itemSchema[field];
                const { title: fieldLabel, ...schemaWithoutTitle } = schema;
                res.push({ label: fieldLabel || field, value: field, schema: schemaWithoutTitle });
                return res;
            }, [{
                label: 'Current Item Index',
                value: 'index',
                schema: { type: 'integer' }
            }, {
                label: 'Items Count',
                value: 'count',
                schema: { type: 'integer' }
            }]);
        return context.sendJson(options, 'out');
    }

    if (outputType === 'array') {
        return context.sendJson([{
            label,
            value,
            schema: {
                type: 'array',
                items: { type: 'object', properties: itemSchema }
            }
        }, {
            label: 'Count',
            value: 'count',
            schema: { type: 'integer' }
        }], 'out');
    }

    if (outputType === 'file') {
        return context.sendJson([{ label: 'File ID', value: 'fileId' }], 'out');
    }
};

/**
 * Output port options of a single record (Get components with a dynamic port).
 */
const getRecordPortOptions = (context, itemSchema) => {

    const options = Object.keys(itemSchema).map(field => {
        const { title, ...schema } = itemSchema[field];
        return { label: title || field, value: field, schema };
    });
    return context.sendJson(options, 'out');
};

module.exports = {
    API_HOST_SUFFIXES,
    METADATA_KEY,
    MAX_PAGE_SIZE,
    USAGE_HEADERS,
    DEFAULT_POLL_MINUTES,
    apiOrigin,
    accountOrigin,
    tokenUrl,
    mintToken,
    request,
    errorDetail,
    entitySetName,
    keyPredicate,
    quote,
    numericOrQuoted,
    dateParam,
    toDate,
    dateTimeLiteral,
    dateTimeOffsetLiteral,
    andFilters,
    fieldList,
    effectiveDating,
    queryString,
    odataPath,
    resultsOf,
    parseODataDate,
    cleanRecord,
    recordKey,
    asArray,
    queryEntity,
    getEntity,
    checkUpsertResults,
    cached,
    listEntitySets,
    parseEntityProperties,
    getEntityProperties,
    entityItemSchema,
    odataDateMs,
    cursorLiteral,
    isPollDue,
    withTickLock,
    pollByTimestamp,
    pollByNumericId,
    fetchNewest,
    USER_FIELDS,
    ALL_USER_STATUSES_FILTER,
    userQuery,
    mapUser,
    EMPLOYEE_EXPAND,
    mapEmployee,
    EMPLOYMENT_EXPAND,
    mapEmployment,
    resolveApiUrl,
    parseJsonInput,
    kvToObject,
    csvCell,
    toCsv,
    sendArrayOutput,
    getOutputPortOptions,
    getRecordPortOptions
};
