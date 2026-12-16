'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Visma.net Employee API v2 (visma_net_employee): https://api.employeecore.hrm.visma.net/v2/
// Spec: https://api.employeecore.hrm.visma.net/v2/openapi.yaml
// Docs and changelog: https://github.com/payroll-no/employee-public-api-docs
const API_ORIGIN = 'https://api.employeecore.hrm.visma.net';
const API_BASE_PATH = '/v2';
const API_BASE_URL = API_ORIGIN + API_BASE_PATH;

// Visma Connect, client credentials grant for a service application, one token per tenant:
// https://docs.connect.visma.com/docs/service-applications
const TOKEN_URL = 'https://connect.visma.com/connect/token';
const READ_SCOPE = 'visma_net_employee:employees:read';
// Write components (Create/Update/Delete) request a token with the write scope as well. Reads keep the
// read scope only, so a tenant whose app has no write approval keeps working for the read components.
const WRITE_SCOPE = 'visma_net_employee:employees:write';

// The custom media type of Employee API v2. GET answers in it; POST and PUT require it as Content-Type.
const EMPLOYEE_MEDIA_TYPE = 'application/vnd.no.payroll.employee.V2.1+json';
// The reference endpoints (/taxUnits, /tags, ...) answer application/json as well, so both are accepted.
const ACCEPT = EMPLOYEE_MEDIA_TYPE + ', application/json;q=0.9';

// GET /employees: page-size 1..200 (default 50).
const MAX_PAGE_SIZE = 200;

// Filters the API does not offer (group, tax unit, email, ...) are applied in the connector, so their
// result is only complete when every page is read. getAllEmployees stops after this many pages
// (50 x 200 = 10 000 employees) and reports that more were left.
const MAX_SCAN_PAGES = 50;

// The client credentials are shared by every customer, and Visma issues a token for any tenant that
// authorised the app. A tenant ID is an identifier, not a secret, so it alone must never bind an account:
// the service configuration lists every tenant the administrator connected, each with its own
// connection key (tenantKeys, a JSON object { "<tenant ID>": "<connection key>" }), and an account gets a
// token only with the tenant's key. The administrator generates the key (e.g. openssl rand -hex 24) and
// gives it only to that customer, together with the invitation code.
const MIN_CONNECTION_KEY_LENGTH = 16;

// Renew a token this long before Visma Connect expires it (the documented lifetime is 3600 s).
const TOKEN_RENEW_MARGIN_MS = 2 * 60 * 1000;

// 429 and 5xx are tried again this many times; Retry-After is honoured up to MAX_RETRY_WAIT_MS.
const MAX_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 10 * 1000;

const DEFAULT_PREFIX = 'vismahrm-objects-export';

// POST and PUT answer 202 with a job (Location header) that Visma processes in the background
// (https://github.com/visma-net/employee-public-api-docs/blob/main/FAQ.md#working-with-status-code-202-and-jobs).
// A write component first looks at the job a few times inline (about 20 s: jobs usually finish in
// seconds), then continues with context.setTimeout every JOB_POLL_INTERVAL_MS (the engine floor is one
// minute) until JOB_TIMEOUT_MS, and then fails with the job ID.
const JOB_INLINE_WAITS_MS = [1000, 2000, 3000, 4000, 5000, 5000];
const JOB_POLL_INTERVAL_MS = 60 * 1000;
const JOB_TIMEOUT_MS = 15 * 60 * 1000;

// Payroll Webhooks (Visma Developer Portal) sign each call: HMAC SHA-256 of the raw body with the
// subscription's signature key, base64, in this header (https://docs.connect.visma.com/docs/using-a-webhook-secret).
const WEBHOOK_SIGNATURE_HEADER = 'x-vwd-signature-v1';
const EMPLOYEE_CHANGED_EVENT = 'EMPLOYEE_CHANGED';

// Access tokens per worker process: key -> { token, expiresAt }. The key is a hash of the client
// credentials and the tenant, so each tenant has its own token and a changed secret never reuses an
// old one. Tokens are never logged.
const tokenCache = new Map();

const cancelError = (context, message) => {

    return context && context.CancelError ? new context.CancelError(message) : new Error(message);
};

const isEmpty = (value) => value === undefined || value === null || value === '';

const trimmed = (value) => (typeof value === 'string' ? value.trim() : value);

/**
 * The client credentials of the Visma Developer Portal app (service configuration of appmixer:vismahrm, set in the
 * Back Office) and the tenant and connection key of the connected account. Components read the account
 * from context.auth, the auth.js callbacks from the context itself.
 * @param {object} context
 * @returns {{clientId: string, clientSecret: string, tenantId: string, connectionKey: string}}
 */
const credentials = (context) => {

    const config = context.config || {};
    const account = context.auth && !isEmpty(context.auth.tenantId) ? context.auth : context;
    const { tenantId, connectionKey } = account;
    return {
        clientId: trimmed(config.clientId),
        clientSecret: trimmed(config.clientSecret),
        tenantId: isEmpty(tenantId) ? tenantId : String(tenantId).trim(),
        connectionKey: isEmpty(connectionKey) ? connectionKey : String(connectionKey).trim()
    };
};

const normalizeTenantId = (tenantId) => String(tenantId).trim().toLowerCase();

const sha256 = (value) => crypto.createHash('sha256').update(String(value), 'utf8').digest();

/**
 * The tenants of the service configuration (tenantKeys): normalised tenant ID -> connection key. A key
 * shorter than MIN_CONNECTION_KEY_LENGTH is ignored, so a weak key never connects a tenant.
 * @returns {Map<string, string>|null} null when tenantKeys is missing or not a JSON object
 */
const parseTenantKeys = (config) => {

    let value = config && config.tenantKeys;
    if (isEmpty(value)) {
        return null;
    }
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch (e) {
            return null;
        }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const keys = new Map();
    for (const [tenantId, key] of Object.entries(value)) {
        if (typeof key === 'string' && key.trim().length >= MIN_CONNECTION_KEY_LENGTH && tenantId.trim()) {
            keys.set(normalizeTenantId(tenantId), key.trim());
        }
    }
    return keys;
};

/**
 * Refuse the account unless the administrator connected its tenant and the account holds that
 * tenant's connection key. Runs before every token request (validate and every component), so removing
 * a tenant from tenantKeys or changing its key stops its accounts at the next call. The message is the
 * same for an unknown tenant and a wrong key: it does not tell which tenants are connected.
 */
