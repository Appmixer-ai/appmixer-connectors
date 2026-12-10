'use strict';

const crypto = require('crypto');
const pathModule = require('path');

const API_BASE_URL = 'https://api.postmarkapp.com';
const DEFAULT_PREFIX = 'postmark-objects-export';

// Postmark posts every webhook to the URL it was registered with, the verification calls included.
// A random token in that URL is how receive() tells Postmark's calls from anybody else's.
const WEBHOOK_TOKEN_PARAM = 'token';
// Postmark retries a failed delivery for about 51 minutes; a repeat inside that window is dropped.
const WEBHOOK_DEDUPE_TTL_MS = 2 * 60 * 60 * 1000;

// One switch per webhook event type. A trigger enables exactly one of them.
const WEBHOOK_TRIGGERS = ['Open', 'Click', 'Delivery', 'Bounce', 'SpamComplaint', 'SubscriptionChange'];

/**
 * The one place that turns the connected account into request headers.
 * The Server Token is sent on every call; the optional Account Token only where it is asked for
 * (Make API Call), because it opens the account-level endpoints (servers, domains, signatures).
 * @param {object} context
 * @param {{ withAccountToken?: boolean }} [options]
 * @returns {object}
 */
function authHeaders(context, { withAccountToken = false } = {}) {

    const headers = {
        'Accept': 'application/json',
        'X-Postmark-Server-Token': context.auth.serverToken
    };
    if (withAccountToken && context.auth.accountToken) {
        headers['X-Postmark-Account-Token'] = context.auth.accountToken;
    }
    return headers;
}

/**
 * Turn a Postmark client error into a CancelError that carries Postmark's own message
 * ({ ErrorCode, Message } in the body). 429 and 5xx stay as they are, so the engine retries them.
 * @param {object} context
 * @param {Error} error
 * @returns {Error}
 */
function normalizeError(context, error) {

    const response = error && error.response;
    if (!response || !response.status || response.status === 429 || response.status >= 500) {
        return error;
    }
    const body = (response.data && typeof response.data === 'object') ? response.data : {};
    const code = body.ErrorCode !== undefined ? ` (ErrorCode ${body.ErrorCode})` : '';
    const message = body.Message || error.message;
    const cancel = new context.CancelError(`Postmark API error ${response.status}${code}: ${message}`);
    cancel.status = response.status;
    cancel.postmarkErrorCode = body.ErrorCode;
    return cancel;
}

/**
 * Call a Postmark endpoint with the Server Token.
 * @param {object} context
 * @param {{ method?: string, path: string, params?: object, data?: * }} options
 * @returns {Promise<*>} the response body
 */
async function request(context, { method = 'GET', path, params, data }) {

    const options = {
        method,
        url: API_BASE_URL + path,
        headers: authHeaders(context)
    };
    if (params && Object.keys(params).length) {
        options.params = params;
    }
    if (data !== undefined) {
        options.data = data;
    }
    try {
        const response = await context.httpRequest(options);
        return response.data;
    } catch (error) {
        throw normalizeError(context, error);
    }
}

