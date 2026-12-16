'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Personio Public API: https://developer.personio.de/reference
// v2 for persons, employments, absence and attendance periods, projects, documents (read),
// reports, org data, recruiting and webhooks; v1 only where v2 has no endpoint (document upload,
// document categories, absence balance).
const API_ORIGIN = 'https://api.personio.de';

// "Very strongly recommended" on every request, UPPER_SNAKE_CASE values:
// https://developer.personio.de/reference/include-our-headers-in-your-requests
const PERSONIO_HEADERS = {
    'X-Personio-Partner-ID': 'APPMIXER',
    'X-Personio-App-ID': 'APPMIXER'
};

const DEFAULT_PREFIX = 'personio-objects-export';

// Renew an access token this long before Personio expires it (tokens live 24 hours).
const TOKEN_RENEW_MARGIN_MS = 5 * 60 * 1000;

// Access tokens per worker process: key -> { token, expiresAt }. The key is a hash of the client ID
// and secret, so a changed secret never reuses a token of the old one.
const tokenCache = new Map();

// The webhook header that carries the per-registration secret (auth_type CUSTOM).
const WEBHOOK_SECRET_HEADER = 'X-Appmixer-Webhook-Secret';
const SIGNATURE_HEADER = 'x-personio-webhook-signature';
const TIMESTAMP_HEADER = 'x-personio-webhook-timestamp';
// Personio recommends rejecting deliveries whose timestamp is more than 5 minutes off.
const SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;

const cancelError = (context, message) => {

    return context && context.CancelError ? new context.CancelError(message) : new Error(message);
};

const isEmpty = (value) => value === undefined || value === null || value === '';

/**
 * The client credentials of the account. Components read them from context.auth, the auth.js
 * callbacks from the context itself.
 * @param {object} context
 * @returns {{clientId: string, clientSecret: string}}
 */
const credentials = (context) => {

    const source = context.auth && context.auth.clientId ? context.auth : context;
    return {
        clientId: typeof source.clientId === 'string' ? source.clientId.trim() : source.clientId,
        clientSecret: typeof source.clientSecret === 'string' ? source.clientSecret.trim() : source.clientSecret
    };
};

const tokenCacheKey = (clientId, clientSecret) => crypto.createHash('sha256')
    .update(String(clientId) + '\n' + String(clientSecret)).digest('hex');

/**
 * Readable message of a Personio error response. v2 answers { errors: [{ title, detail }] },
 * v1 { success: false, error: { message } }, the token endpoint { error, error_description }.
 * @param {object} err
 * @returns {string|null}
 */
const errorDetail = (err) => {

    const body = err && err.response && err.response.data;
    let parsed = body;
    if (Buffer.isBuffer(body)) {
        parsed = body.toString('utf8');
    }
    if (typeof parsed === 'string') {
        try {
            parsed = JSON.parse(parsed);
        } catch (e) {
            return parsed.trim() ? parsed.trim().slice(0, 500) : null;
        }
    }
    if (!parsed || typeof parsed !== 'object') {
        return null;
    }
    if (Array.isArray(parsed.errors) && parsed.errors.length) {
        return parsed.errors.map(item => {
            if (!item || typeof item !== 'object') {
                return String(item);
            }
            return [item.title, item.detail].filter(Boolean).join(': ');
        }).filter(Boolean).join('; ');
    }
    if (parsed.error && typeof parsed.error === 'object') {
        const data = parsed.error.error_data ? ' ' + JSON.stringify(parsed.error.error_data) : '';
        return (parsed.error.message || JSON.stringify(parsed.error)) + data;
    }
    if (parsed.error_description || parsed.error) {
        return [parsed.error, parsed.error_description].filter(Boolean).join(': ');
    }
    if (parsed.message) {
        return parsed.message;
    }
    return null;
};

/**
 * An access token of the account (client credentials grant, POST /v2/auth/token). No scope is
 * requested, so the token carries every scope of the credential. Cached in memory until shortly
 * before it expires.
 * @param {object} context
 * @param {object} [options] { force: true } skips the cache
 * @returns {Promise<string>}
 */