const assertTenantEntitled = (context, creds) => {

    const keys = parseTenantKeys(context.config);
    if (!keys) {
        throw cancelError(context, 'The Visma HR connector is not configured: set tenantKeys (a JSON object of '
            + 'tenant ID -> connection key) in the service configuration of appmixer:vismahrm.');
    }
    if (isEmpty(creds.connectionKey)) {
        throw cancelError(context, 'Connection Key is required!');
    }
    const expected = keys.get(normalizeTenantId(creds.tenantId));
    // Compare digests of equal length in constant time; an unknown tenant is compared against its own
    // input so it takes the same path as a wrong key.
    const match = crypto.timingSafeEqual(sha256(creds.connectionKey), sha256(expected === undefined ? '\u0000' + creds.connectionKey : expected));
    if (expected === undefined || !match) {
        throw cancelError(context, 'The tenant ID and connection key do not match a Visma tenant connected to this '
            + 'service. Use the connection key you received from your administrator for this tenant.');
    }
};

const tokenCacheKey = ({ clientId, clientSecret, tenantId }, scope = '') => crypto.createHash('sha256')
    .update([clientId, clientSecret, tenantId, scope].map(String).join('\n')).digest('hex');

/**
 * The scope of a token: the read scope (service configuration `scope` overrides it), or for write
 * components read and write (`writeScope` overrides it).
 */
const tokenScope = (context, write) => {

    const config = context.config || {};
    if (write) {
        return trimmed(config.writeScope) || (READ_SCOPE + ' ' + WRITE_SCOPE);
    }
    return trimmed(config.scope) || READ_SCOPE;
};

const parseBody = (body) => {

    let parsed = body;
    if (Buffer.isBuffer(parsed)) {
        parsed = parsed.toString('utf8');
    }
    if (typeof parsed === 'string') {
        try {
            return JSON.parse(parsed);
        } catch (e) {
            return parsed.trim() ? parsed.trim().slice(0, 300) : null;
        }
    }
    return parsed;
};

/**
 * A readable message of an error response, without tokens or the request. Employee API answers RFC 7807
 * problems ({ title, detail, status, correlationId }), Visma Connect { error, error_description }.
 * @param {object} err
 * @returns {string|null}
 */
const errorDetail = (err) => {

    const parsed = parseBody(err && err.response && err.response.data);
    if (!parsed) {
        return null;
    }
    if (typeof parsed === 'string') {
        return parsed;
    }
    if (typeof parsed !== 'object') {
        return null;
    }
    if (parsed.title || parsed.detail) {
        const text = [parsed.title, parsed.detail].filter(Boolean).join(': ');
        return parsed.correlationId ? text + ' (correlation ID ' + parsed.correlationId + ')' : text;
    }
    if (parsed.error || parsed.error_description) {
        return [parsed.error, parsed.error_description].filter(Boolean).join(': ');
    }
    if (parsed.message) {
        return String(parsed.message);
    }
    return null;
};

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * How long to wait before trying a 429 or 5xx again: Retry-After (seconds or an HTTP date) when the
 * server sends it, otherwise 1 s, 2 s. Never longer than MAX_RETRY_WAIT_MS.
 */
const retryDelay = (err, attempt, now = Date.now()) => {

    const headers = (err && err.response && err.response.headers) || {};
    const key = Object.keys(headers).find(name => name.toLowerCase() === 'retry-after');
    const value = key ? headers[key] : undefined;
    let ms;
    if (!isEmpty(value)) {
        const seconds = Number(value);
        if (!isNaN(seconds)) {
            ms = seconds * 1000;
        } else {
            const date = Date.parse(value);
            ms = isNaN(date) ? undefined : date - now;
        }
    }
    if (ms === undefined || ms < 0) {
        ms = 1000 * Math.pow(2, attempt);
    }
    return Math.min(ms, MAX_RETRY_WAIT_MS);
};

/**
 * An access token of the tenant (client credentials grant with tenant_id), only for an account holding
 * the tenant's connection key (assertTenantEntitled). Cached per tenant in memory until shortly before it
 * expires.
 * @param {object} context
 * @param {object} [options] { force: true } skips the cache, { write: true } asks for the write scope too
 * @returns {Promise<string>}
 */
const getAccessToken = async (context, { force = false, write = false } = {}) => {

    const creds = credentials(context);
    if (!creds.clientId || !creds.clientSecret) {
        throw cancelError(context, 'The Visma HR connector is not configured: set clientId and clientSecret '
            + 'of the Visma Developer Portal app in the service configuration of appmixer:vismahrm.');
    }
    if (isEmpty(creds.tenantId)) {
        throw cancelError(context, 'Tenant ID is required!');
    }
    assertTenantEntitled(context, creds);
    const scope = tokenScope(context, write);
    const key = tokenCacheKey(creds, scope);
    const cached = tokenCache.get(key);
    if (!force && cached && cached.expiresAt - TOKEN_RENEW_MARGIN_MS > Date.now()) {
        return cached.token;
    }

    let response;
    try {
        response = await context.httpRequest({
            method: 'POST',
            url: TOKEN_URL,
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json'
            },
            data: new URLSearchParams({
                grant_type: 'client_credentials',
                client_id: creds.clientId,
                client_secret: creds.clientSecret,
                scope,
                tenant_id: creds.tenantId
            }).toString()
        });
    } catch (err) {
        const status = err && err.response && err.response.status;
        const detail = errorDetail(err) || err.message;
        const hint = /invalid_scope|pending|unauthorized_client|invalid_grant|tenant/i.test(detail || '')
            ? ' Check that the tenant ID is right, that the tenant\'s Integration Administrator has authorised the app'
                + ' (apps.visma.com), and that Visma approved the visma_net_employee scope'
                + (write ? ' with write access (' + WRITE_SCOPE + ').' : '.')
            : '';
        const message = 'Visma Connect token request failed' + (status ? ' (' + status + ')' : '') + ': ' + detail + hint;
        const retryable = !status || status >= 500 || status === 429;
        const error = retryable ? new Error(message) : cancelError(context, message);
        error.status = status;
        error.vismaAuth = true;
        throw error;
    }
    const data = parseBody(response && response.data) || {};
    if (!data.access_token) {
        const error = cancelError(context, 'Visma Connect returned no access token for the tenant.');
        error.vismaAuth = true;
        throw error;
    }
    const lifetimeMs = Number(data.expires_in) > 0 ? Number(data.expires_in) * 1000 : 3600 * 1000;
    tokenCache.set(key, { token: data.access_token, expiresAt: Date.now() + lifetimeMs });
    return data.access_token;
};

