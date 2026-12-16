'use strict';

const crypto = require('crypto');
const pathModule = require('path');

const API_BASE_URL = 'https://connect.getseam.com';
const DEFAULT_PREFIX = 'seam-objects-export';

// Lock and unlock return an action attempt. The request re-reads it for a few seconds (what the
// Seam SDK does); a lock that has not answered by then is checked again by a continuation.
const ACTION_ATTEMPT_POLLS = 5;
const ACTION_ATTEMPT_POLL_DELAY_MS = 1000;
const ACTION_ATTEMPT_DEADLINE_MS = 5 * 60 * 1000;

// Appmixer does not schedule a continuation sooner than one minute, so that is the interval.
const CONTINUATION_INTERVAL_MS = 60 * 1000;

// Seam delivers webhooks through Svix: at least once, retried for about 27.5 hours.
const WEBHOOK_DEDUPE_TTL_MS = 28 * 60 * 60 * 1000;
const WEBHOOK_TOKEN_PARAM = 'token';
const TEST_EVENTS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The one place that turns the connected account into request headers.
 * @param {object} context
 * @returns {object}
 */
function authHeaders(context) {

    return { 'Authorization': `Bearer ${context.auth.apiKey}` };
}

/**
 * Turn a Seam client error into a CancelError that carries Seam's own message.
 * 429 and 5xx stay as they are, so the engine retries them.
 * @param {object} context
 * @param {Error} error
 * @returns {Error}
 */
function normalizeError(context, error) {

    const response = error && error.response;
    if (!response || !response.status || response.status === 429 || response.status >= 500) {
        return error;
    }
    const seamError = (response.data && response.data.error) || {};
    const type = seamError.type ? ` (${seamError.type})` : '';
    const message = seamError.message || error.message;
    const cancel = new context.CancelError(`Seam API error ${response.status}${type}: ${message}`);
    cancel.status = response.status;
    cancel.seamErrorType = seamError.type;
    return cancel;
}

/**
 * Call a Seam endpoint. Every call is POST with a JSON body, the form every cURL example of the
 * Seam docs uses, which also avoids Seam's own query-string serializer for arrays.
 * @param {object} context
 * @param {string} path e.g. '/access_grants/get'
 * @param {object} [data]
 * @returns {Promise<object>} the response body
 */