const getAccessToken = async (context, { force = false } = {}) => {

    const { clientId, clientSecret } = credentials(context);
    if (!clientId || !clientSecret) {
        throw cancelError(context, 'The Personio account needs a Client ID and a Client Secret.');
    }
    const key = tokenCacheKey(clientId, clientSecret);
    const cached = tokenCache.get(key);
    if (!force && cached && cached.expiresAt - TOKEN_RENEW_MARGIN_MS > Date.now()) {
        return cached.token;
    }

    let response;
    try {
        response = await context.httpRequest({
            method: 'POST',
            url: API_ORIGIN + '/v2/auth/token',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json',
                ...PERSONIO_HEADERS
            },
            data: new URLSearchParams({
                grant_type: 'client_credentials',
                client_id: clientId,
                client_secret: clientSecret
            }).toString()
        });
    } catch (err) {
        const status = err && err.response && err.response.status;
        const message = 'Personio token request failed' + (status ? ' (' + status + ')' : '') + ': '
            + (errorDetail(err) || err.message)
            + '. Check the Client ID and Client Secret of the API credential.';
        const retryable = !status || status >= 500 || status === 429;
        const error = retryable ? new Error(message) : cancelError(context, message);
        error.status = status;
        error.personioAuth = true;
        throw error;
    }
    const data = (response && response.data) || {};
    if (!data.access_token) {
        const error = cancelError(context, 'Personio returned no access token for the API credential.');
        error.personioAuth = true;
        throw error;
    }
    const lifetimeMs = Number(data.expires_in) > 0 ? Number(data.expires_in) * 1000 : 24 * 60 * 60 * 1000;
    tokenCache.set(key, { token: data.access_token, expiresAt: Date.now() + lifetimeMs });
    return data.access_token;
};

/**
 * The one place that turns the connected account into request headers.
 * @param {object} context
 * @param {object} [options] { forceToken: true } requests a new access token
 * @returns {Promise<object>}
 */
const authHeaders = async (context, { forceToken = false } = {}) => {

    const token = await getAccessToken(context, { force: forceToken });
    return { ...PERSONIO_HEADERS, 'Authorization': 'Bearer ' + token };
};

/**
 * Call the Personio API with the account's access token.
 * A 401 renews the token once and repeats the request. Client errors (400, 403, 404, 409, 422 ...)
 * become a CancelError with Personio's own message, since retrying cannot fix them; 408, 429 and
 * 5xx stay retryable.
 * @param {object} context
 * @param {object} options { method, path, url, params, data, headers, responseType }
 * @returns {Promise<object>} the response ({ data, status, headers })
 */
const request = async (context, {
    method = 'GET', path, url, params, data, headers = {}, responseType
} = {}) => {

    const options = {
        method,
        url: url || (API_ORIGIN + path),
        headers: { 'Accept': 'application/json', ...headers, ...(await authHeaders(context)) }
    };
    if (params && Object.keys(params).length) {
        options.params = params;
    }
    if (data !== undefined) {
        options.data = data;
    }
    if (responseType) {
        options.responseType = responseType;
    }
    try {
        try {
            return await context.httpRequest(options);
        } catch (err) {
            const unauthorized = err && err.response && err.response.status === 401;
            const replayable = !(data && typeof data.pipe === 'function');
            if (!unauthorized || !replayable) {
                throw err;
            }
            // The cached token was revoked or expired early: get a new one and retry once.
            options.headers = { 'Accept': 'application/json', ...headers, ...(await authHeaders(context, { forceToken: true })) };
            return await context.httpRequest(options);
        }
    } catch (err) {
        if (err && err.personioAuth) {
            throw err;
        }
        const status = err && err.response && err.response.status;
        const detail = errorDetail(err);
        const hint = status === 403
            ? ' Check that the API credential has the scope and the readable attributes this action needs.'
            : '';
        const message = 'Personio API error' + (status ? ' (' + status + ')' : '') + ': '
            + (detail || err.message) + hint;
        const retryable = !status || status >= 500 || status === 429 || status === 408;
        const error = retryable ? new Error(message) : cancelError(context, message);
        error.status = status;
        throw error;
    }
};

/**
 * The items of one page of a v2 list endpoint ({ _data: [...], _meta: { links: { next } } }).
 * @returns {Promise<{items: object[], next: string|null}>}
 */
const getPage = async (context, path, params) => {

    const { data } = await request(context, { path, params });
    return pageOf(data);
};

const pageOf = (data) => {

    const { _data: list, _meta: meta } = data || {};
    const items = Array.isArray(list) ? list : [];
    const next = meta && meta.links && meta.links.next;
    return { items, next: next ? (typeof next === 'string' ? next : next.href || null) : null };
};

/**
 * Remove the _meta (links) of an API object; it is not part of the output contract.
 */