/**
 * The one place that turns the connected account into request headers.
 */
const authHeaders = async (context, { forceToken = false, write = false } = {}) => {

    const token = await getAccessToken(context, { force: forceToken, write });
    return { 'Authorization': 'Bearer ' + token };
};

/**
 * Call the Employee API with the tenant's token.
 * - 401 renews the token once and repeats the request.
 * - 429 and 5xx are tried again (MAX_RETRIES), honouring Retry-After.
 * - Other 4xx are not retried: a CancelError with the API's problem title and detail.
 * - write: true (POST, PUT, DELETE) uses a token with the write scope, sends the employee media type as
 *   Content-Type, and never repeats the request on 5xx or a network error: Visma may have accepted the
 *   change already, so it fails with a CancelError (no engine retry either). 429 is still retried, it
 *   means the request was refused.
 * @param {object} context
 * @param {object} options { method, path, url, params, data, headers, write }
 * @returns {Promise<object>} the response ({ data, status, headers })
 */
const request = async (context, { method = 'GET', path, url, params, data, headers = {}, write = false } = {}) => {

    const contentType = data !== undefined ? { 'Content-Type': EMPLOYEE_MEDIA_TYPE } : {};
    const baseHeaders = { 'Accept': ACCEPT, ...contentType, ...headers };
    const options = { method, url: url || (API_BASE_URL + path) };
    if (params && Object.keys(params).length) {
        options.params = params;
    }
    if (data !== undefined) {
        options.data = data;
    }

    let renewed = false;
    for (let attempt = 0; ; attempt++) {
        options.headers = { ...baseHeaders, ...(await authHeaders(context, { write })) };
        try {
            return await context.httpRequest(options);
        } catch (err) {
            if (err && err.vismaAuth) {
                throw err;
            }
            const status = err && err.response && err.response.status;
            if (status === 401 && !renewed) {
                // The cached token was revoked or expired early: a new one, once.
                renewed = true;
                options.headers = { ...baseHeaders, ...(await authHeaders(context, { forceToken: true, write })) };
                try {
                    return await context.httpRequest(options);
                } catch (retryErr) {
                    throw toApiError(context, retryErr, { write });
                }
            }
            const retryable = status === 429 || (!write && status >= 500 && status < 600);
            if (retryable && attempt < MAX_RETRIES) {
                await module.exports.sleep(retryDelay(err, attempt));
                continue;
            }
            throw toApiError(context, err, { write });
        }
    }
};

const toApiError = (context, err, { write = false } = {}) => {

    if (err && err.vismaAuth) {
        return err;
    }
    const status = err && err.response && err.response.status;
    const detail = errorDetail(err);
    const hint = status === 403
        ? ' Check that Visma granted the visma_net_employee scope to the app for this tenant.'
        : '';
    const uncertain = write && (!status || status >= 500);
    const message = 'Visma HR API error' + (status ? ' (' + status + ')' : '') + ': '
        + (detail || (err && err.message) || 'unknown error') + hint
        + (uncertain ? ' Visma may have accepted the change anyway: check the record before running the step again.' : '');
    const retryable = !uncertain && (!status || status >= 500 || status === 429 || status === 408);
    const error = retryable ? new Error(message) : cancelError(context, message);
    error.status = status;
    return error;
};

// Timelines -----------------------------------------------------------------------------------

/**
 * Today as YYYY-MM-DD in UTC (Employee API dates are UTC).
 */
const today = (now = new Date()) => now.toISOString().slice(0, 10);

const dateOnly = (value) => (isEmpty(value) ? null : String(value).slice(0, 10));

/**
 * Is a timeline entry ({ activeStart, activeEnd }, both inclusive, null = open) active on a day?
 */
const isActiveOn = (entry, day) => {

    if (!entry || typeof entry !== 'object') {
        return false;
    }
    const start = dateOnly(entry.activeStart);
    const end = dateOnly(entry.activeEnd);
    return (!start || start <= day) && (!end || end >= day);
};

/**
 * The entry of a timeline array that is active on the day (the latest start when several are).
 * @returns {object|undefined}
 */
const activeEntry = (timeline, day) => {

    if (!Array.isArray(timeline)) {
        return undefined;
    }
    return timeline.filter(entry => isActiveOn(entry, day))
        .sort((a, b) => String(dateOnly(b.activeStart) || '').localeCompare(String(dateOnly(a.activeStart) || '')))[0];
};

const activeValue = (timeline, day) => {

    const entry = activeEntry(timeline, day);
    return entry ? entry.value : undefined;
};

/**
 * The position the respondent fields come from: the one active today (latest start when several are),
 * otherwise the one with the latest start (a future or an ended employment).
 * @returns {object|undefined}
 */
const currentPosition = (positions, day) => {

    if (!Array.isArray(positions) || !positions.length) {
        return undefined;
    }
    const byStartDesc = positions.slice()
        .sort((a, b) => String(dateOnly(b.activeStart) || '').localeCompare(String(dateOnly(a.activeStart) || '')));
    return byStartDesc.find(position => isActiveOn(position, day)) || byStartDesc[0];
};

/**
 * The email of an employee: the Business address when there is one, otherwise the first.
 */
const preferredEmail = (emails) => {

    if (!Array.isArray(emails) || !emails.length) {
        return undefined;
    }
    const business = emails.find(item => item && item.type === 'Business' && item.address);
    const any = emails.find(item => item && item.address);
    return (business || any || {}).address;
};

/**
 * The accounting dimensions of a position with the value active on the day.
 * @returns {Array<{dimension: string, value: string}>}
 */
const currentDimensions = (position, day) => {

    const dimensions = position && Array.isArray(position.accountingDimensions) ? position.accountingDimensions : [];
    return dimensions.map(item => ({
        dimension: item && !isEmpty(item.dimension) ? String(item.dimension) : undefined,
        value: item ? activeValue(item.dimensionValues, day) : undefined
    })).filter(item => item.dimension && !isEmpty(item.value))
        .map(item => ({ dimension: item.dimension, value: String(item.value) }));
};

