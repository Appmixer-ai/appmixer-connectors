'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// BambooHR API: https://documentation.bamboohr.com/reference
// Every company has its own host, https://<companyDomain>.bamboohr.com (the documented base
// since 2025-07-03). The legacy https://api.bamboohr.com/api/gateway.php/<companyDomain> is not used.

const DEFAULT_PREFIX = 'bamboohr-objects-export';

// The company domain is typed by the user and becomes the request host, and the access token and
// the client secret are sent to that host. Accept the subdomain only ("acme"), or the full BambooHR host
// ("acme.bamboohr.com"): "evil.example/x?" would otherwise send them to evil.example.
const COMPANY_DOMAIN_PATTERN = /^([a-z0-9][a-z0-9-]*)(\.bamboohr\.com)?$/i;

/**
 * The origin of the company's API. Every request goes through here: auth.js, the components and
 * MakeApiCall. Throws before any request when the value is not a BambooHR company domain.
 * @param {string} companyDomain the Company Domain field of the connected account
 * @returns {string} https://<companyDomain>.bamboohr.com
 */
const serviceOrigin = (companyDomain) => {

    const match = typeof companyDomain === 'string' ? companyDomain.match(COMPANY_DOMAIN_PATTERN) : null;
    if (!match) {
        throw new Error(
            'Invalid BambooHR company domain. Enter the subdomain only, e.g. "acme" for acme.bamboohr.com.'
        );
    }
    return `https://${match[1].toLowerCase()}.bamboohr.com`;
};

/**
 * The OAuth access token of the connected account as a Bearer header.
 * @param {string} accessToken
 * @returns {object}
 */
const authHeaders = (accessToken) => ({ 'Authorization': `Bearer ${accessToken}` });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const headerValue = (headers, name) => {

    if (!headers) {
        return undefined;
    }
    const key = Object.keys(headers).find(item => item.toLowerCase() === name);
    return key ? headers[key] : undefined;
};

/**
 * BambooHR puts the reason of an error into the X-BambooHR-Error-Message header; newer endpoints
 * answer with a JSON body { error: { message } } or { message }.
 * @param {object} response axios-like error response
 * @returns {string}
 */
const errorDetail = (response) => {

    if (!response) {
        return '';
    }
    const parts = [];
    const header = headerValue(response.headers, 'x-bamboohr-error-message');
    if (header) {
        parts.push(header);
    }
    const body = response.data;
    if (body && typeof body === 'object' && !Buffer.isBuffer(body)) {
        const error = body.error && typeof body.error === 'object' ? body.error : body;
        if (error.message) {
            parts.push(error.message);
        }
        if (error.fields && typeof error.fields === 'object') {
            parts.push(JSON.stringify(error.fields));
        }
    } else if (typeof body === 'string' && body.trim() && body.length < 500 && !/<html/i.test(body)) {
        parts.push(body.trim());
    }
    return parts.join('; ');
};

// Request errors a retry cannot fix: validation, permissions, unknown IDs, wrong workflow state.
const CANCEL_STATUSES = [400, 401, 403, 404, 406, 409, 412, 413, 415, 422];

/**
 * context.httpRequest on the company's API with the OAuth access token, Accept: application/json (many
 * BambooHR endpoints answer in XML without it), a retry on 429/503 that honours Retry-After, and
 * a CancelError with the BambooHR message for errors a retry cannot fix.
 * @param {object} context
 * @param {object} options { method, path (e.g. /api/v1/employees) or url, params, data, headers, responseType }
 * @returns {Promise<object>} the httpRequest response ({ data, status, headers })
 */
