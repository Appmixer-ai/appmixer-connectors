'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// One host for every tenant: the tenant is carried in the access token.
// https://developer.catalystone.com/authentication
const API_BASE_URL = 'https://api.catalystone.io';
const TOKEN_URL = API_BASE_URL + '/oauth2/token';
const DEFAULT_PREFIX = 'catalystone-objects-export';

// Throttling (https://developer.catalystone.com/request-throttling): 429 when the rate limit is
// exceeded, 403 with Retry-After (seconds) when the bandwidth quota is exceeded. A short wait is
// absorbed here; a longer one fails the call with a plain Error so the engine retries it later.
const MAX_INLINE_WAIT_SECONDS = 10;
const MAX_RETRIES = 2;

const DEFAULT_LIST_CACHE_TTL = 2 * 60 * 1000;

// SCIM 2.0 extension URNs. The published schema uses "enterprise:2.0", the published example
// "enterprise:2:0"; both are read.
const ENTERPRISE_EXTENSIONS = [
    'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User',
    'urn:ietf:params:scim:schemas:extension:enterprise:2:0:User'
];
const HR_EXTENSION = 'urn:catalystone:params:scim:schemas:extension:hr:2.0:User';

// User and group directories: SCIM lists only users that have a username, HRDP (HR-driven
// provisioning) also the ones that do not have one yet.
const DIRECTORIES = {
    scim: '/provisioning/scim',
    hrdp: '/provisioning/hrdp'
};

// The webhook URL is public. Each subscription sends a random secret in this header
// (subscription httpHeaders), the trigger keeps it in its state and refuses calls without it.
const WEBHOOK_SECRET_HEADER = 'x-appmixer-webhook-secret';

// An ID that is safe as one URL path segment.
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * Remove undefined, null and empty-string values from an object.
 * @param {object} obj
 * @returns {object}
 */
const compact = (obj) => {

    return Object.keys(obj).reduce((res, key) => {
        const value = obj[key];
        if (value !== undefined && value !== null && value !== '') {
            res[key] = value;
        }
        return res;
    }, {});
};

/**
 * Exchange the client credentials for an access token (client credentials grant).
 * The client ID and secret go in the Basic header, never in the body.
 * @param {object} context auth.js context (fields clientId, clientSecret, scope) or component context
 * @param {{clientId: string, clientSecret: string, scope?: string}} credentials
 * @returns {Promise<{token: string, expires: number}>}
 */
const requestAccessToken = async (context, { clientId, clientSecret, scope }) => {

    if (!clientId || !clientSecret) {
        throw new Error('Client ID and Client Secret are required.');
    }
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const body = new URLSearchParams({ grant_type: 'client_credentials' });
    const scopes = typeof scope === 'string' ? scope.trim().split(/[\s,]+/).filter(Boolean) : [];
    if (scopes.length) {
        body.set('scope', scopes.join(' '));
    }

    let data;
    try {
        ({ data } = await context.httpRequest({
            method: 'POST',
            url: TOKEN_URL,
            headers: {
                'Authorization': `Basic ${basic}`,
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json'
            },
            data: body.toString()
        }));
    } catch (err) {
        const response = err.response;
        if (!response) {
            throw err;
        }
        const payload = response.data || {};
        const reason = [payload.error, payload.error_description || payload.detail || payload.title]
            .filter(Boolean).join(': ');
        let hint = '';
        if (payload.error === 'invalid_scope') {
            hint = ' Request only scopes that are granted to the Client Configuration and are eligible for the client credentials flow, or leave Scopes empty.';
        } else if (response.status === 401 || payload.error === 'invalid_client') {
            hint = ' Check the Client ID and Client Secret of the Client Configuration in CatalystOne Manage Integrations.';
        }
        throw new Error(`CatalystOne refused the token request (HTTP ${response.status}${reason ? ', ' + reason : ''}).${hint}`);
    }

    if (!data || typeof data.access_token !== 'string' || !data.access_token) {
        throw new Error('CatalystOne did not return an access token.');
    }
    const expiresIn = Number(data.expires_in);
    return {
        token: data.access_token,
        // Client credentials tokens live one hour.
        expires: expiresIn > 0 ? expiresIn : 3600
    };
};

/**
 * The one place that turns a connected account into request headers.
 * @param {object} context
 * @returns {object}
 */
