'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Every request goes to this fixed origin. The account form has no field that becomes part of a URL.
const API_ORIGIN = 'https://api.lemlist.com';
const API_PATH = '/api';
const API_BASE_URL = API_ORIGIN + API_PATH;
const DEFAULT_PREFIX = 'lemlist-objects-export';

// Documented maximum page sizes of GET /campaigns, GET /campaigns/{id}/leads and GET /activities.
const CAMPAIGNS_PAGE_SIZE = 100;
const CAMPAIGN_LEADS_PAGE_SIZE = 500;
const ACTIVITIES_PAGE_SIZE = 100;

/**
 * The one place that turns a connected account into request headers. lemlist uses HTTP Basic auth
 * with an EMPTY username and the API key as the password: base64(':' + apiKey).
 * @param {string} apiKey
 * @returns {object}
 */
function authHeaders(apiKey) {

    return { 'Authorization': 'Basic ' + Buffer.from(':' + (apiKey || '')).toString('base64') };
}

/**
 * Turns an HTTP error of lemlist into an Error that names the status and the API's own message.
 * lemlist answers errors either as plain text ("Campaign not found") or as JSON ({ error, code }).
 */
function toApiError(err) {

    const response = err && err.response;
    if (!response) {
        return err;
    }
    const detail = errorText(err);
    const error = new Error('lemlist API error ' + response.status + (detail ? ': ' + detail.slice(0, 2000) : ''));
    error.response = response;
    return error;
}

/**
 * The body lemlist sent with an error response, as text, for messages and for branching on known codes.
 * @param {Error} err
 * @returns {string}
 */
function errorText(err) {

    const data = err && err.response && err.response.data;
    if (data === undefined || data === null || data === '') {
        return '';
    }
    return typeof data === 'string' ? data : JSON.stringify(data);
}

/**
 * Calls the lemlist API.
 * @param {object} context Appmixer context
 * @param {object} options { method, path, params, data }
 * @param {string} [apiKey] the API key, context.auth.apiKey by default (auth.js passes the form value)
 * @returns {Promise<object>} the axios-like response
 */