/**
 * The respondent fields of an employee (GET /employees with embed=(positions), or GET /employees/{id}).
 * Only these fields leave the connector: national IDs, bank accounts, tax, salary, relatives and the
 * street address are never output (GDPR minimisation; the API has no field-level scopes).
 * @param {object} employee
 * @param {string} day YYYY-MM-DD
 * @returns {object}
 */
const toEmployeeRecord = (employee, day = today()) => {

    // eslint-disable-next-line no-underscore-dangle
    const embedded = (employee && employee._embedded) || {};
    const positions = Array.isArray(embedded.positions) ? embedded.positions : [];
    const position = currentPosition(positions, day);
    const name = activeEntry(employee.personNames, day)
        || (Array.isArray(employee.personNames) ? employee.personNames[employee.personNames.length - 1] : undefined)
        || {};
    const address = employee.address || {};
    const record = {
        id: employee.id,
        number: employee.number,
        isDraft: employee.isDraft === true,
        firstName: name.firstName,
        lastName: name.lastName,
        email: preferredEmail(employee.emails),
        positionId: position ? position.id : undefined,
        isActive: positions.some(item => isActiveOn(item, day)),
        employmentStart: position ? dateOnly(position.activeStart) || undefined : undefined,
        employmentEnd: position ? dateOnly(position.activeEnd) || undefined : undefined,
        typeOfWork: position ? activeValue(position.typeOfWork, day) : undefined,
        taxUnitId: position ? activeValue(position.taxUnitIds, day) : undefined,
        managerId: position && !isEmpty(position.manager) ? position.manager : undefined,
        accountingDimensions: currentDimensions(position, day),
        tagIds: position && Array.isArray(position.tags) ? position.tags.map(String) : [],
        city: address.cityName,
        countryCode: address.countryCode,
        payslipInEnglish: typeof employee.payslipInEnglish === 'boolean' ? employee.payslipInEnglish : undefined,
        externalIds: Array.isArray(employee.externalIds)
            ? employee.externalIds.filter(item => item && !isEmpty(item.value))
                .map(item => ({ key: item.key, value: item.value }))
            : [],
        lastChange: employee.lastChange
    };
    return compact(record);
};

/**
 * A copy without undefined, null and '' values (one level).
 */
const compact = (obj) => {

    const result = {};
    for (const [key, value] of Object.entries(obj || {})) {
        if (!isEmpty(value)) {
            result[key] = value;
        }
    }
    return result;
};

/**
 * A required ID for a URL path segment, encoded.
 */
const requireId = (context, value, label) => {

    if (isEmpty(value) || (typeof value === 'string' && !value.trim())) {
        throw new context.CancelError(label + ' is required!');
    }
    if (typeof value === 'object') {
        throw new context.CancelError(label + ' must be a single ID.');
    }
    return encodeURIComponent(String(value).trim());
};

/**
 * A date input (YYYY-MM-DD, or anything Date parses) as YYYY-MM-DD.
 */
const toDate = (context, value, label) => {

    if (isEmpty(value)) {
        return undefined;
    }
    const text = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        return text;
    }
    const date = new Date(text);
    if (isNaN(date.getTime())) {
        throw new context.CancelError(label + ' is not a valid date: ' + value);
    }
    return date.toISOString().slice(0, 10);
};

/**
 * One page of GET /employees with the positions embedded. A cursor goes with the same query as the
 * first page: the spec says Visma repeats the original query, but the live API does not (observed
 * 2026-12-14). A follow-up with the cursor alone comes back without positions and at the default
 * page size, while the cursor plus the original parameters is accepted and keeps both.
 * @returns {Promise<{employees: object[], nextToken: string|undefined}>}
 */
const getEmployeesPage = async (context, params = {}, { pageSize = MAX_PAGE_SIZE } = {}) => {

    const query = { 'page-size': pageSize, embed: '(positions)', ...params };
    const { data, headers } = await request(context, { path: '/employees', params: query });
    const body = parseBody(data) || {};
    const employees = Array.isArray(body.data) ? body.data : (Array.isArray(body) ? body : []);
    const headerNext = headers && (headers['x-cursor-next'] || headers['X-Cursor-Next']);
    return { employees, nextToken: (body.cursor && body.cursor.nextToken) || headerNext || undefined };
};

/**
 * The page size of GET /employees: MAX_PAGE_SIZE, unless the hidden component property pageSize
 * (1..200) sets a smaller one. Only E2E flows set it, to make a handful of test employees span pages.
 * @returns {number}
 */
const pageSizeProperty = (context) => {

    const value = Number(context.properties && context.properties.pageSize);
    return Number.isInteger(value) && value >= 1 && value <= MAX_PAGE_SIZE ? value : MAX_PAGE_SIZE;
};

/**
 * One pass over every page of GET /employees, following the cursor.
 * @returns {Promise<{employees: object[], truncated: boolean, duplicates: boolean}>}
 */
const scanEmployees = async (context, params, { maxPages, pageSize }) => {

    let page = await getEmployeesPage(context, params, { pageSize });
    const byId = new Map();
    let duplicates = false;
    const add = (list) => {
        for (const employee of list) {
            const id = employee && employee.id;
            if (id !== undefined && byId.has(id)) {
                duplicates = true;
                continue;
            }
            byId.set(id === undefined ? Symbol('no-id') : id, employee);
        }
    };
    add(page.employees);
    const seen = new Set();
    let pages = 1;
    while (page.nextToken && pages < maxPages) {
        if (seen.has(page.nextToken)) {
            // The same cursor twice would loop forever; Visma has nothing more to give.
            return { employees: [...byId.values()], truncated: false, duplicates };
        }
        seen.add(page.nextToken);
        page = await getEmployeesPage(context, { ...params, cursor: page.nextToken }, { pageSize });
        add(page.employees);
        pages += 1;
    }
    return { employees: [...byId.values()], truncated: Boolean(page.nextToken), duplicates };
};