const authHeaders = (context) => {

    return { 'Authorization': `Bearer ${context.auth.token}` };
};

/**
 * Validate an ID that becomes a URL path segment (no "/", "?", "..").
 * @param {object} context
 * @param {*} value
 * @param {string} label human readable input name
 * @returns {string}
 */
const requireId = (context, value, label) => {

    const text = value === undefined || value === null ? '' : String(value).trim();
    if (!text) {
        throw new context.CancelError(`${label} is required!`);
    }
    if (!ID_PATTERN.test(text) || text === '.' || text === '..') {
        throw new context.CancelError(`${label} is not a valid CatalystOne ID: "${value}".`);
    }
    return text;
};

/**
 * Seconds to wait from a Retry-After header (delta-seconds or HTTP date), or null.
 * @param {object} headers
 * @returns {number|null}
 */
const retryAfterSeconds = (headers) => {

    if (!headers) {
        return null;
    }
    const name = Object.keys(headers).find(key => key.toLowerCase() === 'retry-after');
    const raw = name ? headers[name] : undefined;
    if (raw === undefined || raw === null || raw === '') {
        return null;
    }
    const seconds = Number(raw);
    if (Number.isFinite(seconds)) {
        return Math.max(0, seconds);
    }
    const date = Date.parse(raw);
    return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : null;
};

/**
 * A readable message from an RFC 9457 problem (application/problem+json) response body.
 * @param {*} data
 * @returns {string}
 */
const problemMessage = (data) => {

    if (!data || typeof data !== 'object') {
        return typeof data === 'string' ? data.slice(0, 500) : '';
    }
    const parts = [data.title, data.detail].filter(part => typeof part === 'string' && part);
    const errors = data.validationErrors || data.errors;
    if (Array.isArray(errors) && errors.length) {
        parts.push(errors.slice(0, 10)
            .map(error => [error.field, error.code, error.message].filter(Boolean).join(' '))
            .join('; '));
    }
    return parts.join(' - ');
};

/**
 * Turn an HTTP error into the error a component throws. A client error (4xx) is final, so it
 * becomes a CancelError the engine does not retry; anything else is retried by the engine.
 * @param {object} context
 * @param {Error} err
 * @returns {Error}
 */
const toApiError = (context, err) => {

    const response = err.response;
    if (!response) {
        return err;
    }
    const status = response.status;
    const detail = problemMessage(response.data);
    let message = `CatalystOne API error (HTTP ${status})${detail ? ': ' + detail : '.'}`;
    if (status === 403) {
        message += ' Check that the Client Configuration in CatalystOne Manage Integrations grants the scope this API needs, that the token requests it (Scopes on the account), and that the API is enabled for your tenant.';
    }
    if (status >= 400 && status < 500 && status !== 401 && status !== 408) {
        const error = new context.CancelError(message);
        error.response = response;
        return error;
    }
    err.message = message;
    return err;
};

/**
 * Build an absolute API URL. Array values are sent as repeated parameters
 * (`status=DRAFT&status=APPROVED`), empty values are left out.
 * @param {string} path path on the API host, starting with "/"
 * @param {object} [params]
 * @returns {string}
 */
const buildUrl = (path, params = {}) => {

    const url = new URL(API_BASE_URL + path);
    Object.keys(params || {}).forEach(key => {
        const value = params[key];
        const values = Array.isArray(value) ? value : [value];
        values.forEach(item => {
            if (item !== undefined && item !== null && item !== '') {
                url.searchParams.append(key, String(item));
            }
        });
    });
    return url.toString();
};

/**
 * context.httpRequest against the CatalystOne API with the account's access token, a short
 * wait-and-retry on throttling and readable errors.
 * @param {object} context
 * @param {{method?: string, path?: string, url?: string, params?: object, data?: *, headers?: object}} options
 *   path is relative to https://api.catalystone.io; url is an absolute URL already pinned to it.
 * @param {{maxRetries?: number}} [settings]
 * @returns {Promise<object>} the httpRequest response ({ status, headers, data })
 */
