'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Clockify serves the same v1 API from a global host and from regional hosts. The account form picks
// one of these fixed origins; requests are never built from free-form input, so the API key cannot
// be sent anywhere else. See "API URLs" and "Regional Server Prefixes" in https://docs.clockify.me/.
const REGIONS = {
    global: 'https://api.clockify.me',
    euc1: 'https://euc1.clockify.me',
    use2: 'https://use2.clockify.me',
    euw2: 'https://euw2.clockify.me',
    apse2: 'https://apse2.clockify.me'
};
const API_PATH = '/api';
const DEFAULT_PREFIX = 'clockify-objects-export';

// Clockify documents no maximum page size (the default is 50). Find components and dropdown sources
// read one page of this size.
const PAGE_SIZE = 200;

// The current user (id, active workspace) is read once and cached: every component falls back to it
// when no workspace or user is given, and the FREE plan allows only 30 requests an hour.
const USER_CACHE_TTL = 10 * 60 * 1000;

// Clockify sends the token it generated for a webhook in this header on every delivery.
const SIGNATURE_HEADER = 'clockify-signature';

/**
 * Origin of the Clockify host of the account. Accepts only the values of the Region select, as
 * stored (an empty value means the global host).
 * @param {string} region
 * @returns {string}
 */
function apiOrigin(region) {

    const key = region === undefined || region === null || region === '' ? 'global' : region;
    if (!Object.prototype.hasOwnProperty.call(REGIONS, key)) {
        throw new Error('Invalid Clockify region. Choose Global, EU (Germany), USA, UK or AU.');
    }
    return REGIONS[key];
}

function apiBaseUrl(auth = {}) {

    return apiOrigin(auth.region) + API_PATH;
}

/**
 * The one place that turns a connected account into request headers.
 * @param {object} auth { apiKey }
 */
function authHeaders(auth = {}) {

    return { 'X-Api-Key': auth.apiKey };
}

/**
 * Query string with repeated keys for arrays (tags=a&tags=b), as the Clockify API reads them.
 * Empty values are dropped.
 */
function buildQuery(params = {}) {

    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (Array.isArray(value)) {
            for (const item of value) {
                if (item !== undefined && item !== null && item !== '') {
                    search.append(key, String(item));
                }
            }
        } else {
            search.append(key, String(value));
        }
    }
    return search.toString();
}

/**
 * Turns an HTTP error of Clockify ({ message, code }) into an Error that names the status and the
 * API's own message, so a 400 or a 429 is readable in the flow log.
 */
function toApiError(err) {

    const response = err && err.response;
    if (!response) {
        return err;
    }
    let detail = '';
    const body = response.data;
    if (body && typeof body === 'object') {
        detail = body.message || JSON.stringify(body);
    } else if (body) {
        detail = String(body);
    }
    let message = 'Clockify API error ' + response.status + (detail ? ': ' + detail.slice(0, 2000) : '');
    if (response.status === 429) {
        message += ' (rate limit: 30 requests an hour on the FREE plan, 20 a second on paid plans)';
    }
    const error = new Error(message);
    error.response = response;
    return error;
}

/**
 * Calls the Clockify API of the connected account.
 * @param {object} context Appmixer context
 * @param {object} options { method, path, params, data } - path relative to /api, e.g. '/v1/user'
 * @param {object} [auth] credentials, context.auth by default (auth.js passes the form values)
 * @returns {Promise<object>} the axios-like response
 */