const request = async (context, options, { maxRetries = 2 } = {}) => {

    const { method = 'GET', path, url, params, data, headers = {}, responseType } = options;
    const target = url || `${serviceOrigin(context.auth.companyDomain)}${path}`;
    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
        try {
            const requestOptions = {
                method,
                url: target,
                headers: { 'Accept': 'application/json', ...headers, ...authHeaders(context.auth.accessToken) }
            };
            if (params && Object.keys(params).length) {
                requestOptions.params = params;
            }
            if (data !== undefined) {
                requestOptions.data = data;
            }
            if (responseType) {
                requestOptions.responseType = responseType;
            }
            return await context.httpRequest(requestOptions);
        } catch (err) {
            const status = err.response && err.response.status;
            if (status === 429 || status === 503) {
                const retryAfter = parseInt(headerValue(err.response.headers, 'retry-after'), 10);
                const waitMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 2000 * Math.pow(2, attempt);
                // Short waits are retried here; a long one goes back to the engine, which retries later.
                if (attempt < maxRetries && waitMs <= 15000) {
                    await context.log({ step: 'rate-limited', status, attempt, waitMs });
                    await sleep(waitMs);
                    attempt += 1;
                    continue;
                }
                throw err;
            }
            if (CANCEL_STATUSES.includes(status)) {
                const detail = errorDetail(err.response);
                const cancel = new context.CancelError(`BambooHR returned ${status}${detail ? ': ' + detail : ''}`);
                // Make API Call passes the API's error answer through.
                cancel.response = err.response;
                throw cancel;
            }
            throw err;
        }
    }
};

/**
 * BambooHR IDs (employees, rows, requests, files, reports) are numeric. Checking them before they
 * go into a URL path keeps user input from changing the path.
 * @returns {string}
 */
const requireId = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        throw new context.CancelError(`${label} is required!`);
    }
    const text = String(value).trim();
    if (!/^\d+$/.test(text)) {
        throw new context.CancelError(`${label} must be a numeric BambooHR ID, got "${value}".`);
    }
    return text;
};

/**
 * A table name (jobInfo, compensation, employmentStatus, customXyz). Checked because it goes into
 * the URL path.
 */
const requireTableName = (context, value) => {

    if (value === undefined || value === null || value === '') {
        throw new context.CancelError('Table is required!');
    }
    const text = String(value).trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(text)) {
        throw new context.CancelError(`Table must be a BambooHR table name such as jobInfo, got "${value}".`);
    }
    return text;
};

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
        return input;
    } else if (typeof input === 'string') {
        return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
    } else {
        throw new context.CancelError(`${fieldName} must be a string or an array`);
    }
};

/**
 * YYYY-MM-DD, the date format of BambooHR (time off, table rows, hire dates). A date-time from
 * the designer is cut to its UTC date.
 */
const toDate = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const text = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        return text;
    }
    const date = new Date(text);
    if (isNaN(date.getTime())) {
        throw new context.CancelError(`${label} is not a valid date: ${value}`);
    }
    return date.toISOString().slice(0, 10);
};

/**
 * ISO 8601 in UTC without fractional seconds (2026-01-05T13:45:00Z), as updatedSince and since want it.
 */
const toIsoSeconds = (date) => new Date(date).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Parse a textarea JSON input. Empty input means "no body"; an object is passed through
 * (the designer may already have parsed a variable).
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
        throw new context.CancelError(`${label} must be valid JSON.`);
    }
};

/**
 * A JSON object input of field name to value ("Additional Fields", "Row Fields").
 */
const parseFieldsObject = (context, value, label) => {

    const parsed = parseJsonInput(context, value, label);
    if (parsed === undefined) {
        return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new context.CancelError(`${label} must be a JSON object, e.g. {"jobTitle": "Engineer"}.`);
    }
    return parsed;
};

/**
 * Keep only the keys whose value is set, for request bodies: an empty input is not sent.
 */
const compact = (body) => {

    const result = {};
    for (const [key, value] of Object.entries(body)) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (Array.isArray(value) && value.length === 0) {
            continue;
        }
        result[key] = value;
    }
    return result;
};

/**
 * Drop the keys BambooHR sends as null, so an output field is either present with a value of its
 * type or absent.
 */
const withoutNulls = (record) => {

    const result = {};
    for (const [key, value] of Object.entries(record || {})) {
        if (value !== null && value !== undefined) {
            result[key] = value;
        }
    }
    return result;
};