const request = async (context, options, { maxRetries = MAX_RETRIES } = {}) => {

    const { method = 'GET', path, url, params, data, headers = {} } = options;
    const target = url || buildUrl(path, params);
    // The credential header is always the account's own.
    const extraHeaders = Object.keys(headers || {})
        .filter(key => key.toLowerCase() !== 'authorization')
        .reduce((res, key) => ({ ...res, [key]: headers[key] }), {});
    const hasAccept = Object.keys(extraHeaders).some(key => key.toLowerCase() === 'accept');
    const requestOptions = {
        method,
        url: target,
        headers: {
            ...(hasAccept ? {} : { 'Accept': 'application/json, application/hal+json, application/scim+json' }),
            ...extraHeaders,
            ...authHeaders(context)
        }
    };
    if (data !== undefined) {
        requestOptions.data = data;
    }

    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
        try {
            return await context.httpRequest(requestOptions);
        } catch (err) {
            const response = err.response;
            if (!response) {
                throw err;
            }
            const status = response.status;
            const retryAfter = retryAfterSeconds(response.headers);
            // 403 is a quota hit only when it carries Retry-After; otherwise it is a permission error.
            const throttled = status === 429 || (status === 403 && retryAfter !== null);
            if (!throttled) {
                throw toApiError(context, err);
            }
            if (attempt < maxRetries && (retryAfter === null || retryAfter <= MAX_INLINE_WAIT_SECONDS)) {
                const waitMs = retryAfter !== null
                    ? Math.max(retryAfter, 1) * 1000
                    : 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 500);
                await context.log({ step: 'CatalystOne throttled the request, retrying', status, attempt, waitMs });
                await sleep(waitMs);
                attempt += 1;
                continue;
            }
            const what = status === 429 ? 'rate limit' : 'quota';
            const error = new Error(`CatalystOne ${what} exceeded (HTTP ${status})`
                + (retryAfter !== null ? `, retry after ${retryAfter} seconds.` : '.'));
            error.response = response;
            throw error;
        }
    }
};

/**
 * A request for dynamic inspector sources: cached per client and request, behind a lock so a
 * burst of designer calls makes one API call.
 * @param {object} context
 * @param {string} path
 * @param {object} [params]
 * @returns {Promise<*>} response body
 */
const requestCached = async (context, path, params = {}) => {

    const auth = context.auth || {};
    const key = 'catalystone-source-' + hash({ clientId: auth.clientId, scope: auth.scope, path, params });
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const { data } = await request(context, { path, params });
        await context.staticCache.set(key, data, context.config.listCacheTTL || DEFAULT_LIST_CACHE_TTL);
        return data;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
};

/**
 * Base path of the user directory, from the Directory input ('scim' by default).
 * @param {object} context
 * @param {string} [directory]
 * @returns {string}
 */
const directoryPath = (context, directory) => {

    const name = directory || 'scim';
    if (!Object.prototype.hasOwnProperty.call(DIRECTORIES, name)) {
        throw new context.CancelError(`Unknown directory "${directory}". Use "scim" or "hrdp".`);
    }
    return DIRECTORIES[name];
};

/**
 * The resources of a SCIM list response. The published schema names the array "Resources"
 * (RFC 7644), the published examples "resources"; both are read.
 * @param {object} data
 * @returns {Array}
 */
const scimResources = (data) => {

    if (!data) {
        return [];
    }
    const resources = data.Resources || data.resources;
    return Array.isArray(resources) ? resources : [];
};

/**
 * A SCIM user with the enterprise and CatalystOne HR extensions under plain keys
 * (`enterprise`, `hr`) instead of their URNs, and `primaryEmail` resolved from `emails`.
 * @param {object} user
 * @returns {object}
 */
const toUser = (user) => {

    if (!user || typeof user !== 'object') {
        return user;
    }
    const result = { ...user };
    let enterprise;
    ENTERPRISE_EXTENSIONS.forEach(urn => {
        if (result[urn] && typeof result[urn] === 'object') {
            enterprise = { ...(enterprise || {}), ...result[urn] };
        }
        delete result[urn];
    });
    if (enterprise) {
        if (enterprise.manager && typeof enterprise.manager === 'object') {
            const manager = enterprise.manager;
            enterprise.manager = { ...manager, displayName: manager.displayName || manager.display };
        }
        result.enterprise = enterprise;
    }
    if (result[HR_EXTENSION] && typeof result[HR_EXTENSION] === 'object') {
        result.hr = result[HR_EXTENSION];
    }
    delete result[HR_EXTENSION];
    const emails = Array.isArray(user.emails) ? user.emails : [];
    const primary = emails.find(email => email && email.primary) || emails[0];
    if (primary && primary.value) {
        result.primaryEmail = primary.value;
    }
    return result;
};