/**
 * Every page of GET /employees for the given Visma filters, up to maxPages pages of pageSize employees.
 * Nothing is sent before the last page is read, so a failed request never leaves a partial output.
 *
 * The cursor is an offset and the API has no sort parameter. An employee seen on two pages means the
 * order moved between requests, so another employee may have been skipped: the pages are read once
 * more, and if the order moves again the call fails instead of returning an incomplete group.
 * @returns {Promise<{employees: object[], truncated: boolean}>} truncated: pages were left unread
 */
const getAllEmployees = async (context, params = {}, { maxPages = MAX_SCAN_PAGES, pageSize = MAX_PAGE_SIZE } = {}) => {

    let scan = await scanEmployees(context, params, { maxPages, pageSize });
    if (scan.duplicates && !scan.truncated) {
        scan = await scanEmployees(context, params, { maxPages, pageSize });
        if (scan.duplicates) {
            throw cancelError(context, 'Visma returned the employees in a different order on different pages twice, '
                + 'so some employees may be missing from the group. Try again later.');
        }
    }
    return { employees: scan.employees, truncated: scan.truncated };
};

// Outputs ------------------------------------------------------------------------------------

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
        const componentName = (context.flowDescriptor && context.flowDescriptor[context.componentId]
            && context.flowDescriptor[context.componentId].label) || context.componentId;
        const fileName = (context.config.outputFilePrefix || DEFAULT_PREFIX) + '-' + componentName + '.csv';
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
                res.push({ label: fieldLabel, value: field, schema: schemaWithoutTitle });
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
};

// One CSV cell per RFC 4180: null/undefined -> empty, objects -> JSON, and a value holding a comma,
// a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {

    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {

    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with a different
    // key order or a missing key stays under the right header.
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

// Dynamic sources ----------------------------------------------------------------------------

/**
 * One GET of an inspector source, cached per app, tenant, path and query (context.config.listCacheTTL,
 * default 120 s). The designer fires source calls in bursts; the lock lets one of them fetch.
 */
const getCached = async (context, path, params, fetch) => {

    const key = crypto.createHash('sha256')
        .update(JSON.stringify(['vismahrm', tokenCacheKey(credentials(context)), path, params || {}]))
        .digest('hex');
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const data = await fetch();
        await context.staticCache.set(key, data, context.config.listCacheTTL || (2 * 60 * 1000));
        return data;
    } finally {
        lock && lock.unlock();
    }
};

/**
 * The receive() of a private dropdown source: one page, cached when called from the inspector, errors
 * become an empty list there.
 * @param {object} context
 * @param {string} cacheId identifies what is fetched (path + params)
 * @param {function} fetchItems async () => items
 */
const sendSourceItems = async (context, cacheId, fetchItems) => {

    const { isSource } = context.properties || {};
    try {
        const items = isSource
            ? await getCached(context, cacheId, null, fetchItems)
            : await fetchItems();
        return context.sendJson({ result: items, count: items.length }, 'out');
    } catch (err) {
        if (isSource) {
            await context.log({ step: 'Visma HR picker source failed', source: cacheId, error: err.message });
            return context.sendJson({ result: [], count: 0 }, 'out');
        }
        throw err;
    }
};

// MakeApiCall --------------------------------------------------------------------------------

/**
 * Resolve a user supplied endpoint against the Employee API and refuse anything that would send the
 * token elsewhere. A relative path is relative to /v2 ("/employees" and "/v2/employees" are the same).
 * An absolute URL must be on the API origin and under /v2. Resolving through the WHATWG URL parser
 * and comparing the origin also rejects protocol-relative input (//evil.com/x).
 * @returns {string} absolute URL
 */
const resolveApiUrl = (context, url) => {

    const value = String(url).trim();
    const absolute = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//');
    let candidate = value;
    if (!absolute) {
        const path = value.startsWith('/') ? value : '/' + value;
        candidate = path === API_BASE_PATH || path.startsWith(API_BASE_PATH + '/') || path.startsWith(API_BASE_PATH + '?')
            ? path
            : API_BASE_PATH + path;
    }

    let parsed;
    try {
        parsed = new URL(candidate, API_ORIGIN);
    } catch (error) {
        throw new context.CancelError('API Endpoint Path is not a valid URL: ' + url);
    }
    if (parsed.username || parsed.password) {
        throw new context.CancelError('API Endpoint Path must not contain credentials.');
    }
    if (parsed.origin !== API_ORIGIN) {
        throw new context.CancelError('API Endpoint Path must target ' + API_ORIGIN + ', got ' + parsed.origin + '.');
    }
    if (parsed.pathname !== API_BASE_PATH && !parsed.pathname.startsWith(API_BASE_PATH + '/')) {
        throw new context.CancelError('API Endpoint Path must be under ' + API_BASE_URL + '.');
    }
    return parsed.toString();
};

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as the JSON
 * string of an object ('{"Accept":"application/json"}'). A plain object and an array of {key, value}
 * rows (also as a JSON string) are accepted too, for values mapped from a variable.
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

/**
 * Parse a textarea JSON input. Empty input means "no value"; an object is passed through.
 */
const parseJsonInput = (context, value, label) => {

    if (isEmpty(value)) {
        return undefined;
    }
    if (typeof value === 'object') {
        return value;
    }
    try {
        return JSON.parse(value);
    } catch (error) {
        throw new context.CancelError(label + ' must be valid JSON.');
    }
};

// Writes and jobs ---------------------------------------------------------------------------

const headerValue = (headers, name) => {

    if (!headers || typeof headers !== 'object') {
        return undefined;
    }
    const key = Object.keys(headers).find(item => item.toLowerCase() === name.toLowerCase());
    return key ? headers[key] : undefined;
};

const isCancel = (context, err) => Boolean(context && context.CancelError && err instanceof context.CancelError);

/**
 * The job of a 202 answer: its URL (the Location header, pinned to the API origin) and its ID.
 * @returns {{url: string, id: string}|null} null without a Location header
 */
const jobLocation = (context, response) => {

    const location = headerValue(response && response.headers, 'location');
    if (isEmpty(location)) {
        return null;
    }
    const url = resolveApiUrl(context, location);
    const id = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    return { url, id };
};

/**
 * 'succeeded', 'failed' or 'running'. Visma renamed the success status from Done to Succeeded (2021);
 * both are accepted.
 */
const jobStatus = (job) => {

    const status = String((job && job.status) || '').toLowerCase();
    if (status === 'succeeded' || status === 'done') {
        return 'succeeded';
    }
    if (status === 'failed' || status === 'partiallyfailed' || status === 'tobedeleted') {
        return 'failed';
    }
    return 'running';
};

