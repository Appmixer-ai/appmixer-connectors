'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Channex runs two servers with the same API. The user picks one in the account form; every
// request is built from that fixed origin, never from free-form input.
const ENVIRONMENTS = {
    production: 'https://app.channex.io',
    staging: 'https://staging.channex.io'
};
const API_PATH = '/api/v1';
const DEFAULT_PREFIX = 'channex-objects-export';

// Webhook calls carry this header with a secret generated per registration (see registerWebhook).
const SECRET_HEADER = 'x-appmixer-secret';

/**
 * Origin of the Channex server of the account. Accepts only the values of the Environment select,
 * as stored (an empty value means Production, the select's first option).
 * @param {string} environment 'production' | 'staging'
 * @returns {string}
 */
function apiOrigin(environment) {

    const key = environment === undefined || environment === null || environment === '' ? 'production' : environment;
    if (!Object.prototype.hasOwnProperty.call(ENVIRONMENTS, key)) {
        throw new Error('Invalid Channex environment. Choose Production or Staging.');
    }
    return ENVIRONMENTS[key];
}

function apiBaseUrl(auth = {}) {

    return apiOrigin(auth.environment) + API_PATH;
}

/**
 * The one place that turns a connected account into request headers.
 * @param {object} auth { apiKey }
 */
function authHeaders(auth = {}) {

    return { 'user-api-key': auth.apiKey };
}

/**
 * Turns an HTTP error of Channex into an Error that names the status and the API's own message
 * ({ errors: { code, title, details } }), so a 422 (validation, entity limit) is readable in the flow log.
 */
function toApiError(err) {

    const response = err && err.response;
    if (!response) {
        return err;
    }
    const errors = response.data && response.data.errors;
    let detail = '';
    if (errors) {
        detail = typeof errors === 'string' ? errors : JSON.stringify(errors);
    } else if (response.data) {
        detail = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
    }
    const error = new Error('Channex API error ' + response.status + (detail ? ': ' + detail.slice(0, 2000) : ''));
    error.response = response;
    return error;
}

/**
 * Calls the Channex API of the connected account.
 * @param {object} context Appmixer context
 * @param {object} options { method, path, params, data }
 * @param {object} [auth] credentials, context.auth by default (auth.js passes the form values)
 * @returns {Promise<object>} the axios-like response
 */
async function apiRequest(context, { method = 'GET', path, params, data } = {}, auth = context.auth) {

    const options = {
        method,
        url: apiBaseUrl(auth) + path,
        headers: authHeaders(auth)
    };
    if (params && Object.keys(params).length) {
        options.params = params;
    }
    if (data !== undefined) {
        options.data = data;
    }
    try {
        return await context.httpRequest(options);
    } catch (err) {
        throw toApiError(err);
    }
}

function getCacheKey(obj) {

    return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

/**
 * GET with a short cache for inspector dropdown sources: the designer calls them in bursts.
 * The key covers the credential, the environment, the path and the query.
 */
async function getCached(context, path, params = {}) {

    const key = 'channex-' + getCacheKey({ apiKey: context.auth.apiKey, env: context.auth.environment, path, params });
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const { data } = await apiRequest(context, { path, params });
        await context.staticCache.set(key, data, context.config.listCacheTTL || (2 * 60 * 1000));
        return data;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
}

/**
 * A JSON:API resource as one flat item: its attributes plus the ids of its relationships
 * (relationships.property.data.id becomes property_id).
 */
function flatten(resource) {

    if (!resource) {
        return {};
    }
    const item = { ...(resource.attributes || {}), id: resource.id };
    const relationships = resource.relationships || {};
    for (const name of Object.keys(relationships)) {
        const rel = relationships[name] && relationships[name].data;
        if (rel && !Array.isArray(rel) && rel.id && item[name + '_id'] === undefined) {
            item[name + '_id'] = rel.id;
        }
    }
    return item;
}

/**
 * A date input as YYYY-MM-DD. The designer may send a full ISO date-time.
 */
function toDate(context, value, label) {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const text = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
        return text.slice(0, 10);
    }
    const parsed = new Date(text);
    if (isNaN(parsed.getTime())) {
        throw new context.CancelError(label + ' must be a date (YYYY-MM-DD).');
    }
    return parsed.toISOString().slice(0, 10);
}