// Employees ------------------------------------------------------------------------------

// GET /api/v1/employees/{id} returns only `id` unless fields are named. These are the fields
// Get Employee and the employee triggers read when the user picks none (short field names of
// the employee endpoints, see List Fields).
const DEFAULT_EMPLOYEE_FIELDS = [
    'employeeNumber', 'firstName', 'lastName', 'preferredName', 'displayName', 'workEmail', 'mobilePhone',
    'workPhone', 'jobTitle', 'department', 'division', 'location', 'supervisor', 'status', 'hireDate'
];

/**
 * One employee with the given fields (or the default set). Throws a CancelError on 403/404.
 * @returns {Promise<object>} { id, ...fields }
 */
const getEmployee = async (context, employeeId, fields) => {

    const { data } = await request(context, {
        path: `/api/v1/employees/${encodeURIComponent(employeeId)}`,
        params: { fields: (fields && fields.length ? fields : DEFAULT_EMPLOYEE_FIELDS).join(',') }
    });
    return withoutNulls(data);
};

/**
 * The employee ID of a created employee: the JSON body carries it, older responses only the
 * Location header (…/v1/employees/123).
 */
const idFromCreated = (response) => {

    const body = response.data;
    if (body && typeof body === 'object' && body.id !== undefined && body.id !== null) {
        return String(body.id);
    }
    const location = headerValue(response.headers, 'location');
    const match = typeof location === 'string' ? location.match(/(\d+)\/?$/) : null;
    return match ? match[1] : undefined;
};

/**
 * The request body of Create Employee and Update Employee: the named inputs over Additional Fields,
 * empty inputs left out.
 */
const employeeBody = (context, input) => {

    const additional = parseFieldsObject(context, input.additionalFields, 'Additional Fields');
    return compact({
        ...additional,
        firstName: input.firstName,
        lastName: input.lastName,
        workEmail: input.workEmail,
        jobTitle: input.jobTitle,
        department: input.department,
        division: input.division,
        location: input.location,
        hireDate: toDate(context, input.hireDate, 'Hire Date'),
        mobilePhone: input.mobilePhone,
        workPhone: input.workPhone
    });
};

/**
 * The changed-employees feed (GET /api/v1/employees/changed): { latest, employees: { id: {...} } }
 * as an array, newest first.
 * @returns {Promise<{latest: string, changes: Array<{employeeId: string, action: string, lastChanged: string}>}>}
 */
const getChangedEmployees = async (context, since, type) => {

    const { data } = await request(context, {
        path: '/api/v1/employees/changed',
        params: compact({ since: toIsoSeconds(since), type: type && type !== 'all' ? type : undefined })
    });
    const employees = data && data.employees && typeof data.employees === 'object' ? data.employees : {};
    const changes = Object.entries(employees).map(([key, change]) => withoutNulls({
        employeeId: String((change && change.id) || key),
        action: change && change.action,
        lastChanged: change && change.lastChanged
    }));
    changes.sort((a, b) => String(b.lastChanged).localeCompare(String(a.lastChanged)));
    return { latest: data && data.latest, changes };
};

// Time off --------------------------------------------------------------------------------

/**
 * GET /api/v1/time_off/requests. The endpoint has no paging: it returns every match.
 */
const listTimeOffRequests = async (context, params) => {

    const { data } = await request(context, { path: '/api/v1/time_off/requests', params: compact(params) });
    return Array.isArray(data) ? data : [];
};

/**
 * A time off request of the list endpoint in the shape the components emit: null values and
 * empty notes are left out.
 */
const mapTimeOffRequest = (item) => {

    const result = withoutNulls(item);
    if (result.notes && typeof result.notes === 'object' && !Array.isArray(result.notes)) {
        result.notes = withoutNulls(result.notes);
    }
    return result;
};

// Webhook triggers ------------------------------------------------------------------------