const withoutMeta = (item) => {

    if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return item;
    }
    // eslint-disable-next-line no-unused-vars
    const { _meta, ...rest } = item;
    return rest;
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
 * A comma-separated list of IDs (text input) as Personio's comma-separated filter value.
 */
const idList = (value) => {

    if (isEmpty(value)) {
        return undefined;
    }
    const items = (Array.isArray(value) ? value : String(value).split(','))
        .map(item => String(item).trim()).filter(Boolean);
    return items.length ? items.join(',') : undefined;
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
 * A time of day input (H:MM, HH:MM or HH:MM:SS) as HH:MM:SS.
 */
const toTime = (context, value, label) => {

    if (isEmpty(value)) {
        return undefined;
    }
    const match = String(value).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59 || (match[3] && Number(match[3]) > 59)) {
        throw new context.CancelError(label + ' must be a time of day like 09:30, got: ' + value);
    }
    return match[1].padStart(2, '0') + ':' + match[2] + ':' + (match[3] || '00');
};

/**
 * A local date and time without offset, as Personio's periods use it (2026-03-02T09:30:00).
 */
const localDateTime = (date, time) => date + 'T' + (time || '00:00:00');

/**
 * The next calendar day of a YYYY-MM-DD date.
 */
const nextDay = (date) => {

    const day = new Date(date + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() + 1);
    return day.toISOString().slice(0, 10);
};

/**
 * starts_from / ends_at of an absence period. Dates are local to the person (no offset). A day-based
 * absence starts at midnight of its first day and ends at midnight AFTER its last day: Personio
 * reads 2026-07-06T00:00 -> 2026-07-07T00:00 as the single day 2026-07-06 and rejects a period
 * whose start and end are the same midnight. The half-day type says whether the whole day counts
 * (FIRST_HALF at the start, SECOND_HALF at the end) or only half of it (SECOND_HALF at the start:
 * from midday of the first day; FIRST_HALF at the end: until midday of the last day). Hour-based
 * absences carry the time of day and no half-day type.
 * @param {object} context
 * @param {object} options { date, time, half, label, defaultHalf, end: true for ends_at }
 * @returns {object|undefined} undefined when no date is set
 */
const absenceBoundary = (context, { date, time, half, label, defaultHalf, end = false }) => {

    const day = toDate(context, date, label + ' Date');
    const clock = toTime(context, time, label + ' Time');
    if (!day) {
        if (clock || half) {
            throw new context.CancelError(label + ' Date is required when you set the ' + label.toLowerCase() + ' time or half.');
        }
        return undefined;
    }
    if (clock) {
        return { date_time: localDateTime(day, clock) };
    }
    return { date_time: localDateTime(end ? nextDay(day) : day), type: half || defaultHalf };
};

/**
 * start / end of an attendance period from a day and times of day. An end time before (or equal to)
 * the start time ends on the next day, e.g. a night shift 22:00-06:00.
 * @returns {{start: object|undefined, end: object|undefined}}
 */
const attendanceTimes = (context, { date, startTime, endTime }) => {

    const day = toDate(context, date, 'Date');
    const start = toTime(context, startTime, 'Start Time');
    const end = toTime(context, endTime, 'End Time');
    if (!day) {
        if (start || end) {
            throw new context.CancelError('Date is required when you set a start or end time.');
        }
        return {};
    }
    const result = {};
    if (start) {
        result.start = { date_time: localDateTime(day, start) };
    }
    if (end) {
        const endDay = start && end <= start ? nextDay(day) : day;
        result.end = { date_time: localDateTime(endDay, end) };
    }
    return result;
};

/**
 * A date-time input as an RFC 3339 UTC timestamp without fractional seconds.
 */
const toTimestamp = (context, value, label) => {

    if (isEmpty(value)) {
        return undefined;
    }
    const date = new Date(String(value).trim());
    if (isNaN(date.getTime())) {
        throw new context.CancelError(label + ' is not a valid date and time: ' + value);
    }
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
};

/**
 * Parse a textarea JSON input. Empty input means "no value"; an object is passed through (the
 * designer may already have parsed a variable).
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

/**
 * Custom attributes of a person: either Personio's own array [{ "id": "dynamic_123", "value": "x" }]
 * or an object { "dynamic_123": "x" }. Personio takes the value as a string or a list of strings.
 * @returns {Array<{id: string, value: string|string[]}>|undefined}
 */