const jobArtifacts = (job) => [job, ...(job && Array.isArray(job.artifacts) ? job.artifacts : [])].filter(Boolean);

/**
 * The validation messages of a job with the given severity ('error', 'warning'), with the JSON path of
 * the field. The rejected value (validationResults[].value) is never included: it can be a national ID
 * or a bank account.
 * @returns {string[]}
 */
const jobMessages = (job, severity) => {

    const messages = [];
    for (const artifact of jobArtifacts(job)) {
        for (const result of Array.isArray(artifact.validationResults) ? artifact.validationResults : []) {
            if (!result || String(result.severity || '').toLowerCase() !== severity || isEmpty(result.message)) {
                continue;
            }
            const text = result.jsonPath ? result.message + ' (' + result.jsonPath + ')' : String(result.message);
            if (!messages.includes(text)) {
                messages.push(text);
            }
        }
    }
    return messages;
};

/**
 * The ID of the employee or position a finished job created or changed.
 */
const jobArtifactId = (job) => {

    const artifact = jobArtifacts(job).find(item => !isEmpty(item.artifactId));
    return artifact ? artifact.artifactId : undefined;
};

const jobFailedError = (context, job, jobId) => {

    const errors = jobMessages(job, 'error');
    if (!errors.length && !isEmpty(job.message)) {
        errors.push(String(job.message));
    }
    return cancelError(context, 'Visma rejected the change (job ' + jobId + ', status ' + job.status + ')'
        + (errors.length ? ': ' + errors.join('; ') : '.'));
};

/**
 * One look at a job: the finished job, or null while it still runs. A failed job throws. Right after the
 * 202 the job may not be readable yet (404), and a transient error must not fail a change Visma
 * accepted: both count as "still running".
 */
const checkJob = async (context, job) => {

    let body;
    try {
        const response = await request(context, { url: job.url });
        body = parseBody(response && response.data) || {};
    } catch (err) {
        if (isCancel(context, err) && err.status !== 404) {
            throw err;
        }
        return null;
    }
    const status = jobStatus(body);
    if (status === 'succeeded') {
        return body;
    }
    if (status === 'failed') {
        throw jobFailedError(context, body, job.id);
    }
    return null;
};

const scheduleJobCheck = (context, job, echo) => {

    return context.setTimeout({ vismaJob: { ...job, echo } }, JOB_POLL_INTERVAL_MS);
};

/**
 * Run a write that Visma processes as a job, and deliver its result into the branch that started it.
 *
 * submit() sends the change and returns { response, echo, optional }: the 202 response, the values
 * finish() needs later (kept in the continuation), and optional: true when an answer without a job
 * (no Location header) means done. finish(job, echo) reads the result and sends the output.
 *
 * Once Visma accepted the change, nothing may make the engine run the component again with the same
 * input (it would submit the change twice): errors after the 202 become CancelErrors.
 */
const runWrite = async (context, { submit, finish }) => {

    const timeout = context.messages && context.messages.timeout && context.messages.timeout.content;
    if (timeout && timeout.vismaJob) {
        const { echo = {}, ...saved } = timeout.vismaJob;
        const job = { ...saved, url: resolveApiUrl(context, saved.url) };
        const done = await checkJob(context, job);
        if (done) {
            return finish(done, echo);
        }
        if (Date.now() >= Number(job.deadline)) {
            throw cancelError(context, 'Visma did not finish job ' + job.id + ' within ' + (JOB_TIMEOUT_MS / 60000)
                + ' minutes. The change may still be applied: check the job with Make API Call (GET '
                + new URL(job.url).pathname.replace(API_BASE_PATH, '') + ') before running the step again.');
        }
        return scheduleJobCheck(context, job, echo);
    }

    const { response, echo = {}, optional = false } = await submit();
    const location = jobLocation(context, response);
    if (!location) {
        if (optional) {
            return finish(null, echo);
        }
        throw cancelError(context, 'Visma accepted the change but returned no job to follow (no Location header), '
            + 'so its result is unknown. Check the record before running the step again.');
    }
    const job = { ...location, deadline: Date.now() + JOB_TIMEOUT_MS };
    try {
        for (const wait of JOB_INLINE_WAITS_MS) {
            await module.exports.sleep(wait);
            const done = await checkJob(context, job);
            if (done) {
                return await finish(done, echo);
            }
        }
        return await scheduleJobCheck(context, job, echo);
    } catch (err) {
        if (isCancel(context, err)) {
            throw err;
        }
        throw cancelError(context, 'Visma accepted the change (job ' + job.id + '), but following it failed: '
            + err.message + ' Check the record before running the step again.');
    }
};

/**
 * GET a single employee or position with its ETag (needed in If-Match by PUT and DELETE).
 */
const readWithEtag = async (context, path, params) => {

    const response = await request(context, { path, params });
    return { body: parseBody(response && response.data) || {}, etag: headerValue(response && response.headers, 'etag') };
};

/**
 * PUT replaces the whole record: read it with its ETag, merge(body) changes only what the user set, and
 * the PUT carries If-Match. 412 means the record changed between the read and the write: read and merge
 * once more, once. A second 412 fails.
 * @returns {Promise<object>} the 202 response of the PUT
 */
const replaceWithEtag = async (context, path, merge) => {

    for (let attempt = 0; ; attempt++) {
        const { body, etag } = await readWithEtag(context, path);
        if (isEmpty(etag)) {
            throw cancelError(context, 'Visma returned no ETag for ' + path + ', so it cannot be updated safely.');
        }
        try {
            return await request(context, { method: 'PUT', path, data: merge(body), headers: { 'If-Match': etag }, write: true });
        } catch (err) {
            if (err.status === 412 && attempt === 0) {
                continue;
            }
            throw err;
        }
    }
};

// Read-only properties of the spec, left out of a PUT body that is built from a GET.
const EMPLOYEE_READ_ONLY = ['id', 'tenantId', 'gender', 'externalIds', 'lastChange', '_embedded'];
const POSITION_READ_ONLY = ['id', 'tenantId', 'employeeId', 'shipRegister', 'vesselType', 'shippingArea', 'externalIds'];