const SIGNATURE_HEADER = 'x-bamboohr-signature';
const TIMESTAMP_HEADER = 'x-bamboohr-timestamp';

/**
 * Register the trigger's webhook URL for one event (POST /api/v1/webhooks, a permissioned
 * webhook of the connected user). BambooHR returns a privateKey once, at creation: receive()
 * needs it to check the signature, so it goes into the state.
 * @returns {Promise<{webhookId: string, privateKey: string}>}
 */
const registerWebhook = async (context, event, monitorFields) => {

    const body = {
        // BambooHR answers 500 to a long name (62 characters failed, 45 passed): short component ID.
        name: `Appmixer ${event} ${String(context.componentId).slice(0, 8)}`.slice(0, 50),
        url: context.getWebhookUrl(),
        format: 'json',
        events: [event]
    };
    if (monitorFields && monitorFields.length) {
        body.monitorFields = monitorFields;
    }
    const { data } = await request(context, { method: 'POST', path: '/api/v1/webhooks', data: body });
    if (!data || !data.id || !data.privateKey) {
        throw new Error('BambooHR did not return the webhook ID and private key.');
    }
    return { webhookId: String(data.id), privateKey: data.privateKey };
};

const unregisterWebhook = async (context, webhookId) => {

    if (!webhookId) {
        return;
    }
    try {
        await request(context, { method: 'DELETE', path: `/api/v1/webhooks/${encodeURIComponent(webhookId)}` });
    } catch (err) {
        // Already deleted in BambooHR: nothing left to clean up.
        if (!/returned 404/.test(err.message)) {
            throw err;
        }
    }
};

/**
 * BambooHR signs each call: X-BambooHR-Signature = hex HMAC-SHA256 of (raw body + the
 * X-BambooHR-Timestamp header) with the webhook's privateKey. The raw body is used when the
 * engine has it; otherwise the parsed JSON is serialized again (BambooHR sends compact JSON).
 * @param {string} privateKey
 * @param {object} content context.messages.webhook.content
 * @returns {boolean}
 */
