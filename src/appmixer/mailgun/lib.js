'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Mailgun API: https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun
// The version is part of every path (v3 messages, events, lists, suppressions and domain
// templates; v4 domains and domain webhooks; v1 account webhooks; v5 account settings).
// The account's region picks the host. AU accounts exist only on contract and are not offered.
const REGIONS = {
    us: 'https://api.mailgun.net',
    eu: 'https://api.eu.mailgun.net'
};

const DEFAULT_PREFIX = 'mailgun-objects-export';

// Mailgun answers 420 when the /messages recipient limit is hit and 429 on rate limits: both clear
// by themselves, so they stay retryable like 5xx.
const RETRYABLE_STATUSES = [408, 420, 429];

// Webhook calls older than this are refused, and tokens seen within it are not honoured twice.
// Mailgun retries a failed delivery for up to 8 hours.
const WEBHOOK_TOLERANCE_MS = 9 * 60 * 60 * 1000;

const isEmpty = (value) => value === undefined || value === null || value === '';

const cancelError = (context, message) => {

    return context && context.CancelError ? new context.CancelError(message) : new Error(message);
};

/**
 * The account fields. Components read them from context.auth, the auth.js callbacks from the
 * context itself.
 * @param {object} context
 * @returns {{apiKey: string, region: string}}
 */
const credentials = (context) => {

    const source = context.auth && context.auth.apiKey ? context.auth : context;
    return {
        apiKey: typeof source.apiKey === 'string' ? source.apiKey.trim() : source.apiKey,
        region: source.region
    };
};

/**
 * The API origin of a region. The region becomes the host of a request that carries the API key,
 * so it must be one of the known values exactly, checked as stored (no normalizing). An account
 * without a region (connected before the field existed or left empty) uses the US host.
 * @param {string} region 'us' or 'eu'
 * @returns {string}
 */
const apiOrigin = (region) => {

    if (isEmpty(region)) {
        return REGIONS.us;
    }
    if (typeof region !== 'string' || !Object.prototype.hasOwnProperty.call(REGIONS, region)) {
        throw new Error('Invalid Mailgun region. Choose US or EU.');
    }
    return REGIONS[region];
};

/**
 * The one place that turns the connected account into request headers: HTTP Basic auth with the
 * user "api" and the private API key as the password.
 * https://documentation.mailgun.com/docs/mailgun/api-reference/mg-auth
 */
const authHeaders = (context) => {

    const { apiKey } = credentials(context);
    return { 'Authorization': 'Basic ' + Buffer.from('api:' + (apiKey || '')).toString('base64') };
};

/**
 * Readable message of a Mailgun error response: { message }, { Reason }, { Description } or
 * { Field, Value }; 401 answers with the plain text "Forbidden".
 */
const errorDetail = (err) => {

    let body = err && err.response && err.response.data;
    if (Buffer.isBuffer(body)) {
        body = body.toString('utf8');
    }
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch (e) {
            return body.trim() ? body.trim().slice(0, 500) : null;
        }
    }
    if (!body || typeof body !== 'object') {
        return null;
    }
    if (body.message) {
        return String(body.message);
    }
    if (body.Reason || body.Description) {
        return String(body.Reason || body.Description);
    }
    if (body.Field) {
        return body.Field + ': ' + (body.Value || 'invalid');
    }
    return JSON.stringify(body).slice(0, 500);
};

/**
 * Append one form field; arrays repeat the field, objects are sent as JSON, booleans as
 * "true"/"false". Empty values are left out.
 */
const formEntries = (fields) => {

    const entries = [];
    for (const [name, value] of Object.entries(fields || {})) {
        const values = Array.isArray(value) ? value : [value];
        for (const item of values) {
            if (isEmpty(item)) {
                continue;
            }
            entries.push([name, typeof item === 'object' ? JSON.stringify(item) : String(item)]);
        }
    }
    return entries;
};

/**
 * A multipart/form-data body without a dependency. Mailgun takes form data on almost every write
 * endpoint ("Request bodies are multipart/form-data").
 * @returns {{ body: Buffer, contentType: string }}
 */