/**
 * The response of POST /availability or POST /restrictions. Channex drops a change object that fails
 * validation and still answers 200: the data array is then empty and meta.warnings says why.
 */
function ariUpdateResult(context, body) {

    const tasks = (body && body.data) || [];
    const meta = (body && body.meta) || {};
    const warnings = (meta.warnings || []).map(warning => (typeof warning === 'string' ? warning : JSON.stringify(warning)));
    if (!tasks.length) {
        throw new context.CancelError('Channex rejected the update: ' + (warnings.join('; ') || meta.message || 'no change was applied.'));
    }
    return {
        taskId: tasks[0].id,
        taskIds: tasks.map(task => task.id),
        message: meta.message || '',
        warnings
    };
}

// ---- webhooks --------------------------------------------------------------------------------

/**
 * Registers a Channex webhook for this trigger: a property-level webhook when a property is selected,
 * a global one otherwise. Channex creates webhooks inactive and without payload unless told
 * otherwise, so is_active and send_data are set explicitly. The secret header lets receive() reject
 * calls that do not come from this registration.
 * @returns {Promise<{webhookId: string, secret: string}>}
 */
async function registerWebhook(context, { events, propertyId }) {

    const secret = crypto.randomBytes(32).toString('hex');
    const webhook = {
        callback_url: context.getWebhookUrl(),
        event_mask: events.join(';'),
        is_active: true,
        send_data: true,
        headers: { [SECRET_HEADER]: secret }
    };
    if (propertyId) {
        webhook.property_id = propertyId;
        webhook.is_global = false;
    } else {
        webhook.property_id = null;
        webhook.is_global = true;
    }
    const { data } = await apiRequest(context, { method: 'POST', path: '/webhooks', data: { webhook } });
    return { webhookId: data.data.id, secret };
}

async function unregisterWebhook(context, webhookId) {

    if (!webhookId) {
        return;
    }
    try {
        await apiRequest(context, { method: 'DELETE', path: '/webhooks/' + encodeURIComponent(webhookId) });
    } catch (err) {
        // Already removed (by the user, or by Channex after 72 h of failed deliveries).
        if (!(err.response && err.response.status === 404)) {
            throw err;
        }
    }
}

/**
 * True when the webhook call carries the secret of this trigger's registration.
 * Fails closed: no secret in the state or no header means not authentic.
 */