const verifySignature = (privateKey, content) => {

    const headers = content.headers || {};
    const signature = headerValue(headers, SIGNATURE_HEADER);
    const timestamp = headerValue(headers, TIMESTAMP_HEADER);
    if (typeof privateKey !== 'string' || !privateKey || typeof signature !== 'string'
        || timestamp === undefined || timestamp === null || timestamp === '') {
        return false;
    }
    const bodies = [];
    if (content.rawBody) {
        bodies.push(Buffer.isBuffer(content.rawBody) ? content.rawBody.toString('utf8') : String(content.rawBody));
    }
    if (typeof content.data === 'string') {
        bodies.push(content.data);
    } else if (content.data !== undefined) {
        const json = JSON.stringify(content.data);
        bodies.push(json);
        // PHP's json_encode escapes slashes by default.
        bodies.push(json.replace(/\//g, '\\/'));
    }
    const actual = Buffer.from(signature.trim().toLowerCase(), 'utf8');
    return bodies.some(body => {
        const expected = Buffer.from(
            crypto.createHmac('sha256', privateKey).update(body + String(timestamp)).digest('hex'),
            'utf8'
        );
        return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    });
};

/**
 * The event of an event-based webhook call: { type, timestamp, data: { companyId, employeeId,
 * changedFields? } }, flattened.
 */
const eventFromPayload = (body) => {

    const data = body && body.data && typeof body.data === 'object' ? body.data : {};
    const event = {
        eventType: body && body.type,
        eventTimestamp: body && body.timestamp,
        companyId: data.companyId !== undefined && data.companyId !== null ? String(data.companyId) : undefined,
        employeeId: data.employeeId !== undefined && data.employeeId !== null ? String(data.employeeId) : undefined
    };
    if (Array.isArray(data.changedFields)) {
        event.changedFields = data.changedFields;
    }
    return withoutNulls(event);
};

/**
 * What the employee triggers emit: the event, and for created/updated the employee's current
 * record (the default field set) read back by its ID.
 */
const toEmployeeEventOutput = async (context, event) => {

    if (event.eventType === 'employee.deleted') {
        return event;
    }
    try {
        const employee = await getEmployee(context, event.employeeId);
        return { ...employee, ...event };
    } catch (err) {
        // The connected user may not see the employee (403), or it is gone already (404): the event
        // still fires, without the record. Throwing would make BambooHR redeliver into the same failure.
        if (!/returned (403|404)/.test(err.message)) {
            throw err;
        }
        await context.log({ step: 'Employee not readable, emitting the event only', employeeId: event.employeeId, error: err.message });
        return { id: event.employeeId, ...event };
    }
};

/**
 * Shared receive() of the webhook triggers: check the signature, ignore other events and repeated
 * deliveries, read the employee back and emit.
 * @param {object} context
 * @param {string} event employee.created | employee.updated | employee.deleted
 */
const receiveEmployeeWebhook = async (context, event) => {

    const content = context.messages.webhook.content;
    const { privateKey } = await context.loadState() || {};

    // Fail closed: verify before any API request or emit.
    if (!verifySignature(privateKey, content)) {
        await context.log({ step: 'Rejected a webhook call with a missing or invalid X-BambooHR-Signature header.' });
        return context.response({ error: 'Forbidden' }, 403);
    }

    const payload = eventFromPayload(content.data || {});
    if (payload.eventType !== event || !payload.employeeId || !/^\d+$/.test(payload.employeeId)) {
        return context.response({});
    }

    // BambooHR retries a delivery after a 5xx; the same event must not fire twice.
    const dedupeId = [payload.employeeId, payload.eventTimestamp, (payload.changedFields || []).join(',')].join(':');
    const cacheKey = ['bamboohr', context.componentId, event, dedupeId].join('-');
    let lock;
    try {
        lock = await context.lock(cacheKey, { ttl: 10 * 1000, retryDelay: 500, maxRetryCount: 3 });
        if (await context.staticCache.get(cacheKey)) {
            return;
        }
        const output = await toEmployeeEventOutput(context, payload);
        await context.sendJson(output, 'out');
        await context.staticCache.set(cacheKey, true, 60 * 60 * 1000);
    } finally {
        lock && await lock.unlock();
        // Always acknowledge a verified call: a failure here would fail again on every redelivery.
        await context.response({});
    }
};

/**
 * Flow Test Mode of the employee triggers: the newest real change of the kind (read-only, from
 * the changed-employees feed of the last 30 days), in the shape receive() emits.
 * @returns {Promise<object|null>}
 */
const latestEmployeeEventExample = async (context, event) => {

    const type = { 'employee.created': 'inserted', 'employee.updated': 'updated', 'employee.deleted': 'deleted' }[event];
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const { changes } = await getChangedEmployees(context, since, type);
    const change = changes[0];
    if (!change) {
        return null;
    }
    const payload = withoutNulls({
        eventType: event,
        eventTimestamp: change.lastChanged,
        employeeId: change.employeeId
    });
    return toEmployeeEventOutput(context, payload);
};

// Dynamic sources -------------------------------------------------------------------------

const getCacheKey = (parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * One GET of an inspector source, cached per account, path and query (context.config.listCacheTTL,
 * default 120 s). The designer fires source calls in bursts; the lock lets one of them fetch.
 */
const getCached = async (context, path, params) => {

    const origin = serviceOrigin(context.auth.companyDomain);
    const key = getCacheKey(['bamboohr', origin, context.auth.refreshToken || context.auth.accessToken, path, params || {}]);
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const { data } = await request(context, { path, params });
        await context.staticCache.set(key, data, context.config.listCacheTTL || (2 * 60 * 1000));
        return data;
    } finally {
        lock && await lock.unlock();
    }
};

// Files -------------------------------------------------------------------------------------

/**
 * A multipart/form-data body without a dependency: text fields and one file.
 * @returns {{ body: Buffer, contentType: string }}
 */
const buildMultipart = (fields, file) => {

    const boundary = `----appmixer${crypto.randomBytes(12).toString('hex')}`;
    const parts = [];
    for (const [name, value] of Object.entries(fields)) {
        if (value === undefined || value === null) {
            continue;
        }
        parts.push(Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8'
        ));
    }
    const safeName = String(file.filename).replace(/["\r\n]/g, '_');
    parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${safeName}"\r\n`
        + `Content-Type: ${file.contentType || 'application/octet-stream'}\r\n\r\n`, 'utf8'
    ));
    parts.push(file.content);
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
    return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
};

/**
 * The file name of a Content-Disposition header (filename*=UTF-8''… or filename="…").
 */
const fileNameFromDisposition = (disposition) => {

    if (typeof disposition !== 'string') {
        return undefined;
    }
    const encoded = disposition.match(/filename\*=(?:UTF-8'')?([^;]+)/i);
    if (encoded) {
        try {
            return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, ''));
        } catch (err) {
            // fall through to the plain form
        }
    }
    const plain = disposition.match(/filename="?([^";]+)"?/i);
    return plain ? plain[1].trim() : undefined;
};