/**
 * Case-insensitive "contains" on any of the given values.
 * @param {string} needle
 * @param {Array<*>} values
 * @returns {boolean}
 */
const matchesText = (needle, values) => {

    const term = String(needle).trim().toLowerCase();
    if (!term) {
        return true;
    }
    return values.some(value => typeof value === 'string' && value.toLowerCase().includes(term));
};

/**
 * A date input (date-time picker or plain string) as YYYY-MM-DD.
 * @param {object} context
 * @param {*} value
 * @param {string} label
 * @returns {string|undefined}
 */
const toDateString = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
        return value.trim();
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        throw new context.CancelError(`${label} is not a valid date: "${value}".`);
    }
    return date.toISOString().slice(0, 10);
};

/**
 * A date input as the { month, year } object Project Bank uses for project start and end.
 * @param {object} context
 * @param {*} value
 * @param {string} label
 * @returns {{month: number, year: number}|undefined}
 */
const toCalendarMonth = (context, value, label) => {

    const date = toDateString(context, value, label);
    if (!date) {
        return undefined;
    }
    const [year, month] = date.split('-').map(Number);
    return { month, year };
};

/**
 * The Project Bank request body (ProjectRequest) from component inputs. PUT replaces the whole
 * project, so for an update the inputs are merged over the current project: an input left empty
 * keeps the stored value.
 * @param {object} context
 * @param {object} input component inputs (projectName, customerName, description, from, to,
 *   projectCategory, archived)
 * @param {object} [current] the project as GET /projectBank/projects/{id} returns it
 * @returns {object}
 */
const projectRequestBody = (context, input, current = {}) => {

    const pick = (value, fallback) => (value === undefined || value === null || value === '' ? fallback : value);
    const currentCategory = current.projectCategory && typeof current.projectCategory === 'object'
        ? current.projectCategory.id
        : current.projectCategory;
    const category = pick(input.projectCategory, currentCategory);
    const archived = pick(input.archived, current.archived);
    if (archived !== undefined && archived !== 'ARCHIVED' && archived !== 'UNARCHIVED') {
        throw new context.CancelError(`Archived must be ARCHIVED or UNARCHIVED, got "${archived}".`);
    }

    return compact({
        projectName: pick(input.projectName, current.projectName),
        customerName: pick(input.customerName, current.customerName),
        from: toCalendarMonth(context, input.from, 'Start Month') || current.from,
        to: toCalendarMonth(context, input.to, 'End Month') || current.to,
        description: pick(input.description, current.description),
        projectCategory: category ? requireId(context, category, 'Project Category') : undefined,
        archived
    });
};

/**
 * True when a webhook call carries the secret this trigger registered with its subscription.
 * Fails closed: no secret in the state (or none in the call) means the call is not authentic.
 * @param {object} context
 * @returns {boolean}
 */