function isAuthenticWebhook(context) {

    const expected = context.state && context.state.secret;
    const headers = (context.messages.webhook.content || {}).headers || {};
    const name = Object.keys(headers).find(key => key.toLowerCase() === SECRET_HEADER);
    const received = name ? headers[name] : undefined;
    if (typeof expected !== 'string' || !expected || typeof received !== 'string') {
        return false;
    }
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Output of the simple webhook triggers: the delivery's payload with the event name, the property,
 * the user who caused it and the time of the delivery.
 */
function webhookEvent(delivery) {

    const payload = delivery.payload && typeof delivery.payload === 'object' && !Array.isArray(delivery.payload)
        ? delivery.payload
        : {};
    return {
        ...payload,
        event: delivery.event,
        property_id: payload.property_id || delivery.property_id || null,
        user_id: delivery.user_id === undefined ? null : delivery.user_id,
        timestamp: delivery.timestamp
    };
}

/**
 * start/stop/receive of a webhook trigger that emits each delivery of the given events.
 * @param {function(object): string[]} events events to subscribe to, from context.properties
 * @param {object} [options] { onStart(context) -> extra state, accept(context, delivery), map(delivery) }
 */
function simpleWebhookTrigger(events, options = {}) {

    const map = options.map || webhookEvent;
    return {

        async start(context) {

            const { propertyId } = context.properties;
            // onStart first: if it fails, no webhook is left registered in Channex (which allows one
            // webhook per callback URL and event mask, so a leftover would block every later start).
            const extra = options.onStart ? await options.onStart(context) : {};
            const registration = await registerWebhook(context, { events: events(context.properties), propertyId });
            return context.saveState({ ...registration, ...extra });
        },

        async stop(context) {

            const { webhookId } = (await context.loadState()) || {};
            return unregisterWebhook(context, webhookId);
        },

        async receive(context) {

            if (!context.messages.webhook) {
                return;
            }
            if (!isAuthenticWebhook(context)) {
                await context.log({ step: 'Ignored a webhook call without the secret of this trigger.' });
                return context.response({ error: 'Forbidden' }, 403);
            }
            const delivery = context.messages.webhook.content.data || {};
            const { propertyId } = context.properties;
            const deliveryProperty = delivery.property_id || (delivery.payload && delivery.payload.property_id);
            if (!events(context.properties).includes(delivery.event)
                || (propertyId && deliveryProperty !== propertyId)
                || (options.accept && !(await options.accept(context, delivery)))) {
                return context.response();
            }
            await context.sendJson(map(delivery), 'out');
            return context.response();
        }
    };
}

// ---- inputs ----------------------------------------------------------------------------------

/**
 * Normalize multiselect input (array or string) to an array.
 * Strings are treated as single values or comma-separated lists.
 */
function normalizeMultiselectInput(input, context, fieldName) {

    if (Array.isArray(input)) {
        return input;
    } else if (typeof input === 'string') {
        return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
    } else {
        throw new context.CancelError(fieldName + ' must be a string or an array');
    }
}

/**
 * Resolve a user supplied endpoint (relative path or absolute URL) against the API base of the
 * account's environment and refuse anything that would send the API key somewhere else.
 * A relative path is relative to /api/v1 ("/properties"); a path that already starts with /api/v1
 * is taken as is.
 */
function resolveApiUrl(context, url) {

    const origin = apiOrigin(context.auth.environment);
    let candidate;
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) {
        candidate = url;
    } else {
        const path = url.startsWith('/') ? url : '/' + url;
        candidate = path === API_PATH || path.startsWith(API_PATH + '/') || path.startsWith(API_PATH + '?')
            ? path
            : API_PATH + path;
    }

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
}

/**
 * Parse a textarea JSON input. Empty input means "no body".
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
        throw new context.CancelError(label + ' must be valid JSON.');
    }
}

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as the JSON
 * string of an object; a plain object and an array of {key, value} rows are accepted too.
 */
function kvToObject(value) {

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
}

// ---- outputType ------------------------------------------------------------------------------

// One CSV cell per RFC 4180: null/undefined is empty, objects are JSON, and a value
// holding a comma, a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {
    // An empty result set is an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, so a record with another key order stays under the right header.
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

async function sendArrayOutput({ context, outputPortName = 'out', outputType = 'array', records = [] }) {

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
        const fileName = (context.config.outputFilePrefix || DEFAULT_PREFIX) + '-' + componentName + '.csv';
        const savedFile = await context.saveFileStream(pathModule.normalize(fileName), buffer);
        await context.log({ step: 'File was saved', fileName, fileId: savedFile.fileId });
        await context.sendJson({ fileId: savedFile.fileId }, outputPortName);
    } else {
        throw new context.CancelError('Unsupported outputType ' + outputType);
    }
}

function getOutputPortOptions(context, outputType, itemSchema, { label, value }) {

    if (outputType === 'object' || outputType === 'first') {
        const options = Object.keys(itemSchema)
            .reduce((res, field) => {
                const schema = itemSchema[field];
                const { title, ...schemaWithoutTitle } = schema;
                res.push({ label: title, value: field, schema: schemaWithoutTitle });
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
            label: 'Items Count',
            value: 'count',
            schema: { type: 'integer' }
        }], 'out');
    }

    if (outputType === 'file') {
        return context.sendJson([{ label: 'File ID', value: 'fileId' }], 'out');
    }
}

module.exports = {
    ENVIRONMENTS,
    API_PATH,
    SECRET_HEADER,
    apiOrigin,
    apiBaseUrl,
    authHeaders,
    apiRequest,
    getCached,
    flatten,
    toDate,
    ariUpdateResult,
    registerWebhook,
    unregisterWebhook,
    isAuthenticWebhook,
    webhookEvent,
    simpleWebhookTrigger,
    normalizeMultiselectInput,
    resolveApiUrl,
    parseJsonInput,
    kvToObject,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv
};