async function request(context, path, data = {}) {

    try {
        const response = await context.httpRequest({
            method: 'POST',
            url: `${API_BASE_URL}${path}`,
            headers: authHeaders(context),
            data
        });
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
 * @param {object} context
 * @param {string} path
 * @param {object} data
 * @returns {Promise<object>}
 */
async function callEndpointCached(context, path, data = {}) {

    let lock;
    try {
        const key = 'seam-source-' + getCacheKey({ path, data, apiKey: context.auth.apiKey });
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const body = await request(context, path, data);
        await context.staticCache.set(key, body, context.config.listCacheTTL || (2 * 60 * 1000));
        return body;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
}

/**
 * Fill the request body with the inputs that have a value.
 * @param {object} values map of API field -> input value
 * @returns {object}
 */
function compact(values) {

    const result = {};
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (Array.isArray(value) && value.length === 0) {
            continue;
        }
        result[key] = value;
    }
    return result;
}

function sleep(ms) {

    return new Promise(resolve => setTimeout(resolve, ms));
}

async function readActionAttempt(context, actionAttemptId) {

    const body = await request(context, '/action_attempts/get', { action_attempt_id: actionAttemptId });
    return body.action_attempt;
}

function actionAttemptOutput(deviceId, attempt) {

    return {
        device_id: deviceId,
        action_attempt_id: attempt.action_attempt_id,
        action_type: attempt.action_type,
        status: attempt.status,
        was_confirmed_by_device: !!(attempt.result && attempt.result.was_confirmed_by_device)
    };
}

async function finishLockAction(context, { deviceId, attempt, deadline, label }) {

    if (attempt.status === 'success') {
        return context.sendJson(actionAttemptOutput(deviceId, attempt), 'out');
    }
    if (attempt.status === 'error') {
        const error = attempt.error || {};
        throw new context.CancelError(`${label} failed: ${error.message || error.type || 'unknown error'}`);
    }
    if (Date.now() > deadline) {
        throw new context.CancelError(
            `${label} is still pending: the lock did not confirm action attempt ${attempt.action_attempt_id} in time.`
        );
    }
    return context.setTimeout({
        deviceId,
        actionAttemptId: attempt.action_attempt_id,
        deadline
    }, CONTINUATION_INTERVAL_MS);
}

/**
 * Lock or unlock a door and deliver the outcome of its action attempt.
 * @param {object} context
 * @param {{ path: string, label: string }} options
 */
async function runLockAction(context, { path, label }) {

    if (context.messages.timeout) {
        const { deviceId, actionAttemptId, deadline } = context.messages.timeout.content;
        const attempt = await readActionAttempt(context, actionAttemptId);
        return finishLockAction(context, { deviceId, attempt, deadline, label });
    }

    const { deviceId } = context.messages.in.content;
    const body = await request(context, path, { device_id: deviceId });
    let attempt = body.action_attempt;
    for (let i = 0; i < ACTION_ATTEMPT_POLLS && attempt.status === 'pending'; i++) {
        await module.exports.sleep(ACTION_ATTEMPT_POLL_DELAY_MS);
        attempt = await readActionAttempt(context, attempt.action_attempt_id);
    }
    return finishLockAction(context, {
        deviceId,
        attempt,
        deadline: Date.now() + ACTION_ATTEMPT_DEADLINE_MS,
        label
    });
}

function encodeOutput({ accessMethodId, encoderId }, attempt) {

    const credential = attempt.result || {};
    return {
        access_method_id: accessMethodId,
        acs_encoder_id: encoderId,
        action_attempt_id: attempt.action_attempt_id,
        status: attempt.status,
        acs_credential_id: credential.acs_credential_id,
        card_number: credential.card_number,
        external_type: credential.external_type,
        external_type_display_name: credential.external_type_display_name,
        is_issued: credential.is_issued,
        issued_at: credential.issued_at
    };
}

async function finishEncodeAction(context, { ids, attempt, deadline }) {

    if (attempt.status === 'success') {
        return context.sendJson(encodeOutput(ids, attempt), 'out');
    }
    if (attempt.status === 'error') {
        const error = attempt.error || {};
        throw new context.CancelError(`Encoding failed: ${error.message || error.type || 'unknown error'}`);
    }
    if (Date.now() > deadline) {
        throw new context.CancelError(
            `Encoding is still pending: no card was encoded on the encoder for action attempt ${attempt.action_attempt_id} in time.`
        );
    }
    return context.setTimeout(
        { ...ids, actionAttemptId: attempt.action_attempt_id, deadline },
        CONTINUATION_INTERVAL_MS
    );
}

/**
 * Encode an access method onto the card placed on an encoder and deliver the encoded card.
 * Same continuation shape as runLockAction: a few quick reads, then once a minute until the deadline.
 * @param {object} context
 */
async function runEncodeAction(context) {

    if (context.messages.timeout) {
        const { accessMethodId, encoderId, actionAttemptId, deadline } = context.messages.timeout.content;
        const attempt = await readActionAttempt(context, actionAttemptId);
        return finishEncodeAction(context, { ids: { accessMethodId, encoderId }, attempt, deadline });
    }

    const { accessMethodId, encoderId } = context.messages.in.content;
    const body = await request(context, '/access_methods/encode', {
        access_method_id: accessMethodId,
        acs_encoder_id: encoderId
    });
    let attempt = body.action_attempt;
    for (let i = 0; i < ACTION_ATTEMPT_POLLS && attempt.status === 'pending'; i++) {
        await module.exports.sleep(ACTION_ATTEMPT_POLL_DELAY_MS);
        attempt = await readActionAttempt(context, attempt.action_attempt_id);
    }
    return finishEncodeAction(context, {
        ids: { accessMethodId, encoderId },
        attempt,
        deadline: Date.now() + ACTION_ATTEMPT_DEADLINE_MS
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
 * Register a Seam webhook for the trigger. Seam signs deliveries with Svix, but a component only
 * sees the parsed body, so the signature cannot be checked byte-exactly. A random token in the
 * webhook URL comes back on every delivery and is checked in receive() instead.
 * @param {object} context
 * @param {string[]} eventTypes
 */
async function registerWebhook(context, eventTypes) {

    const token = crypto.randomBytes(24).toString('hex');
    const webhookUrl = context.getWebhookUrl();
    const separator = webhookUrl.indexOf('?') === -1 ? '?' : '&';
    const body = await request(context, '/webhooks/create', {
        url: `${webhookUrl}${separator}${WEBHOOK_TOKEN_PARAM}=${token}`,
        event_types: eventTypes
    });
    return context.saveState({ webhookId: body.webhook.webhook_id, token });
}

async function unregisterWebhook(context) {

    const state = (await context.loadState()) || {};
    if (!state.webhookId) {
        return;
    }
    try {
        await request(context, '/webhooks/delete', { webhook_id: state.webhookId });
    } catch (error) {
        // Already gone (deleted in Seam Console): nothing left to clean up.
        if (error.status !== 404) {
            throw error;
        }
    }
}

/**
 * Handle one Seam webhook delivery: check the token, drop other event types and repeats, emit.
 * @param {object} context
 * @param {{ eventTypes: string[], matches?: function(object): boolean }} options
 */
async function receiveWebhookEvent(context, { eventTypes, matches }) {

    const content = context.messages.webhook.content || {};
    const state = (await context.loadState()) || {};
    const received = (context.messages.webhook.content.query || {})[WEBHOOK_TOKEN_PARAM];
    if (!isAuthenticToken(received, state.token)) {
        await context.log({ step: 'webhook-rejected', reason: 'Missing or invalid token in the webhook URL.' });
        return context.response({ error: 'Forbidden' }, 403);
    }

    const event = content.data || {};
    if (!event.event_id || !eventTypes.includes(event.event_type) || (matches && !matches(event))) {
        return context.response();
    }

    let lock;
    try {
        const cacheKey = `seam-event-${context.componentId}-${event.event_id}`;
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
 * The newest event of the given types from the last 7 days, for a trigger's test().
 * @param {object} context
 * @param {string[]} eventTypes
 * @param {object} [filters] extra /events/list filters, e.g. { device_id }
 * @returns {Promise<object|undefined>}
 */
async function fetchLatestEvent(context, eventTypes, filters = {}) {

    const body = await request(context, '/events/list', {
        since: new Date(Date.now() - TEST_EVENTS_WINDOW_MS).toISOString(),
        event_types: eventTypes,
        limit: 1,
        ...filters
    });
    return (body.events || [])[0];
}

module.exports = {

    API_BASE_URL,
    CONTINUATION_INTERVAL_MS,

    authHeaders,
    request,
    callEndpointCached,
    compact,
    sleep,
    runLockAction,
    runEncodeAction,
    registerWebhook,
    unregisterWebhook,
    receiveWebhookEvent,
    fetchLatestEvent,

    /**
     * Normalize multiselect input (array or string) to an array.
     * Strings are treated as single values or comma-separated lists.
     * @param {string|string[]} input
     * @param {object} context
     * @param {string} fieldName human readable name for the error message
     * @returns {string[]}
     */
    normalizeMultiselectInput(input, context, fieldName) {

        if (Array.isArray(input)) {
            return input;
        } else if (typeof input === 'string') {
            return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
        } else {
            throw new context.CancelError(`${fieldName} must be a string or an array`);
        }
    },

    /**
     * Resolve a user supplied endpoint (relative path or absolute URL) against
     * the Seam API base and refuse anything that would send the API key somewhere else.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string} url relative path (e.g. '/devices/list') or absolute URL on the API host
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

    /**
     * Parse a textarea JSON input. Empty input means "no body".
     * @param {object} context
     * @param {string|object} value
     * @param {string} label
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
     * Convert a key-value inspector input into a plain object. The Designer stores the rows as
     * the JSON string of an object; a plain object and an array of {key, value} rows are accepted too.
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