async function apiRequest(context, { method = 'GET', path, params, data } = {}, apiKey = (context.auth || {}).apiKey) {

    const options = {
        method,
        url: API_BASE_URL + path,
        headers: authHeaders(apiKey)
    };
    if (params) {
        const query = compact(params);
        if (Object.keys(query).length) {
            options.params = query;
        }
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
 * GET with a short cache for inspector dropdown sources: the designer calls them in bursts and
 * lemlist allows 20 requests per 2 seconds. The key covers the credential, the path and the query.
 */
async function getCached(context, path, params = {}) {

    const key = 'lemlist-' + getCacheKey({ apiKey: context.auth.apiKey, path, params });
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
 * Path segment for an ID or an email typed by the user.
 */
function segment(value) {

    return encodeURIComponent(String(value).trim());
}

/**
 * GET /campaigns answers an array; a wrapped { campaigns } list is accepted too.
 */
function campaignsFrom(data) {

    if (Array.isArray(data)) {
        return data;
    }
    return (data && Array.isArray(data.campaigns)) ? data.campaigns : [];
}

/**
 * Endpoints that act on a lead in every campaign answer an array, the campaign variants one object.
 * Both become { leads, count }.
 */
function leadsResult(data) {

    let leads = [];
    if (Array.isArray(data)) {
        leads = data;
    } else if (data && typeof data === 'object') {
        leads = [data];
    }
    return { leads, count: leads.length };
}

// ---- activities --------------------------------------------------------------------------------

/**
 * One page of GET /activities (version=v2).
 * @param {object} context
 * @param {object} filter { type, campaignId, minDate, limit, offset }
 * @returns {Promise<object[]>}
 */
async function fetchActivities(context, { type, campaignId, minDate, limit = ACTIVITIES_PAGE_SIZE, offset } = {}) {

    const { data } = await apiRequest(context, {
        path: '/activities',
        params: { version: 'v2', type, campaignId, minDate, limit, offset }
    });
    return Array.isArray(data) ? data : [];
}

/**
 * The newest activity of any of the given types (one request per type, newest by createdAt).
 * Used by the webhook triggers' test(): a webhook delivery mirrors the activity record.
 */
async function latestActivity(context, types, campaignId) {

    let latest = null;
    for (const type of types) {
        const [activity] = await fetchActivities(context, { type, campaignId, limit: 1 });
        if (activity && (!latest || String(activity.createdAt) > String(latest.createdAt))) {
            latest = activity;
        }
    }
    return latest;
}

// ---- webhooks ----------------------------------------------------------------------------------

/**
 * lemlist accepts a targetUrl only once, whatever the event type. A trigger that listens to more than
 * one type registers one webhook per type, each on its own URL (the type in the query string).
 */
function targetUrlFor(webhookUrl, type, index) {

    if (index === 0) {
        return webhookUrl;
    }
    return webhookUrl + (webhookUrl.includes('?') ? '&' : '?') + 'lemlistEvent=' + encodeURIComponent(type);
}

async function unregisterHook(context, hookId) {

    if (!hookId) {
        return;
    }
    try {
        await apiRequest(context, { method: 'DELETE', path: '/hooks/' + segment(hookId) });
    } catch (err) {
        // Already deleted (by the user, in the lemlist app).
        if (!(err.response && err.response.status === 404)) {
            throw err;
        }
    }
}

/**
 * Registers one lemlist webhook per event type, all with the same random secret. lemlist sends the
 * secret back in the body of every call, which is how receive() tells its calls from anyone else's.
 * When one registration fails, the ones already made are deleted: leftover webhooks count against
 * the cap of 200 per workspace and lemlist never purges them.
 * @returns {Promise<{hooks: Array<{id: string, type: string}>, secret: string}>}
 */
async function registerHooks(context, { types, campaignId, isFirst }) {

    const secret = crypto.randomBytes(32).toString('hex');
    const webhookUrl = context.getWebhookUrl();
    const hooks = [];
    try {
        for (let index = 0; index < types.length; index++) {
            const type = types[index];
            const { data } = await apiRequest(context, {
                method: 'POST',
                path: '/hooks',
                params: { campaignId: campaignId || undefined, isFirst: isFirst ? true : undefined },
                data: { targetUrl: targetUrlFor(webhookUrl, type, index), type, secret }
            });
            hooks.push({ id: data['_id'], type });
        }
    } catch (err) {
        for (const hook of hooks) {
            try {
                await unregisterHook(context, hook.id);
            } catch (cleanupError) {
                await context.log({ step: 'Could not delete a lemlist webhook after a failed start.', hookId: hook.id });
            }
        }
        throw err;
    }
    return { hooks, secret };
}

/**
 * True when the call carries the secret of this trigger's registration in its body.
 * Fails closed: no secret in the state or none in the body means not authentic.
 */
function isAuthenticWebhook(context) {

    const expected = context.state && context.state.secret;
    const body = (context.messages.webhook.content || {}).data;
    const received = body && typeof body === 'object' ? body.secret : undefined;
    if (typeof expected !== 'string' || !expected || typeof received !== 'string') {
        return false;
    }
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * The webhook body without the shared secret, and an activity record without its nested v2 lead
 * (a webhook delivery carries none).
 */
function toEvent(body) {

    const event = { ...(body || {}) };
    delete event.secret;
    delete event.lead;
    return event;
}

/**
 * True when this event was emitted already (lemlist delivers at least once, with the same _id).
 */
async function isDuplicate(context, eventId) {

    if (!eventId) {
        return false;
    }
    const key = 'lemlist-event-' + context.componentId + '-' + eventId;
    let lock;
    try {
        lock = await context.lock(key, { ttl: 10 * 1000, retryDelay: 500, maxRetryCount: 6 });
        if (await context.staticCache.get(key)) {
            return true;
        }
        await context.staticCache.set(key, true, 24 * 60 * 60 * 1000);
        return false;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
}

/**
 * start/stop/receive of a webhook trigger. Each trigger adds its own test().
 * @param {object} options
 * @param {string[]} options.types lemlist webhook event types to register (one webhook each)
 */
function webhookTrigger({ types }) {

    return {

        async start(context) {

            const { campaignId, isFirst } = context.properties;
            const registration = await registerHooks(context, { types, campaignId, isFirst });
            return context.saveState(registration);
        },

        async stop(context) {

            const state = (await context.loadState()) || {};
            for (const hook of (state.hooks || [])) {
                await unregisterHook(context, hook.id);
            }
        },

        async receive(context) {

            if (!context.messages.webhook) {
                return;
            }
            if (!isAuthenticWebhook(context)) {
                await context.log({ step: 'Ignored a webhook call without the secret of this trigger.' });
                return context.response({ error: 'Forbidden' }, 403);
            }
            const event = toEvent(context.messages.webhook.content.data);
            if (await isDuplicate(context, event['_id'])) {
                return context.response();
            }
            await context.sendJson(event, 'out');
            return context.response();
        }
    };
}

// ---- inputs ------------------------------------------------------------------------------------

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
 * Resolve a user supplied endpoint (relative path or absolute URL) against the lemlist API and refuse
 * anything that would send the API key somewhere else. A relative path is relative to /api
 * ("/campaigns"); a path that already starts with /api is taken as is.
 */
function resolveApiUrl(context, url) {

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
}

/**
 * Parse a textarea JSON input. Empty input means "nothing"; an object is passed through.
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
 * A textarea input holding a JSON object of extra fields (custom variables, custom fields).
 */
function parseJsonObject(context, value, label) {

    const parsed = parseJsonInput(context, value, label);
    if (parsed === undefined) {
        return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new context.CancelError(label + ' must be a JSON object, e.g. {"industry": "SaaS"}.');
    }
    return parsed;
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

/**
 * The values that are set (not undefined, null or ''), for a request body or query.
 */
function compact(values) {

    const result = {};
    for (const [key, value] of Object.entries(values || {})) {
        if (value !== undefined && value !== null && value !== '') {
            result[key] = value;
        }
    }
    return result;
}

// ---- outputType --------------------------------------------------------------------------------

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
    API_ORIGIN,
    API_PATH,
    API_BASE_URL,
    CAMPAIGNS_PAGE_SIZE,
    CAMPAIGN_LEADS_PAGE_SIZE,
    ACTIVITIES_PAGE_SIZE,
    authHeaders,
    toApiError,
    errorText,
    apiRequest,
    getCached,
    segment,
    campaignsFrom,
    leadsResult,
    fetchActivities,
    latestActivity,
    targetUrlFor,
    registerHooks,
    unregisterHook,
    isAuthenticWebhook,
    toEvent,
    isDuplicate,
    webhookTrigger,
    normalizeMultiselectInput,
    resolveApiUrl,
    parseJsonInput,
    parseJsonObject,
    kvToObject,
    compact,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv
};