async function apiRequest(context, { method = 'GET', path, params, data } = {}, auth = context.auth) {

    const query = buildQuery(params);
    const options = {
        method,
        url: apiBaseUrl(auth) + path + (query ? '?' + query : ''),
        headers: authHeaders(auth)
    };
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
 * GET with a short cache. Used by the dropdown sources (the designer calls them in bursts) and for
 * the current user. The key covers the credential, the region, the path and the query.
 */
async function getCached(context, path, params = {}, ttl) {

    const key = 'clockify-' + getCacheKey({ apiKey: context.auth.apiKey, region: context.auth.region, path, params });
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const { data } = await apiRequest(context, { path, params });
        await context.staticCache.set(key, data, ttl || context.config.listCacheTTL || (2 * 60 * 1000));
        return data;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
}

/**
 * The user of the API key (GET /v1/user), cached for 10 minutes.
 */
async function getCurrentUser(context) {

    return getCached(context, '/v1/user', {}, USER_CACHE_TTL);
}

/**
 * The workspace to work in: the given one, or the active workspace of the connected user.
 */
async function resolveWorkspaceId(context, workspaceId) {

    if (workspaceId) {
        return workspaceId;
    }
    const user = await getCurrentUser(context);
    const id = user && (user.activeWorkspace || user.defaultWorkspace);
    if (!id) {
        throw new context.CancelError('Workspace is required: the connected user has no active workspace.');
    }
    return id;
}

/**
 * The user to work for: the given one, or the connected user.
 */
async function resolveUserId(context, userId) {

    if (userId) {
        return userId;
    }
    const user = await getCurrentUser(context);
    if (!user || !user.id) {
        throw new context.CancelError('User is required: the connected user could not be read.');
    }
    return user.id;
}

/**
 * Path of a workspace resource: /v1/workspaces/{workspaceId}/{...segments}, each segment encoded.
 */
function workspacePath(workspaceId, ...segments) {

    return '/v1/workspaces/' + [workspaceId, ...segments].map(segment => encodeURIComponent(segment)).join('/');
}

/**
 * A date-time input as the yyyy-MM-ddTHH:mm:ssZ (UTC) the Clockify API expects.
 */
function toClockifyDate(context, value, label) {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const parsed = new Date(value);
    if (isNaN(parsed.getTime())) {
        throw new context.CancelError(label + ' must be a date and time (ISO 8601).');
    }
    return parsed.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * A yes/no select stored as "true"/"false" (empty = not set).
 */
function toOptionalBoolean(value) {

    if (value === true || value === 'true') {
        return true;
    }
    if (value === false || value === 'false') {
        return false;
    }
    return undefined;
}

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

// ---- dropdown sources ------------------------------------------------------------------------

/**
 * receive() of a private dropdown source: one cached page, errors suppressed in the inspector.
 * @param {function(object): Promise<{path: string, params: object}>} request the request to make
 * @param {function(object): object} map item -> { id, name }
 */
function listSource(request, map = item => ({ id: item.id, name: item.name })) {

    return {

        async receive(context) {

            try {
                const { path, params } = await request(context);
                const data = await getCached(context, path, params);
                const items = (Array.isArray(data) ? data : []).map(map);
                return context.sendJson({ items }, 'out');
            } catch (err) {
                if (context.properties.isSource) {
                    return context.sendJson({ items: [] }, 'out');
                }
                throw err;
            }
        },

        toSelectArray({ items }) {

            return (items || []).map(item => ({ label: item.name || item.id, value: item.id }));
        }
    };
}

// ---- webhooks --------------------------------------------------------------------------------

/**
 * Registers a Clockify webhook for one event on the whole workspace. Clockify answers with a token
 * (authToken) that it sends in the Clockify-Signature header of every delivery; receive() compares it.
 * @returns {Promise<{webhookId: string, secret: string, workspaceId: string}>}
 */
async function registerWebhook(context, { workspaceId, event }) {

    const { data } = await apiRequest(context, {
        method: 'POST',
        path: workspacePath(workspaceId, 'webhooks'),
        data: {
            // Clockify allows 2 to 30 characters.
            name: ('Appmixer ' + event).slice(0, 30),
            url: context.getWebhookUrl(),
            webhookEvent: event,
            triggerSourceType: 'WORKSPACE_ID',
            triggerSource: [workspaceId]
        }
    });
    if (!data || !data.id || !data.authToken) {
        throw new Error('Clockify did not return the webhook id and token.');
    }
    return { webhookId: data.id, secret: data.authToken, workspaceId };
}

async function unregisterWebhook(context, { webhookId, workspaceId } = {}) {

    if (!webhookId || !workspaceId) {
        return;
    }
    try {
        await apiRequest(context, { method: 'DELETE', path: workspacePath(workspaceId, 'webhooks', webhookId) });
    } catch (err) {
        // Already removed (by the user in Clockify, or with the workspace).
        if (!(err.response && err.response.status === 404)) {
            throw err;
        }
    }
}

/**
 * True when the webhook call carries the token of this trigger's registration.
 * Fails closed: no token in the state or no header means not authentic.
 */
function isAuthenticWebhook(context) {

    const expected = context.state && context.state.secret;
    const headers = (context.messages.webhook.content || {}).headers || {};
    const name = Object.keys(headers).find(key => key.toLowerCase() === SIGNATURE_HEADER);
    const received = name ? headers[name] : undefined;
    if (typeof expected !== 'string' || !expected || typeof received !== 'string') {
        return false;
    }
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- MakeApiCall -----------------------------------------------------------------------------

/**
 * Resolve a user supplied endpoint (relative path or absolute URL) against the API base of the
 * account's region and refuse anything that would send the API key somewhere else.
 * A relative path is relative to /api ("/v1/user"); a path that already starts with /api is taken as is.
 */
function resolveApiUrl(context, url) {

    const origin = apiOrigin(context.auth.region);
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
    REGIONS,
    API_PATH,
    PAGE_SIZE,
    SIGNATURE_HEADER,
    apiOrigin,
    apiBaseUrl,
    authHeaders,
    buildQuery,
    apiRequest,
    getCached,
    getCurrentUser,
    resolveWorkspaceId,
    resolveUserId,
    workspacePath,
    toClockifyDate,
    toOptionalBoolean,
    normalizeMultiselectInput,
    listSource,
    registerWebhook,
    unregisterWebhook,
    isAuthenticWebhook,
    resolveApiUrl,
    parseJsonInput,
    kvToObject,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv
};