const toCustomAttributes = (context, value) => {

    const parsed = parseJsonInput(context, value, 'Custom Attributes');
    if (parsed === undefined) {
        return undefined;
    }
    const entries = Array.isArray(parsed)
        ? parsed.map(item => [item && item.id, item && item.value])
        : (parsed && typeof parsed === 'object' ? Object.entries(parsed) : null);
    if (!entries) {
        throw new context.CancelError('Custom Attributes must be a JSON object or an array of { "id", "value" }.');
    }
    return entries.map(([id, attributeValue]) => {
        if (isEmpty(id)) {
            throw new context.CancelError('Every custom attribute needs an "id", e.g. "dynamic_123".');
        }
        const normalized = Array.isArray(attributeValue)
            ? attributeValue.map(item => String(item))
            : (attributeValue === null || attributeValue === undefined ? '' : String(attributeValue));
        return { id: String(id), value: normalized };
    });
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
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

// Dynamic sources ----------------------------------------------------------------------------

/**
 * One GET of an inspector source, cached per credential, path and query
 * (context.config.listCacheTTL, default 120 s). The designer fires source calls in bursts; the lock
 * lets one of them fetch.
 */
const getCached = async (context, path, params) => {

    const { clientId, clientSecret } = credentials(context);
    const key = crypto.createHash('sha256')
        .update(JSON.stringify(['personio', tokenCacheKey(clientId, clientSecret), path, params || {}]))
        .digest('hex');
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
        lock && lock.unlock();
    }
};

/**
 * The receive() of a private dropdown source: one page, cached when called from the inspector,
 * errors become an empty list there.
 * @param {object} context
 * @param {string} path
 * @param {object} params
 * @param {function} mapItems (responseData) => items
 */
const sendSourceItems = async (context, path, params, mapItems) => {

    const { isSource } = context.properties || {};
    try {
        const data = isSource
            ? await getCached(context, path, params)
            : (await request(context, { path, params })).data;
        const items = mapItems(data);
        return context.sendJson({ result: items, count: items.length }, 'out');
    } catch (err) {
        if (isSource) {
            await context.log({ step: 'Personio picker source failed', path, error: err.message });
            return context.sendJson({ result: [], count: 0 }, 'out');
        }
        throw err;
    }
};

// Files --------------------------------------------------------------------------------------

/**
 * A multipart/form-data body without a dependency: text fields and one file.
 * @returns {{ body: Buffer, contentType: string }}
 */