const buildMultipart = (fields) => {

    const boundary = '----appmixer' + crypto.randomBytes(12).toString('hex');
    const parts = formEntries(fields).map(([name, value]) => Buffer.from(
        '--' + boundary + '\r\nContent-Disposition: form-data; name="' + name.replace(/["\r\n]/g, '_') + '"\r\n\r\n'
        + value + '\r\n', 'utf8'
    ));
    parts.push(Buffer.from('--' + boundary + '--\r\n', 'utf8'));
    return { body: Buffer.concat(parts), contentType: 'multipart/form-data; boundary=' + boundary };
};

/**
 * An application/x-www-form-urlencoded body (repeated fields for arrays).
 */
const buildUrlEncoded = (fields) => {

    const params = new URLSearchParams();
    for (const [name, value] of formEntries(fields)) {
        params.append(name, value);
    }
    return params.toString();
};

/**
 * Query parameters with repeated keys for arrays, as a string (axios would add [] to the names).
 */
const buildQuery = (params) => {

    const query = buildUrlEncoded(params);
    return query ? '?' + query : '';
};

/**
 * Call the Mailgun API with the account's key.
 * Client errors (400, 401, 403, 404, 409 ...) become a CancelError with Mailgun's own message, since
 * retrying cannot fix them; 408, 420, 429 and 5xx stay retryable.
 * @param {object} context
 * @param {object} options { method, path, params, multipart, form, data, headers }
 *   multipart: fields sent as multipart/form-data; form: fields sent urlencoded; data: a JSON body.
 * @returns {Promise<object>} the response ({ data, status, headers })
 */
const request = async (context, {
    method = 'GET', path, params, multipart, form, data, headers = {}
} = {}) => {

    const { region } = credentials(context);
    const options = {
        method,
        url: apiOrigin(region) + path + buildQuery(params),
        headers: { 'Accept': 'application/json', ...headers, ...authHeaders(context) }
    };
    if (multipart) {
        const { body, contentType } = buildMultipart(multipart);
        options.data = body;
        options.headers['Content-Type'] = contentType;
    } else if (form) {
        options.data = buildUrlEncoded(form);
        options.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (data !== undefined) {
        options.data = data;
    }
    try {
        return await context.httpRequest(options);
    } catch (err) {
        const status = err && err.response && err.response.status;
        const hint = status === 401
            ? ' Check the API key: use the private API key of the account, a domain sending key can only send messages.'
            : '';
        const message = 'Mailgun API error' + (status ? ' (' + status + ')' : '') + ': '
            + (errorDetail(err) || err.message) + hint;
        const retryable = !status || status >= 500 || RETRYABLE_STATUSES.includes(status);
        const error = retryable ? new Error(message) : cancelError(context, message);
        error.status = status;
        throw error;
    }
};

/**
 * A required value for a URL path segment (a domain name, a list or member address), encoded.
 */
const requireSegment = (context, value, label) => {

    if (isEmpty(value) || (typeof value === 'string' && !value.trim())) {
        throw new context.CancelError(label + ' is required!');
    }
    if (typeof value === 'object') {
        throw new context.CancelError(label + ' must be a single value.');
    }
    return encodeURIComponent(String(value).trim());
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
 * A JSON object input (variables of a member, a message or a template).
 */
const parseJsonObject = (context, value, label) => {

    const parsed = parseJsonInput(context, value, label);
    if (parsed === undefined) {
        return undefined;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new context.CancelError(label + ' must be a JSON object, e.g. {"plan": "pro"}.');
    }
    return parsed;
};

/**
 * A date-time input as RFC 2822 (what o:deliverytime takes), e.g. "Fri, 14 Oct 2026 12:00:00 GMT".
 */
const toRfc2822 = (context, value, label) => {

    if (isEmpty(value)) {
        return undefined;
    }
    const date = new Date(String(value).trim());
    if (isNaN(date.getTime())) {
        throw new context.CancelError(label + ' is not a valid date and time: ' + value);
    }
    return date.toUTCString();
};

/**
 * A date-time input as epoch seconds (what the Events API takes).
 */
const toEpochSeconds = (context, value, label) => {

    if (isEmpty(value)) {
        return undefined;
    }
    const text = String(value).trim();
    const date = /^\d+(\.\d+)?$/.test(text) ? new Date(Number(text) * 1000) : new Date(text);
    if (isNaN(date.getTime())) {
        throw new context.CancelError(label + ' is not a valid date and time: ' + value);
    }
    return Math.floor(date.getTime() / 1000);
};

/**
 * The form fields of a message (POST /v3/{domain}/messages) shared by Send Email and Send Template
 * Email.
 */
const messageFields = (context, input) => {

    const fields = {
        from: input.from,
        to: input.to,
        cc: input.cc,
        bcc: input.bcc,
        subject: input.subject,
        'h:Reply-To': input.replyTo,
        'o:tag': input.tag,
        'o:deliverytime': toRfc2822(context, input.deliveryTime, 'Delivery Time'),
        'o:tracking': input.tracking
    };
    if (input.testMode === true || input.testMode === 'true') {
        fields['o:testmode'] = 'yes';
    }
    const variables = parseJsonObject(context, input.customVariables, 'Custom Variables');
    for (const [name, value] of Object.entries(variables || {})) {
        fields['v:' + name] = typeof value === 'object' && value !== null ? JSON.stringify(value) : value;
    }
    return fields;
};

/**
 * Send a message and return Mailgun's answer { id, message }.
 */
const sendMessage = async (context, domain, fields) => {

    const domainSegment = requireSegment(context, domain, 'Domain');
    const { data } = await request(context, {
        method: 'POST',
        path: '/v3/' + domainSegment + '/messages',
        multipart: fields
    });
    return { id: data && data.id, message: data && data.message };
};

// Events ---------------------------------------------------------------------------------------

// The output of one event, shared by Find Events and the triggers (the Events API and the webhooks
// deliver the same "event-data" object). Nested titles carry the parent title.
const EVENT_SCHEMA = {
    type: 'object',
    required: ['id', 'event', 'timestamp'],
    properties: {
        id: { type: 'string', title: 'Event ID', example: 'CPgfbmQMTCKtHW6uIWtuVe' },
        event: { type: 'string', title: 'Event', example: 'delivered' },
        timestamp: { type: 'number', title: 'Timestamp', example: 1765497600.123456 },
        date: { type: 'string', format: 'date-time', title: 'Date', example: '2026-12-12T00:00:00.123Z' },
        logLevel: { type: 'string', title: 'Log Level', example: 'info' },
        recipient: { type: 'string', title: 'Recipient', example: 'alice@example.com' },
        recipientDomain: { type: 'string', title: 'Recipient Domain', example: 'example.com' },
        messageId: { type: 'string', title: 'Message ID', example: '20261212000000.1.ABCDEF0123456789@mg.example.com' },
        subject: { type: 'string', title: 'Subject', example: 'Your order has shipped' },
        from: { type: 'string', title: 'From', example: 'Acme <orders@mg.example.com>' },
        to: { type: 'string', title: 'To', example: 'alice@example.com' },
        tags: { type: 'array', title: 'Tags', items: { type: 'string' }, example: ['orders'] },
        userVariables: { type: 'object', title: 'User Variables', properties: {}, example: { orderId: '1001' } },
        severity: { type: 'string', title: 'Severity', example: 'permanent' },
        reason: { type: 'string', title: 'Reason', example: 'bounce' },
        deliveryStatus: {
            type: 'object',
            title: 'Delivery Status',
            properties: {
                code: { type: 'integer', title: 'Delivery Status.Code', example: 250 },
                message: { type: 'string', title: 'Delivery Status.Message', example: 'OK' },
                description: { type: 'string', title: 'Delivery Status.Description', example: '' },
                attemptNo: { type: 'integer', title: 'Delivery Status.Attempt No', example: 1 },
                mxHost: { type: 'string', title: 'Delivery Status.MX Host', example: 'mx.example.com' }
            }
        },
        url: { type: 'string', title: 'URL', example: 'https://example.com/track/1001' },
        ip: { type: 'string', title: 'IP', example: '203.0.113.10' },
        geolocation: {
            type: 'object',
            title: 'Geolocation',
            properties: {
                country: { type: 'string', title: 'Geolocation.Country', example: 'US' },
                region: { type: 'string', title: 'Geolocation.Region', example: 'CA' },
                city: { type: 'string', title: 'Geolocation.City', example: 'San Francisco' }
            }
        },
        clientInfo: {
            type: 'object',
            title: 'Client Info',
            properties: {
                clientName: { type: 'string', title: 'Client Info.Client Name', example: 'Chrome' },
                clientOs: { type: 'string', title: 'Client Info.Client OS', example: 'macOS' },
                clientType: { type: 'string', title: 'Client Info.Client Type', example: 'browser' },
                deviceType: { type: 'string', title: 'Client Info.Device Type', example: 'desktop' },
                userAgent: { type: 'string', title: 'Client Info.User Agent', example: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }
            }
        }
    }
};

const pick = (schemaProperties, keys) => {

    const result = {};
    for (const key of keys) {
        result[key] = schemaProperties[key];
    }
    return result;
};

// The fields every event has; each trigger adds the ones of its event type.
const EVENT_BASE_FIELDS = ['id', 'event', 'timestamp', 'date', 'logLevel', 'recipient', 'recipientDomain',
    'messageId', 'subject', 'from', 'to', 'tags', 'userVariables'];

/**
 * The output schema of a trigger: the common fields and the ones of its event type.
 * @param {string[]} extraFields fields of the event type
 * @param {string[]} extraRequired fields every event of the type carries (e.g. the severity of a failure)
 */
const eventSchema = (extraFields = [], extraRequired = []) => ({
    type: 'object',
    required: EVENT_SCHEMA.required.concat(extraRequired),
    properties: pick(EVENT_SCHEMA.properties, EVENT_BASE_FIELDS.concat(extraFields))
});

const nested = (obj, keys) => {

    const result = compact(keys.reduce((acc, [target, source]) => {
        acc[target] = obj ? obj[source] : undefined;
        return acc;
    }, {}));
    return Object.keys(result).length ? result : undefined;
};

/**
 * Map one Mailgun event (Events API item or webhook "event-data") to the connector's output.
 */
const mapEvent = (item) => {

    const event = item || {};
    const headers = (event.message && event.message.headers) || {};
    const status = event['delivery-status'];
    const timestamp = typeof event.timestamp === 'number' ? event.timestamp : Number(event.timestamp);
    return compact({
        id: event.id,
        event: event.event,
        timestamp: isNaN(timestamp) ? undefined : timestamp,
        date: isNaN(timestamp) ? undefined : new Date(Math.round(timestamp * 1000)).toISOString(),
        logLevel: event['log-level'],
        recipient: event.recipient,
        recipientDomain: event['recipient-domain'],
        messageId: headers['message-id'],
        subject: headers.subject,
        from: headers.from,
        to: headers.to,
        tags: Array.isArray(event.tags) ? event.tags : undefined,
        userVariables: event['user-variables'] && typeof event['user-variables'] === 'object' ? event['user-variables'] : undefined,
        severity: event.severity,
        reason: event.reason,
        deliveryStatus: nested(status, [
            ['code', 'code'], ['message', 'message'], ['description', 'description'],
            ['attemptNo', 'attempt-no'], ['mxHost', 'mx-host']
        ]),
        url: event.url,
        ip: event.ip,
        geolocation: nested(event.geolocation, [['country', 'country'], ['region', 'region'], ['city', 'city']]),
        clientInfo: nested(event['client-info'], [
            ['clientName', 'client-name'], ['clientOs', 'client-os'], ['clientType', 'client-type'],
            ['deviceType', 'device-type'], ['userAgent', 'user-agent']
        ])
    });
};

/**
 * One page of events of a domain (GET /v3/{domain}/events), mapped.
 * @param {object} context
 * @param {string} domain
 * @param {object} params query (event, recipient, begin, end, ascending, limit, ...)
 * @returns {Promise<object[]>}
 */
const getEvents = async (context, domain, params) => {

    const domainSegment = requireSegment(context, domain, 'Domain');
    const { data } = await request(context, { path: '/v3/' + domainSegment + '/events', params });
    const items = data && Array.isArray(data.items) ? data.items : [];
    return items.map(mapEvent);
};

// Outputs --------------------------------------------------------------------------------------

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
            label: 'Items Count',
            value: 'count',
            schema: { type: 'integer' }
        }, {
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

// Dynamic sources ------------------------------------------------------------------------------

/**
 * One GET of an inspector source, cached per API key, region, path and query
 * (context.config.listCacheTTL, default 120 s). The designer fires source calls in bursts; the lock
 * lets one of them fetch.
 */
const getCached = async (context, path, params) => {

    const { apiKey, region } = credentials(context);
    const key = crypto.createHash('sha256')
        .update(JSON.stringify(['mailgun', apiKey, region || 'us', path, params || {}]))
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
        const items = mapItems(data || {});
        return context.sendJson({ result: items, count: items.length }, 'out');
    } catch (err) {
        if (isSource) {
            await context.log({ step: 'Mailgun picker source failed', path, error: err.message });
            return context.sendJson({ result: [], count: 0 }, 'out');
        }
        throw err;
    }
};

// MakeApiCall ----------------------------------------------------------------------------------

/**
 * Resolve a user supplied endpoint (relative path or absolute URL) against the API origin of the
 * account's region and refuse anything that would send the API key somewhere else. Resolving
 * through the WHATWG URL parser and comparing the origin also rejects protocol-relative input
 * (//evil.com/x).
 * @param {object} context
 * @param {string} url relative path (e.g. /v4/domains) or absolute URL on the API host
 * @returns {string} absolute URL on the API host
 */
const resolveApiUrl = (context, url) => {

    const origin = apiOrigin(credentials(context).region);
    const value = String(url).trim();
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')
        ? value
        : (value.startsWith('/') ? '' : '/') + value;

    let parsed;
    try {
        parsed = new URL(candidate, origin);
    } catch (error) {
        throw new context.CancelError('API Endpoint Path is not a valid URL: ' + url);
    }
    if (parsed.username || parsed.password) {
        throw new context.CancelError('API Endpoint Path must not contain credentials.');
    }
    if (parsed.origin !== origin) {
        throw new context.CancelError('API Endpoint Path must target ' + origin + ', got ' + parsed.origin + '.');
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

// Webhooks -------------------------------------------------------------------------------------

/**
 * The account's HTTP webhook signing key (GET /v5/accounts/http_signing_key). Mailgun signs every
 * webhook call with it: https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/securing-webhooks
 */
const getSigningKey = async (context) => {

    const { data } = await request(context, { path: '/v5/accounts/http_signing_key' });
    const key = data && data.http_signing_key;
    if (typeof key !== 'string' || !key) {
        throw new Error('Mailgun returned no HTTP webhook signing key for the account.');
    }
    return key;
};

/**
 * Register the webhook of a trigger and return the state to keep.
 * With a domain: a domain webhook for the event types (POST /v4/domains/{domain}/webhooks), removed
 * again by URL. Without one: an account-level webhook for every domain (POST /v1/webhooks), removed
 * by its ID. Mailgun allows at most 3 URLs per event type (per domain, or per account), so every
 * stopped flow must remove its URL.
 * @param {object} context
 * @param {string} domain optional domain name
 * @param {string[]} eventTypes webhook event types (delivered, permanent_fail, ...)
 * @returns {Promise<object>} { domain, url, webhookId, signingKey, eventTypes }
 */
const registerWebhook = async (context, domain, eventTypes) => {

    const url = context.getWebhookUrl();
    // Fetched first: a trigger that cannot verify calls must not register at all.
    const signingKey = await getSigningKey(context);
    if (!isEmpty(domain)) {
        const domainSegment = requireSegment(context, domain, 'Domain');
        try {
            await request(context, {
                method: 'POST',
                path: '/v4/domains/' + domainSegment + '/webhooks',
                form: { url, event_types: eventTypes }
            });
        } catch (err) {
            // A restart after a stop that could not reach Mailgun: the URL is registered already.
            if (!(err.status === 400 && /already exists/i.test(err.message))) {
                throw err;
            }
        }
        return { domain: String(domain).trim(), url, signingKey, eventTypes };
    }
    const { data } = await request(context, {
        method: 'POST',
        path: '/v1/webhooks',
        multipart: {
            url,
            event_types: eventTypes,
            description: ('Appmixer ' + eventTypes.join(', ') + ' ' + String(context.componentId).slice(0, 8)).slice(0, 200)
        }
    });
    if (!data || !data.webhook_id) {
        throw new Error('Mailgun did not return the ID of the new webhook.');
    }
    return { url, webhookId: String(data.webhook_id), signingKey, eventTypes };
};

/**
 * Remove the webhook of a trigger (the state registerWebhook returned). A webhook that is gone
 * already is fine.
 */
const unregisterWebhook = async (context, state) => {

    const { domain, url, webhookId } = state || {};
    try {
        if (webhookId) {
            await request(context, { method: 'DELETE', path: '/v1/webhooks/' + encodeURIComponent(webhookId) });
        } else if (domain && url) {
            await request(context, {
                method: 'DELETE',
                path: '/v4/domains/' + encodeURIComponent(domain) + '/webhooks',
                params: { url }
            });
        }
    } catch (err) {
        if (err.status !== 404) {
            throw err;
        }
    }
};

const safeEqual = (a, b) => {

    const left = Buffer.from(String(a), 'utf8');
    const right = Buffer.from(String(b), 'utf8');
    return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/**
 * The JSON body of a webhook call ({ signature, "event-data" }), or null.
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
 * Mailgun's signature: hex HMAC-SHA256(signing key, timestamp + token). A subaccount event also
 * carries "parent-signature", made with the primary account's key; either may match.
 * @param {string} signingKey
 * @param {object} signature { timestamp, token, signature, "parent-signature" }
 * @param {number} now
 * @returns {boolean}
 */
const verifySignature = (signingKey, signature, now = Date.now()) => {

    if (typeof signingKey !== 'string' || !signingKey || !signature || typeof signature !== 'object') {
        return false;
    }
    const timestamp = String(signature.timestamp || '');
    const token = String(signature.token || '');
    if (!/^\d+$/.test(timestamp) || !token) {
        return false;
    }
    if (Math.abs(now - Number(timestamp) * 1000) > WEBHOOK_TOLERANCE_MS) {
        return false;
    }
    const expected = crypto.createHmac('sha256', signingKey).update(timestamp + token).digest('hex');
    return [signature.signature, signature['parent-signature']]
        .filter(value => typeof value === 'string' && value)
        .some(value => safeEqual(value.toLowerCase(), expected));
};

/**
 * The receive() of every trigger: verify the call (fail closed), refuse a replayed token, emit the
 * event when its type is one the trigger listens to, and answer Mailgun.
 * @param {object} context
 * @param {function} accepts (eventData) => boolean
 */
const receiveWebhook = async (context, accepts) => {

    const body = parseWebhookBody(context.messages.webhook.content);
    const state = context.state || {};
    if (!body || !verifySignature(state.signingKey, body.signature)) {
        await context.log({ step: 'Ignored a webhook call without a valid Mailgun signature.' });
        return context.response({ error: 'Forbidden' }, 403);
    }
    const tokenKey = 'mailgun-webhook-token-' + crypto.createHash('sha256')
        .update(String(context.componentId) + ':' + body.signature.token).digest('hex');
    if (await context.staticCache.get(tokenKey)) {
        await context.log({ step: 'Ignored a replayed Mailgun webhook call.' });
        return context.response();
    }
    await context.staticCache.set(tokenKey, true, WEBHOOK_TOLERANCE_MS);
    const eventData = body['event-data'];
    if (eventData && typeof eventData === 'object' && accepts(eventData)) {
        await context.sendJson(mapEvent(eventData), 'out');
    }
    return context.response();
};

/**
 * The newest event of the trigger's kind, for Flow Test Mode: one read of the Events API of the
 * selected domain (newest first), mapped like a webhook call. Read-only, no state.
 * @param {object} context
 * @param {object} filter Events API filter (event, severity)
 * @returns {Promise<object|null>} null when the domain has no such event
 */
const fetchTestEvent = async (context, filter) => {

    const { domain } = context.properties || {};
    if (isEmpty(domain)) {
        throw new context.CancelError('Select a Domain to load a recent event of it as test data.');
    }
    const events = await getEvents(context, domain, { ...filter, ascending: 'no', limit: 1 });
    return events[0] || null;
};

module.exports = {
    REGIONS,
    EVENT_SCHEMA,
    apiOrigin,
    credentials,
    authHeaders,
    errorDetail,
    request,
    buildMultipart,
    buildUrlEncoded,
    requireSegment,
    compact,
    isEmpty,
    parseJsonInput,
    parseJsonObject,
    toRfc2822,
    toEpochSeconds,
    messageFields,
    sendMessage,
    eventSchema,
    mapEvent,
    getEvents,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv,
    getCached,
    sendSourceItems,
    resolveApiUrl,
    kvToObject,
    getSigningKey,
    registerWebhook,
    unregisterWebhook,
    parseWebhookBody,
    verifySignature,
    receiveWebhook,
    fetchTestEvent
};