const withoutKeys = (obj, keys) => {

    const copy = { ...(obj || {}) };
    keys.forEach(key => delete copy[key]);
    return copy;
};

// Inputs ---------------------------------------------------------------------------------------

/**
 * Normalize multiselect input (array or string) to an array.
 * Strings are treated as single values or comma-separated lists.
 * @param {string|string[]} input
 * @param {object} context
 * @param {string} fieldName human readable name for the error message
 * @returns {string[]}
 */
const normalizeMultiselectInput = (input, context, fieldName) => {

    if (Array.isArray(input)) {
        return input.map(item => String(item).trim()).filter(item => item.length > 0);
    } else if (typeof input === 'string') {
        return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
    } else {
        throw new context.CancelError(fieldName + ' must be a string or an array');
    }
};

const toNumber = (context, value, label) => {

    if (isEmpty(value)) {
        return undefined;
    }
    const number = Number(value);
    if (!Number.isFinite(number)) {
        throw new context.CancelError(label + ' must be a number: ' + value);
    }
    return number;
};

const textInput = (value) => (isEmpty(value) ? undefined : String(value).trim() || undefined);

/**
 * A boolean select input ('', 'true', 'false'): undefined leaves the value unchanged.
 */
const booleanInput = (value) => {

    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    return undefined;
};

const addDays = (date, days) => {

    const value = new Date(date + 'T00:00:00Z');
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
};

// Positions ------------------------------------------------------------------------------------

const SALARY_FIELDS = { Hourly: 'hourlySalary', Monthly: 'monthlySalary', Yearly: 'yearlySalary' };

const timeline = (value) => (isEmpty(value) ? undefined : [{ value }]);

/**
 * A new position from the inspector inputs (Create Employee, Create Position). Timeline fields get one
 * open entry: the value applies for the whole position. Salary is sent as Visma documents it
 * (contractSalaryType and the matching amount field) and never output.
 */
const buildPosition = (context, input) => {

    const {
        positionStart, positionEnd, positionEndReason, typeOfPosition, employmentForm, typeOfWork,
        workTimeAgreementId, partTimeFactor, salaryType, contractSalaryType, salaryAmount, taxUnitId, managerId, tagIds
    } = input;

    let salaryInformation;
    const amount = toNumber(context, salaryAmount, 'Salary');
    if (amount !== undefined) {
        const contract = textInput(contractSalaryType) || 'Monthly';
        if (!SALARY_FIELDS[contract]) {
            throw new context.CancelError('Contract Salary Type must be Hourly, Monthly or Yearly.');
        }
        salaryInformation = [{
            salaryType: textInput(salaryType) || (contract === 'Hourly' ? 'Hourly' : 'Period'),
            contractSalaryType: contract,
            [SALARY_FIELDS[contract]]: String(amount)
        }];
    }
    const tags = isEmpty(tagIds) ? [] : normalizeMultiselectInput(tagIds, context, 'Tag IDs');
    const factor = toNumber(context, partTimeFactor, 'Part-Time Factor');

    return compact({
        activeStart: toDate(context, positionStart, 'Position Start'),
        activeEnd: toDate(context, positionEnd, 'Position End'),
        positionEndReason: textInput(positionEndReason),
        typeOfPosition: textInput(typeOfPosition),
        employmentForm: timeline(textInput(employmentForm)),
        typeOfWork: timeline(textInput(typeOfWork)),
        workTimeAgreement: timeline(textInput(workTimeAgreementId)),
        partTimeFactors: factor === undefined ? undefined : [{ value: factor }],
        salaryInformation,
        taxUnitIds: timeline(textInput(taxUnitId)),
        manager: textInput(managerId),
        tags: tags.length ? tags : undefined
    });
};

/**
 * Set a timeline value. Without a change date the value active on the day is corrected in place (or an
 * open entry is added). With a change date the value applies from that date: the entry active then ends
 * the day before, entries starting on or after it are replaced.
 * @returns {object[]} a new timeline
 */
const setTimelineValue = (entries, value, { changeDate, day = today() } = {}) => {

    const list = Array.isArray(entries) ? entries.map(entry => ({ ...entry })) : [];
    if (!changeDate) {
        const entry = activeEntry(list, day) || list[list.length - 1];
        if (entry) {
            entry.value = value;
        } else {
            list.push({ value });
        }
        return list;
    }
    const kept = list.filter(entry => !(dateOnly(entry.activeStart) && dateOnly(entry.activeStart) >= changeDate));
    for (const entry of kept) {
        if (isActiveOn(entry, changeDate)) {
            entry.activeEnd = addDays(changeDate, -1);
        }
    }
    kept.push({ value, activeStart: changeDate });
    return kept;
};

/**
 * The day whose timeline values describe a position: today for an active position, its start for a
 * future one, its end for an ended one.
 */
const positionDay = (position, day) => {

    if (isActiveOn(position, day)) {
        return day;
    }
    const start = dateOnly(position.activeStart);
    if (start && start > day) {
        return start;
    }
    return dateOnly(position.activeEnd) || day;
};

/**
 * The output fields of a position. Salary is never output.
 */
const toPositionRecord = (position, day = today()) => {

    const at = positionDay(position, day);
    const factorValue = activeValue(position.partTimeFactors, at);
    const factor = isEmpty(factorValue) ? NaN : Number(factorValue);
    return compact({
        id: position.id,
        employeeId: position.employeeId,
        activeStart: dateOnly(position.activeStart) || undefined,
        activeEnd: dateOnly(position.activeEnd) || undefined,
        isActive: isActiveOn(position, day),
        typeOfPosition: position.typeOfPosition,
        employmentForm: activeValue(position.employmentForm, at),
        typeOfWork: activeValue(position.typeOfWork, at),
        workTimeAgreementId: activeValue(position.workTimeAgreement, at),
        partTimeFactor: Number.isFinite(factor) ? factor : undefined,
        taxUnitId: activeValue(position.taxUnitIds, at),
        positionEndReason: position.positionEndReason,
        managerId: isEmpty(position.manager) ? undefined : position.manager,
        accountingDimensions: currentDimensions(position, at),
        tagIds: Array.isArray(position.tags) ? position.tags.map(String) : []
    });
};

/**
 * GET one employee with the positions embedded, or null when it does not exist (404).
 */