function getCacheKey(obj) {

    return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

/**
 * The cached call behind the inspector dropdowns: the designer fires them in bursts.
 * The key holds the token, so entries are never shared between accounts.
 * @param {object} context
 * @param {string} path
 * @param {object} params
 * @returns {Promise<*>}
 */
async function callEndpointCached(context, path, params = {}) {

    let lock;
    try {
        const key = 'postmark-source-' + getCacheKey({ path, params, token: context.auth.serverToken });
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const body = await request(context, { path, params });
        await context.staticCache.set(key, body, context.config.listCacheTTL || (2 * 60 * 1000));
        return body;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
}

/**
 * Keep only the values that are set.
 * @param {object} values
 * @returns {object}
 */
function compact(values) {

    const result = {};
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        result[key] = value;
    }
    return result;
}

/**
 * Postmark's message and bounce searches read dates in US Eastern Time without an offset
 * ("2021-01-01T12:00:00"). Convert the instant the user picked into that wall-clock time.
 * @param {object} context
 * @param {string} value ISO 8601 date-time
 * @param {string} label input name for the error message
 * @returns {string|undefined}
 */
function toPostmarkDate(context, value, label) {

    if (!value) {
        return undefined;
    }
    const date = new Date(value);
    if (isNaN(date.getTime())) {
        throw new context.CancelError(`${label} is not a valid date.`);
    }
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(date).reduce((acc, part) => {
        acc[part.type] = part.value;
        return acc;
    }, {});
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

/**
 * A template is addressed by its numeric ID or by its alias.
 * @param {string|number} value
 * @returns {{ TemplateId: number }|{ TemplateAlias: string }}
 */
function templateReference(value) {

    const text = String(value).trim();
    return /^\d+$/.test(text) ? { TemplateId: Number(text) } : { TemplateAlias: text };
}

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as
 * the JSON string of an object; a plain object and an array of {key, value} rows are accepted too.
 * @param {string|object|Array<{key: string, value: *}>} value
 * @param {string} [label]
 * @returns {object}
 */
function kvToObject(value, label = 'Request Headers and Query Parameters') {

    let input = value;
    if (typeof input === 'string') {
        if (!input.trim()) {
            return {};
        }
        try {
            input = JSON.parse(input);
        } catch (error) {
            throw new Error(`${label} must be a JSON object of key-value pairs.`);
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
}

/**
 * Parse a textarea JSON input. Empty input means "no value"; an object is passed through.
 * @param {object} context
 * @param {string|object} value
 * @param {string} label
 * @returns {*}
 */
function parseJsonInput(context, value, label) {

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
}

/**
 * The fields an email shares between Send Email and Send Email With Template, in Postmark's casing.
 * Open tracking is sent only when switched on, and link tracking only when picked, so the
 * server's own tracking settings apply otherwise.
 * @param {object} content the input message
 * @returns {object}
 */
function emailFields(content) {

    const metadata = kvToObject(content.metadata, 'Metadata');
    const headers = Object.entries(kvToObject(content.headers, 'Custom Headers'))
        .map(([name, value]) => ({ Name: name, Value: value === null || value === undefined ? '' : String(value) }));
    return compact({
        From: content.from,
        To: content.to,
        Cc: content.cc,
        Bcc: content.bcc,
        ReplyTo: content.replyTo,
        Tag: content.tag,
        MessageStream: content.messageStream,
        TrackOpens: content.trackOpens === true || content.trackOpens === 'true' ? true : undefined,
        TrackLinks: content.trackLinks,
        Metadata: Object.keys(metadata).length ? metadata : undefined,
        Headers: headers.length ? headers : undefined
    });
}

function isAuthenticToken(received, expected) {

    if (typeof received !== 'string' || typeof expected !== 'string' || !expected) {
        return false;
    }
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Register a Postmark webhook with one event type enabled.
 * Postmark verifies the URL while the webhook is being created: it posts a test event and needs
 * a 200. The token is therefore saved (with "verifying") before the call, so receive() can answer
 * those test calls without emitting them, and the webhook ID after it.
 * @param {object} context
 * @param {string} triggerName one of WEBHOOK_TRIGGERS
 * @param {object} [options] extra switches of that event type (IncludeContent, PostFirstOpenOnly)
 */
async function registerWebhook(context, triggerName, options = {}) {

    const token = crypto.randomBytes(24).toString('hex');
    const webhookUrl = context.getWebhookUrl();
    const separator = webhookUrl.indexOf('?') === -1 ? '?' : '&';
    const triggers = {};
    for (const name of WEBHOOK_TRIGGERS) {
        triggers[name] = { Enabled: false };
    }
    triggers[triggerName] = { ...options, Enabled: true };

    await context.saveState({ token, verifying: true });
    const webhook = await request(context, {
        method: 'POST',
        path: '/webhooks',
        data: compact({
            Url: `${webhookUrl}${separator}${WEBHOOK_TOKEN_PARAM}=${token}`,
            MessageStream: context.properties.messageStream,
            Triggers: triggers
        })
    });
    return context.saveState({ webhookId: webhook.ID, token });
}

async function unregisterWebhook(context) {

    const state = (await context.loadState()) || {};
    if (!state.webhookId) {
        return;
    }
    try {
        await request(context, { method: 'DELETE', path: `/webhooks/${state.webhookId}` });
    } catch (error) {
        // Already gone (deleted in Postmark): nothing left to clean up.
        if (error.status !== 404 && error.status !== 422) {
            throw error;
        }
    }
}

function headerValue(headers, name) {

    const key = Object.keys(headers || {}).find(item => item.toLowerCase() === name);
    return key ? headers[key] : undefined;
}

/**
 * Handle one Postmark webhook call: check the token, answer verification calls, drop other
 * record types and repeated deliveries, emit the event as Postmark sent it.
 * @param {object} context
 * @param {string} recordType RecordType of the events this trigger emits, e.g. 'Delivery'
 */
async function receiveWebhookEvent(context, recordType) {

    const content = context.messages.webhook.content || {};
    const state = (await context.loadState()) || {};
    const received = (content.query || {})[WEBHOOK_TOKEN_PARAM];
    if (!isAuthenticToken(received, state.token)) {
        await context.log({ step: 'webhook-rejected', reason: 'Missing or invalid token in the webhook URL.' });
        return context.response({ error: 'Forbidden' }, 403);
    }

    // Postmark's test calls while the webhook is being created: answer 200, emit nothing.
    if (state.verifying) {
        return context.response();
    }

    const event = content.data || {};
    if (event.RecordType !== recordType) {
        return context.response();
    }

    const traceId = headerValue(content.headers, 'x-pm-webhook-trace-id');
    const eventKey = traceId || [
        event.RecordType,
        event.MessageID || event.ID,
        event.Recipient || event.Email,
        event.DeliveredAt || event.BouncedAt || event.ReceivedAt || event.ChangedAt,
        event.OriginalLink
    ].join('|');

    let lock;
    try {
        const cacheKey = `postmark-event-${context.componentId}-${getCacheKey(eventKey)}`;
        lock = await context.lock(cacheKey, { ttl: 10000, retryDelay: 500, maxRetryCount: 6 });
        if (await context.staticCache.get(cacheKey)) {
            return;
        }
        await context.staticCache.set(cacheKey, true, WEBHOOK_DEDUPE_TTL_MS);
        await context.sendJson(event, 'out');
    } finally {
        if (lock) {
            await lock.unlock();
        }
        await context.response();
    }
}

/**
 * The newest bounce of the stream (optionally of one type), for a trigger's test().
 * @param {object} context
 * @param {object} [filters] extra /bounces filters, e.g. { type: 'SpamComplaint' }
 * @returns {Promise<object|undefined>}
 */
async function fetchLatestBounces(context, filters = {}) {

    const body = await request(context, {
        path: '/bounces',
        params: compact({ count: 50, offset: 0, messagestream: context.properties.messageStream, ...filters })
    });
    return body.Bounces || [];
}

module.exports = {

    API_BASE_URL,
    WEBHOOK_TOKEN_PARAM,

    authHeaders,
    normalizeError,
    request,
    callEndpointCached,
    compact,
    toPostmarkDate,
    templateReference,
    kvToObject,
    parseJsonInput,
    emailFields,
    registerWebhook,
    unregisterWebhook,
    receiveWebhookEvent,
    fetchLatestBounces,

    /**
     * Resolve a user supplied endpoint (relative path or absolute URL) against
     * the Postmark API base and refuse anything that would send the tokens somewhere else.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string} url relative path (e.g. '/server') or absolute URL on the API host
     * @returns {string} absolute URL on the API host
     */
    resolveApiUrl(context, url) {

        const candidate = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
            ? url
            : `${url.startsWith('/') ? '' : '/'}${url}`;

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

// One CSV cell per RFC 4180: null/undefined -> empty, objects -> JSON, and a value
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