const buildMultipart = (fields, file) => {

    const boundary = '----appmixer' + crypto.randomBytes(12).toString('hex');
    const parts = [];
    for (const [name, value] of Object.entries(fields)) {
        if (isEmpty(value)) {
            continue;
        }
        parts.push(Buffer.from(
            '--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + '\r\n', 'utf8'
        ));
    }
    const safeName = String(file.filename).replace(/["\r\n]/g, '_');
    parts.push(Buffer.from(
        '--' + boundary + '\r\nContent-Disposition: form-data; name="' + file.name + '"; filename="' + safeName + '"\r\n'
        + 'Content-Type: ' + (file.contentType || 'application/octet-stream') + '\r\n\r\n', 'utf8'
    ));
    parts.push(file.content);
    parts.push(Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8'));
    return { body: Buffer.concat(parts), contentType: 'multipart/form-data; boundary=' + boundary };
};

/**
 * The file name of a Content-Disposition header (filename*=UTF-8''... or filename="...").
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
 * Resolve a user supplied endpoint (relative path or absolute URL) against the Personio API origin
 * and refuse anything that would send the access token somewhere else. Resolving through the
 * WHATWG URL parser and comparing the origin also rejects protocol-relative input (//evil.com/x).
 * @param {object} context
 * @param {string} url relative path (e.g. /v2/persons) or absolute URL on https://api.personio.de
 * @returns {string} absolute URL on the API host
 */
const resolveApiUrl = (context, url) => {

    const value = String(url).trim();
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')
        ? value
        : (value.startsWith('/') ? '' : '/') + value;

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

// Webhooks -----------------------------------------------------------------------------------

/**
 * Register a webhook for the trigger: POST /v2/webhooks with status ENABLED (the default is
 * DISABLED). Every delivery carries a random secret of this registration in a custom header, and
 * Personio signs it with the signing secret it returns once, at creation.
 * @param {object} context
 * @param {string[]} events enabled_events
 * @returns {Promise<{webhookId: string, secret: string, signingSecret: string|undefined}>}
 */
const registerWebhook = async (context, events) => {

    const secret = crypto.randomBytes(32).toString('hex');
    const { data } = await request(context, {
        method: 'POST',
        path: '/v2/webhooks',
        data: {
            url: context.getWebhookUrl(),
            description: ('Appmixer ' + events.join(', ') + ' ' + String(context.componentId).slice(0, 8)).slice(0, 200),
            status: 'ENABLED',
            auth_type: 'CUSTOM',
            custom_headers: { [WEBHOOK_SECRET_HEADER]: secret },
            enabled_events: events
        }
    });
    if (!data || !data.id) {
        throw new Error('Personio did not return the ID of the new webhook.');
    }
    const active = data.signing && data.signing.active_secret;
    return {
        webhookId: String(data.id),
        secret,
        signingSecret: active && typeof active.value === 'string' && active.value ? active.value : undefined
    };
};

const unregisterWebhook = async (context, webhookId) => {

    if (!webhookId) {
        return;
    }
    try {
        await request(context, { method: 'DELETE', path: '/v2/webhooks/' + encodeURIComponent(webhookId) });
    } catch (err) {
        // Already deleted in Personio: nothing left to clean up.
        if (err.status !== 404) {
            throw err;
        }
    }
};

const headerValue = (headers, name) => {

    const key = Object.keys(headers || {}).find(item => item.toLowerCase() === name.toLowerCase());
    const value = key ? headers[key] : undefined;
    return Array.isArray(value) ? value[0] : value;
};

const safeEqual = (a, b) => {

    const left = Buffer.from(String(a), 'utf8');
    const right = Buffer.from(String(b), 'utf8');
    return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/**
 * Personio's signature: lowercase hex HMAC-SHA256(secret, "{timestamp}.{raw body}"), one entry per
 * active secret in a comma-separated header.
 * https://developer.personio.de/reference/webhooks.md (Signature verification)
 * @returns {boolean}
 */
const verifySignature = (signingSecret, timestamp, signatureHeader, body, now = Date.now()) => {

    if (!signingSecret || !timestamp || !signatureHeader || typeof body !== 'string') {
        return false;
    }
    const sentAt = Date.parse(timestamp);
    if (isNaN(sentAt) || Math.abs(now - sentAt) > SIGNATURE_TOLERANCE_MS) {
        return false;
    }
    const expected = crypto.createHmac('sha256', signingSecret).update(timestamp + '.' + body).digest('hex');
    return String(signatureHeader).split(',').map(item => item.trim().toLowerCase())
        .some(signature => safeEqual(signature, expected));
};

/**
 * Is a webhook call authentic? The registration secret in the custom header is required (fail
 * closed). When Personio returned a signing secret and the engine passes the raw body, the HMAC
 * signature is verified too: a raw body whose signature does not match is rejected.
 * @param {object} state the trigger's state ({ secret, signingSecret })
 * @param {object} content context.messages.webhook.content
 * @returns {boolean}
 */
const isAuthenticWebhook = (state, content) => {

    const headers = (content && content.headers) || {};
    const expected = state && state.secret;
    const received = headerValue(headers, WEBHOOK_SECRET_HEADER);
    if (typeof expected !== 'string' || !expected || typeof received !== 'string' || !safeEqual(received, expected)) {
        return false;
    }
    const rawBody = content.rawBody;
    if (state.signingSecret && rawBody) {
        const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
        return verifySignature(
            state.signingSecret,
            headerValue(headers, TIMESTAMP_HEADER),
            headerValue(headers, SIGNATURE_HEADER),
            body
        );
    }
    return true;
};

/**
 * The event of a webhook call: { event_name, occurred_at, company_id, payload }.
 */
const parseWebhookBody = (content) => {

    let body = content && content.data;
    if (Buffer.isBuffer(body)) {
        body = body.toString('utf8');
    }
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch (err) {
            return null;
        }
    }
    return body && typeof body === 'object' ? body : null;
};

/**
 * The event fields every trigger emits next to the record.
 */
const eventFields = (body) => compact({
    eventName: body.event_name,
    occurredAt: body.occurred_at,
    companyId: isEmpty(body.company_id) ? undefined : String(body.company_id)
});

const idOf = (obj) => (obj && !isEmpty(obj.id) ? String(obj.id) : undefined);

/**
 * The IDs a webhook payload carries, per event family.
 */
const payloadIds = (body) => {

    const payload = (body && body.payload) || {};
    const employment = payload.employment || {};
    const document = payload.document || {};
    return compact({
        personId: idOf(payload.person) || (isEmpty(employment.person_id) ? undefined : String(employment.person_id)),
        absencePeriodId: idOf(payload.absence_period),
        attendancePeriodId: idOf(payload.attendance_period),
        documentId: idOf(document),
        ownerId: idOf(document.owner)
    });
};

/**
 * Shared receive() of the webhook triggers: verify the call, ignore other events and repeated
 * deliveries, build the output with toOutput(context, event) and emit it.
 * @param {object} context
 * @param {string[]} events the event names of the trigger
 * @param {function} toOutput async (context, { body, ids, fields }) => output
 */
const receiveWebhook = async (context, events, toOutput) => {

    const content = context.messages.webhook.content;
    const state = await context.loadState() || {};

    // Fail closed: verify before any API request or emit.
    if (!isAuthenticWebhook(state, content)) {
        await context.log({ step: 'Rejected a webhook call without a valid registration secret or signature.' });
        return context.response({ error: 'Forbidden' }, 403);
    }

    const body = parseWebhookBody(content);
    if (!body || !events.includes(body.event_name)) {
        // ping and test events, or an event of another trigger.
        return context.response({});
    }

    const ids = payloadIds(body);
    const fields = eventFields(body);
    // Personio retries a delivery that was not acknowledged; the same event must not fire twice.
    const dedupeId = [body.event_name, body.occurred_at, ...Object.values(ids)].join(':');
    const cacheKey = 'personio-' + context.componentId + '-' + crypto.createHash('sha256').update(dedupeId).digest('hex');
    let lock;
    try {
        lock = await context.lock(cacheKey, { ttl: 10 * 1000, retryDelay: 500, maxRetryCount: 3 });
        if (await context.staticCache.get(cacheKey)) {
            return context.response({});
        }
        const output = await toOutput(context, { body, ids, fields });
        await context.sendJson(output, 'out');
        await context.staticCache.set(cacheKey, true, 24 * 60 * 60 * 1000);
    } finally {
        lock && await lock.unlock();
    }
    return context.response({});
};

/**
 * start() / stop() of the webhook triggers.
 */
const startWebhookTrigger = async (context, events) => {

    const registration = await registerWebhook(context, events);
    return context.saveState(registration);
};

const stopWebhookTrigger = async (context) => {

    const { webhookId } = await context.loadState() || {};
    await unregisterWebhook(context, webhookId);
    return context.saveState({});
};

// Records ------------------------------------------------------------------------------------

const getPerson = async (context, personId) => {

    const { data } = await request(context, { path: '/v2/persons/' + encodeURIComponent(personId) });
    return withoutMeta(data);
};

const getAbsencePeriod = async (context, id) => {

    const { data } = await request(context, { path: '/v2/absence-periods/' + encodeURIComponent(id) });
    return withoutMeta(data);
};

const getAttendancePeriod = async (context, id) => {

    const { data } = await request(context, { path: '/v2/attendance-periods/' + encodeURIComponent(id) });
    return withoutMeta(data);
};

/**
 * The metadata of one document. v2 has no GET by document ID, so the owner's documents are listed
 * (one page of 200, newest documents are not guaranteed first) and the ID is looked up.
 * @returns {Promise<object|null>}
 */
const findDocument = async (context, ownerId, documentId) => {

    const { items } = await getPage(context, '/v2/document-management/documents', { owner_id: ownerId, limit: 200 });
    const found = items.find(item => String(item.id) === String(documentId));
    return found ? withoutMeta(found) : null;
};

module.exports = {
    API_ORIGIN,
    PERSONIO_HEADERS,
    WEBHOOK_SECRET_HEADER,
    credentials,
    getAccessToken,
    authHeaders,
    errorDetail,
    request,
    getPage,
    pageOf,
    withoutMeta,
    compact,
    isEmpty,
    requireId,
    idList,
    toDate,
    toTime,
    localDateTime,
    nextDay,
    toTimestamp,
    absenceBoundary,
    attendanceTimes,
    parseJsonInput,
    toCustomAttributes,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv,
    getCached,
    sendSourceItems,
    buildMultipart,
    fileNameFromDisposition,
    resolveApiUrl,
    kvToObject,
    registerWebhook,
    unregisterWebhook,
    verifySignature,
    isAuthenticWebhook,
    parseWebhookBody,
    eventFields,
    payloadIds,
    receiveWebhook,
    startWebhookTrigger,
    stopWebhookTrigger,
    getPerson,
    getAbsencePeriod,
    getAttendancePeriod,
    findDocument,
    // for unit tests
    clearTokenCache: () => tokenCache.clear()
};