const getEmployee = async (context, employeeId) => {

    try {
        const { data } = await request(context, {
            path: '/employees/' + encodeURIComponent(String(employeeId).trim()),
            params: { embed: '(positions)' }
        });
        return parseBody(data);
    } catch (err) {
        if (err.status === 404) {
            return null;
        }
        throw err;
    }
};

/**
 * Every position of an employee (GET /employees/{id}/positions, one page of up to 200: an employee has a
 * handful). The spec answers an array; an object with data is accepted as well.
 */
const getPositions = async (context, employeeId) => {

    const { data } = await request(context, {
        path: '/employees/' + encodeURIComponent(String(employeeId).trim()) + '/positions',
        params: { 'page-size': MAX_PAGE_SIZE }
    });
    const body = parseBody(data);
    if (Array.isArray(body)) {
        return body;
    }
    return body && Array.isArray(body.data) ? body.data : [];
};

/**
 * One position as output, marked isCurrent when it is the position the employee fields come from
 * (lib.currentPosition: active today, otherwise the latest).
 */
const positionOutput = (position, positions, day = today()) => {

    const current = currentPosition(positions, day);
    return { ...toPositionRecord(position, day), isCurrent: Boolean(current && current.id === position.id) };
};

/**
 * GET one position with the employee's positions (for isCurrent) as output.
 */
const getPositionOutput = async (context, employeeId, positionId) => {

    const path = '/employees/' + encodeURIComponent(String(employeeId).trim())
        + '/positions/' + encodeURIComponent(String(positionId).trim());
    let position;
    try {
        position = parseBody((await request(context, { path })).data);
    } catch (err) {
        if (err.status === 404) {
            throw cancelError(context, 'Position ' + positionId + ' of employee ' + employeeId + ' not found.');
        }
        throw err;
    }
    const positions = await getPositions(context, employeeId);
    return positionOutput(position || {}, positions.length ? positions : [position]);
};

/**
 * The job warnings of a write as plain messages (e.g. "Salary update was not performed").
 */
const jobWarnings = (job) => (job ? jobMessages(job, 'warning') : []);

// Triggers -------------------------------------------------------------------------------------

/**
 * The listener event of a tenant: the plugin route fans EMPLOYEE_CHANGED out per tenant, so one
 * tenant's events never reach another tenant's flows.
 */
const employeeChangedEvent = (tenantId) => EMPLOYEE_CHANGED_EVENT + ':' + normalizeTenantId(tenantId);

/**
 * Is a Payroll Webhooks call signed with the subscription's signature key? HMAC SHA-256 over the raw
 * body, base64, compared in constant time. No key, no signature or no body: false (fail closed).
 */
const isValidWebhookSignature = (secret, rawBody, signature) => {

    if (isEmpty(secret) || isEmpty(signature) || rawBody === undefined || rawBody === null) {
        return false;
    }
    const expected = crypto.createHmac('sha256', String(secret)).update(rawBody).digest();
    const given = Buffer.from(String(signature).trim(), 'base64');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
};

const flag = (value) => value === true || value === 'true';

/**
 * Should a change of this type be emitted for the trigger's Events property ('all' or one type)?
 */
const wantsChange = (events, changeType) => isEmpty(events) || events === 'all' || events === changeType;

/**
 * The IDs and last-change times of every employee (drafts only with includeDrafts), the baseline of
 * the Employee Changed triggers: an employee missing from it is new. Only id and lastChange are
 * requested (fields=), no positions.
 * @returns {Promise<{employees: object[], truncated: boolean}>}
 */
const employeeBaseline = async (context, { includeDrafts = false } = {}) => {

    return getAllEmployees(context, {
        fields: '(id,lastChange)',
        embed: undefined,
        includeDrafts: includeDrafts ? true : undefined
    });
};

/**
 * The most recently changed employee of the last 30 days as a trigger output, for the trigger test()
 * methods (read-only, one record).
 * @returns {Promise<object|null>}
 */
const latestChangedEmployee = async (context, { includeDrafts = false } = {}) => {

    const day = today();
    const { employees } = await getAllEmployees(context, {
        fromLastChangedDate: addDays(day, -30),
        includeDrafts: includeDrafts ? true : undefined
    });
    const latest = employees.slice()
        .sort((a, b) => String(b.lastChange || '').localeCompare(String(a.lastChange || '')))[0];
    return latest ? toEmployeeRecord(latest, day) : null;
};

module.exports = {
    API_ORIGIN,
    API_BASE_URL,
    TOKEN_URL,
    READ_SCOPE,
    WRITE_SCOPE,
    JOB_INLINE_WAITS_MS,
    JOB_POLL_INTERVAL_MS,
    JOB_TIMEOUT_MS,
    WEBHOOK_SIGNATURE_HEADER,
    EMPLOYEE_MEDIA_TYPE,
    MAX_PAGE_SIZE,
    MAX_SCAN_PAGES,
    MIN_CONNECTION_KEY_LENGTH,
    credentials,
    parseTenantKeys,
    assertTenantEntitled,
    getAccessToken,
    authHeaders,
    errorDetail,
    retryDelay,
    request,
    sleep,
    today,
    isActiveOn,
    activeEntry,
    activeValue,
    currentPosition,
    preferredEmail,
    currentDimensions,
    toEmployeeRecord,
    compact,
    isEmpty,
    requireId,
    toDate,
    getEmployeesPage,
    getAllEmployees,
    pageSizeProperty,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv,
    getCached,
    sendSourceItems,
    resolveApiUrl,
    kvToObject,
    parseJsonInput,
    parseBody,
    headerValue,
    isCancel,
    jobLocation,
    jobStatus,
    jobArtifactId,
    jobWarnings,
    runWrite,
    readWithEtag,
    replaceWithEtag,
    EMPLOYEE_READ_ONLY,
    POSITION_READ_ONLY,
    withoutKeys,
    normalizeMultiselectInput,
    toNumber,
    textInput,
    booleanInput,
    addDays,
    buildPosition,
    setTimelineValue,
    toPositionRecord,
    getPositions,
    positionOutput,
    getPositionOutput,
    getEmployee,
    employeeChangedEvent,
    isValidWebhookSignature,
    flag,
    wantsChange,
    employeeBaseline,
    latestChangedEmployee,
    // for unit tests
    clearTokenCache: () => tokenCache.clear()
};