// MakeApiCall --------------------------------------------------------------------------------

/**
 * Resolve a user supplied endpoint (relative path or absolute URL) against the company's API
 * origin and refuse anything that would send the access token somewhere else. Resolving through the
 * WHATWG URL parser and comparing the origin also rejects protocol-relative input (//evil.com/x).
 * @param {object} context
 * @param {string} url relative path (e.g. /api/v1/meta/fields) or absolute URL on the company host
 * @returns {string} absolute URL on the company host
 */
const resolveApiUrl = (context, url) => {

    const origin = serviceOrigin(context.auth.companyDomain);
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
        ? url
        : `${url.startsWith('/') ? '' : '/'}${url}`;

    let parsed;
    try {
        parsed = new URL(candidate, origin);
    } catch (error) {
        throw new context.CancelError(`API Endpoint Path is not a valid URL: ${url}`);
    }
    if (parsed.username || parsed.password) {
        throw new context.CancelError('API Endpoint Path must not contain credentials.');
    }
    if (parsed.origin !== origin) {
        throw new context.CancelError(`API Endpoint Path must target ${origin}, got ${parsed.origin}.`);
    }
    return parsed.toString();
};

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as the
 * JSON string of an object ('{"Accept":"application/json"}'). A plain object and an array of
 * {key, value} rows (also as a JSON string) are accepted too, for values mapped from a variable.
 * @param {string|object|Array<{key: string, value: *}>} value
 * @returns {object}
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

// outputType ---------------------------------------------------------------------------------

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value holding a comma,
// a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {

    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {

    // An empty result set is ordinary (new account, filter matches nothing): an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with a different
    // key order or a missing key stays under the right header.
    const columns = [];
    for (const record of records) {
        for (const key of Object.keys(record)) {
            if (!columns.includes(key)) {
                columns.push(key);
            }
        }
    }
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

module.exports = {

    DEFAULT_EMPLOYEE_FIELDS,

    serviceOrigin,
    authHeaders,
    request,
    errorDetail,
    requireId,
    requireTableName,
    normalizeMultiselectInput,
    toDate,
    toIsoSeconds,
    parseJsonInput,
    parseFieldsObject,
    compact,
    withoutNulls,

    getEmployee,
    idFromCreated,
    employeeBody,
    getChangedEmployees,

    listTimeOffRequests,
    mapTimeOffRequest,

    registerWebhook,
    unregisterWebhook,
    verifySignature,
    eventFromPayload,
    receiveEmployeeWebhook,
    latestEmployeeEventExample,

    getCached,
    buildMultipart,
    fileNameFromDisposition,

    resolveApiUrl,
    kvToObject,
    toCsv,

    async sendArrayOutput({ context, outputPortName = 'out', outputType = 'array', records = [] }) {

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
    },

    getOutputPortOptions(context, outputType, itemSchema, { label, value }) {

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
    }
};