const isAuthenticWebhook = (context) => {

    const expected = context.state && context.state.secret;
    const headers = ((context.messages.webhook || {}).content || {}).headers || {};
    const name = Object.keys(headers).find(key => key.toLowerCase() === WEBHOOK_SECRET_HEADER);
    const received = name ? headers[name] : undefined;
    if (typeof expected !== 'string' || !expected || typeof received !== 'string') {
        return false;
    }
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * True the first time a key is seen within the TTL, across concurrent webhook calls
 * (delivery is at-least-once).
 * @param {object} context
 * @param {string} key
 * @param {number} [ttl]
 * @returns {Promise<boolean>}
 */
const onceByKey = async (context, key, ttl = 10 * 60 * 1000) => {

    let lock;
    try {
        lock = await context.lock('catalystone-webhook-' + context.componentId, {
            ttl: 10 * 1000,
            retryDelay: 500,
            maxRetryCount: 10
        });
        const cacheKey = 'catalystone-webhook-' + context.componentId + '-' + key;
        if (await context.staticCache.get(cacheKey)) {
            return false;
        }
        await context.staticCache.set(cacheKey, true, ttl);
        return true;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
};

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value
// holding a comma, a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {
    // An empty result set is ordinary (new account, filter matches nothing): an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with
    // a different key order or a missing key stays under the right header.
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

module.exports = {

    API_BASE_URL,
    TOKEN_URL,
    WEBHOOK_SECRET_HEADER,

    compact,
    requestAccessToken,
    authHeaders,
    requireId,
    retryAfterSeconds,
    problemMessage,
    buildUrl,
    request,
    requestCached,
    directoryPath,
    scimResources,
    toUser,
    matchesText,
    toDateString,
    toCalendarMonth,
    projectRequestBody,
    isAuthenticWebhook,
    onceByKey,
    hash,
    toCsv,

    /**
     * Resolve a user supplied endpoint (relative path or absolute URL) against the CatalystOne
     * API base and refuse anything that would send the account's access token somewhere else.
     *
     * Resolving through the WHATWG URL parser and comparing the resulting origin also rejects
     * protocol-relative input such as `//example.com/x`, which would otherwise silently resolve
     * to a foreign host.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string} url relative path (e.g. '/webhooks/eventTypes') or absolute URL on the API host
     * @returns {string} absolute URL on the API host
     */
    resolveApiUrl(context, url) {

        const value = String(url).trim();
        const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')
            ? value
            : `${value.startsWith('/') ? '' : '/'}${value}`;

        let parsed;
        try {
            parsed = new URL(candidate, API_BASE_URL);
        } catch (error) {
            throw new context.CancelError(`API Endpoint Path is not a valid URL: ${url}`);
        }

        if (parsed.username || parsed.password) {
            throw new context.CancelError('API Endpoint Path must not contain credentials.');
        }

        if (parsed.origin !== API_BASE_URL) {
            throw new context.CancelError(
                `API Endpoint Path must target ${API_BASE_URL}, got ${parsed.origin}.`
            );
        }

        return parsed.toString();
    },

    /**
     * Parse a textarea JSON input. Empty input means "no body"; an object is
     * passed through (the designer may already have parsed a variable).
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string|object} value raw input
     * @param {string} label human readable input name for the error message
     * @returns {object|undefined}
     */
    parseJsonInput(context, value, label) {

        if (value === null || value === undefined || value === '') {
            return undefined;
        }

        if (typeof value === 'object') {
            return value;
        }

        try {
            return JSON.parse(value);
        } catch (error) {
            throw new context.CancelError(`${label} must be valid JSON.`);
        }
    },

    /**
     * Convert a key-value inspector input into a plain object.
     * The Designer stores the rows as the JSON string of an object
     * ('{"Accept":"application/json"}'). A plain object and an array of
     * {key, value} rows (also as a JSON string) are accepted too, for values
     * mapped from a variable.
     * @param {string|object|Array<{key: string, value: *}>} value
     * @returns {object}
     */
    kvToObject(value) {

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
    },

    async sendArrayOutput({
        context,
        outputPortName = 'out',
        outputType = 'array',
        records = []
    }) {
        if (outputType === 'first') {
            if (records.length === 0) {
                throw new context.CancelError('No records available for first output type');
            }
            await context.sendJson(
                { ...records[0], index: 0, count: records.length },
                outputPortName
            );
        } else if (outputType === 'object') {
            for (let index = 0; index < records.length; index++) {
                await context.sendJson(
                    { ...records[index], index, count: records.length },
                    outputPortName
                );
            }
        } else if (outputType === 'array') {
            await context.sendJson({ result: records, count: records.length }, outputPortName);
        } else if (outputType === 'file') {
            const csvString = toCsv(records);
            let buffer = Buffer.from(csvString, 'utf8');
            const componentName = context.flowDescriptor[context.componentId].label || context.componentId;
            const fileName = `${context.config.outputFilePrefix || DEFAULT_PREFIX}-${componentName}.csv`;
            const savedFile = await context.saveFileStream(pathModule.normalize(fileName), buffer);
            await context.log({ step: 'File was saved', fileName, fileId: savedFile.fileId });
            await context.sendJson({ fileId: savedFile.fileId }, outputPortName);
        } else {
            throw new context.CancelError('Unsupported outputType ' + outputType);
        }
    },

    getOutputPortOptions(context, outputType, itemSchema, { label, value }) {
        if (outputType === 'object' || outputType === 'first') {
            const options = Object.keys(itemSchema)
                .reduce((res, field) => {
                    const schema = itemSchema[field];
                    const { title: label, ...schemaWithoutTitle } = schema;
                    res.push({ label, value: field, schema: schemaWithoutTitle });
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
            }], 'out');
        }

        if (outputType === 'file') {
            return context.sendJson([{ label: 'File ID', value: 'fileId' }], 'out');
        }
    }
};
