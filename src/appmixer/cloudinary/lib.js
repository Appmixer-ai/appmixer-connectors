'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Cloudinary runs the same API in three data centers. The account form picks one; every request is
// built from that fixed origin, never from free-form input, so the API secret cannot be sent elsewhere.
// https://cloudinary.com/documentation/admin_api_overview (EU or AP data centers and endpoints)
const REGIONS = {
    us: 'https://api.cloudinary.com',
    eu: 'https://api-eu.cloudinary.com',
    ap: 'https://api-ap.cloudinary.com'
};
const API_VERSION = 'v1_1';
const DEFAULT_PREFIX = 'cloudinary-objects-export';

// The cloud name becomes a path segment of every request. Accept letters, digits, "-" and "_" only,
// so a value such as "../other" or "x?y=" cannot change the request target.
const CLOUD_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/i;

// A data URI upload is limited to ~60 MB of text (Upload API reference, "file" parameter); base64
// grows the file by a third, so files above 45 MB are refused before the request.
const MAX_DATA_URI_FILE_BYTES = 45 * 1024 * 1024;

// The webhook URL of a trigger carries this query parameter with a secret generated per registration.
const WEBHOOK_TOKEN_PARAM = 'appmixerToken';
const WEBHOOK_DEDUPE_TTL_MS = 10 * 60 * 1000;

/**
 * Origin of the Cloudinary data center of the account. Accepts only the values of the Region select,
 * as stored (an empty value means US, the default data center).
 * @param {string} region 'us' | 'eu' | 'ap'
 * @returns {string}
 */
function apiOrigin(region) {

    const key = region === undefined || region === null || region === '' ? 'us' : region;
    if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(REGIONS, key)) {
        throw new Error('Invalid Cloudinary region. Choose US, Europe or Asia Pacific.');
    }
    return REGIONS[key];
}

/**
 * The cloud name as typed, checked against CLOUD_NAME_PATTERN (not normalized: components build
 * their URLs from the stored value).
 * @param {string} cloudName
 * @returns {string}
 */
function checkCloudName(cloudName) {

    if (typeof cloudName !== 'string' || !CLOUD_NAME_PATTERN.test(cloudName)) {
        throw new Error('Invalid Cloudinary cloud name. Enter the cloud name only, e.g. "demo" (Console → Settings → API Keys).');
    }
    return cloudName;
}

/**
 * Base URL of the account: https://api.cloudinary.com/v1_1/<cloud_name>.
 * @param {object} auth { cloudName, region }
 * @returns {string}
 */
function apiBaseUrl(auth = {}) {

    return apiOrigin(auth.region) + '/' + API_VERSION + '/' + checkCloudName(auth.cloudName);
}

/**
 * The one place that turns a connected account into request headers. The Admin API and the
 * Upload API both accept HTTP Basic authentication with the API key and secret.
 * @param {object} auth { apiKey, apiSecret }
 * @returns {object}
 */
function authHeaders(auth = {}) {

    const encoded = Buffer.from(auth.apiKey + ':' + auth.apiSecret).toString('base64');
    return { 'Authorization': 'Basic ' + encoded };
}

/**
 * application/x-www-form-urlencoded body. Arrays become repeated "key[]" fields, empty values are left out.
 * @param {object} fields
 * @returns {string}
 */
function toForm(fields = {}) {

    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (Array.isArray(value)) {
            value.forEach(item => params.append(key + '[]', String(item)));
        } else {
            params.append(key, String(value));
        }
    }
    return params.toString();
}

/**
 * Turns an HTTP error of Cloudinary ({ error: { message } }) into an error that names the status and
 * the message. Client errors become CancelError (a retry cannot fix them); 420 (rate limited), 429
 * and server errors stay retryable.
 */
function toApiError(context, err) {

    const response = err && err.response;
    if (!response) {
        return err;
    }
    const body = response.data;
    let detail = '';
    if (body && body.error && body.error.message) {
        detail = body.error.message;
    } else if (body) {
        detail = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const message = 'Cloudinary API error ' + response.status + (detail ? ': ' + String(detail).slice(0, 2000) : '');
    const retryable = response.status === 420 || response.status === 429 || response.status >= 500;
    const ErrorClass = !retryable && context && context.CancelError ? context.CancelError : Error;
    const error = new ErrorClass(message);
    error.response = response;
    return error;
}

/**
 * Calls the Cloudinary API of the connected account.
 * @param {object} context Appmixer context
 * @param {object} options { method, path, params, data (JSON body), form (form-urlencoded body) }
 * @param {object} [auth] credentials, context.auth by default (auth.js passes the form values)
 * @returns {Promise<object>} the axios-like response
 */
async function apiRequest(context, { method = 'GET', path, params, data, form } = {}, auth = context.auth) {

    const options = {
        method,
        url: apiBaseUrl(auth) + path,
        headers: authHeaders(auth)
    };
    if (params && Object.keys(params).length) {
        options.params = params;
    }
    if (form !== undefined) {
        options.headers['Content-Type'] = 'application/x-www-form-urlencoded';
        options.data = toForm(form);
    } else if (data !== undefined) {
        options.data = data;
    }
    try {
        return await context.httpRequest(options);
    } catch (err) {
        throw toApiError(context, err);
    }
}

/**
 * An asset folder path as a URL path: each segment encoded, slashes kept.
 * @param {string} folderPath e.g. "products/shoes"
 * @returns {string}
 */
function encodeFolderPath(folderPath) {

    return String(folderPath)
        .split('/')
        .filter(segment => segment.length > 0)
        .map(encodeURIComponent)
        .join('/');
}

/**
 * A value inside a search expression, quoted, with backslashes and double quotes escaped.
 * @param {string} value
 * @returns {string}
 */
function quoteExpressionValue(value) {

    return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/**
 * One search expression from the user's own expression and the filter inputs, joined with AND.
 * @param {string[]} parts expression fragments, empty ones are left out
 * @returns {string|undefined}
 */
function joinExpression(parts) {

    const used = parts.filter(part => typeof part === 'string' && part.trim().length > 0);
    if (!used.length) {
        return undefined;
    }
    return used.length === 1 ? used[0].trim() : used.map(part => '(' + part.trim() + ')').join(' AND ');
}

// The fields of an asset every component returns, in the shape of the Admin API resource listing.
const ASSET_FIELDS = [
    'asset_id', 'public_id', 'display_name', 'asset_folder', 'resource_type', 'type', 'format',
    'version', 'bytes', 'width', 'height', 'created_at', 'secure_url', 'url', 'tags'
];

/**
 * An asset as returned by the components: the ASSET_FIELDS the API sent, nothing else (the upload
 * response and notifications also carry api_key, signature and similar fields).
 * @param {object} raw
 * @returns {object}
 */
function toAsset(raw) {

    const asset = {};
    if (!raw || typeof raw !== 'object') {
        return asset;
    }
    for (const field of ASSET_FIELDS) {
        if (raw[field] !== undefined) {
            asset[field] = raw[field];
        }
    }
    return asset;
}

/**
 * Search for assets (POST /resources/search, JSON body): one page with the API's maximum of 500,
 * newest first. Shared by FindAssets and the test() of NewAssetUploaded.
 * @param {object} context
 * @param {object} options { expression, maxResults }
 * @returns {Promise<object[]>} assets
 */
async function searchAssets(context, { expression, maxResults = 500 } = {}) {

    const data = {
        max_results: maxResults,
        sort_by: [{ created_at: 'desc' }],
        with_field: ['tags']
    };
    if (expression) {
        data.expression = expression;
    }
    const response = await apiRequest(context, { method: 'POST', path: '/resources/search', data });
    return ((response.data && response.data.resources) || []).map(toAsset);
}

/**
 * The search expression of the asset filter inputs shared by FindAssets and the upload trigger.
 * @param {object} filters { expression, resourceType, assetFolder, tag }
 * @returns {string|undefined}
 */
function assetExpression({ expression, resourceType, assetFolder, tag } = {}) {

    return joinExpression([
        expression,
        resourceType ? 'resource_type=' + quoteExpressionValue(resourceType) : '',
        assetFolder ? 'asset_folder=' + quoteExpressionValue(assetFolder) : '',
        tag ? 'tags=' + quoteExpressionValue(tag) : ''
    ]);
}

// ---- webhooks --------------------------------------------------------------------------------

/**
 * Creates a Cloudinary trigger (POST /triggers) that posts the event to this component's webhook URL.
 *
 * Cloudinary signs notifications (X-Cld-Signature), but with the secret of the API key named in the
 * payload's signature_key, which can be another key of the product environment than the connected
 * one (https://cloudinary.com/documentation/notification_signatures). The connector cannot verify
 * such a signature, so each registration gets its own random secret in the webhook URL instead and
 * receive() rejects calls without it.
 * @param {object} context
 * @param {string} eventType Cloudinary event_type, e.g. 'upload' or 'delete'
 * @returns {Promise<{triggerId: string, token: string}>}
 */
async function registerTrigger(context, eventType) {

    const token = crypto.randomBytes(32).toString('hex');
    const webhookUrl = context.getWebhookUrl();
    const separator = webhookUrl.includes('?') ? '&' : '?';
    const { data } = await apiRequest(context, {
        method: 'POST',
        path: '/triggers',
        data: {
            uri: webhookUrl + separator + WEBHOOK_TOKEN_PARAM + '=' + token,
            event_type: eventType
        }
    });
    return { triggerId: data.id, token };
}

async function unregisterTrigger(context, triggerId) {

    if (!triggerId) {
        return;
    }
    try {
        await apiRequest(context, { method: 'DELETE', path: '/triggers/' + encodeURIComponent(triggerId) });
    } catch (err) {
        // Already deleted (in the Console under Settings → Webhook Notifications): nothing to clean up.
        if (!(err.response && err.response.status === 404)) {
            throw err;
        }
    }
}

/**
 * True when the webhook call carries the secret of this trigger's registration in its URL.
 * Fails closed: no secret in the state or none in the call means not authentic.
 * @param {object} context
 * @param {object} state the trigger's state
 * @returns {boolean}
 */
function isAuthenticWebhook(context, state) {

    const expected = state && state.token;
    const query = (context.messages.webhook.content || {}).query || {};
    const received = query[WEBHOOK_TOKEN_PARAM];
    if (typeof expected !== 'string' || !expected || typeof received !== 'string') {
        return false;
    }
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * The folder of an asset in a notification: asset_folder in dynamic folder mode, the folder part of
 * the public ID in the legacy fixed folder mode.
 * @param {object} item
 * @returns {string}
 */
function folderOf(item) {

    if (typeof item.asset_folder === 'string' && item.asset_folder !== '') {
        return item.asset_folder;
    }
    const publicId = typeof item.public_id === 'string' ? item.public_id : '';
    const index = publicId.lastIndexOf('/');
    return index > 0 ? publicId.slice(0, index) : '';
}

/**
 * True when an asset of a notification matches the trigger's Resource Type and Folder properties.
 * @param {object} item
 * @param {object} properties { resourceType, folder }
 * @returns {boolean}
 */
function matchesTriggerFilter(item, { resourceType, folder } = {}) {

    if (resourceType && item.resource_type !== resourceType) {
        return false;
    }
    if (folder && folderOf(item) !== String(folder).replace(/^\/+|\/+$/g, '')) {
        return false;
    }
    return true;
}

/**
 * Emits an item once: Cloudinary retries a notification it considers failed.
 * @param {object} context
 * @param {string} key identity of the event
 * @param {object} item
 */
async function sendOnce(context, key, item) {

    const cacheKey = 'cloudinary-event-' + context.componentId + '-' + key;
    let lock;
    try {
        lock = await context.lock(cacheKey, { ttl: 10000, retryDelay: 500, maxRetryCount: 6 });
        if (await context.staticCache.get(cacheKey)) {
            return;
        }
        await context.staticCache.set(cacheKey, true, WEBHOOK_DEDUPE_TTL_MS);
        await context.sendJson(item, 'out');
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
}

/**
 * start/stop/receive of a webhook trigger on one Cloudinary event type.
 * @param {string} eventType Cloudinary event_type
 * @param {function(object, object): Array<{key: string, item: object}>} toEvents the items a
 *        notification emits, given the payload and the trigger's properties
 */
function webhookTrigger(eventType, toEvents) {

    return {

        async start(context) {

            const registration = await registerTrigger(context, eventType);
            return context.saveState(registration);
        },

        async stop(context) {

            const { triggerId } = (await context.loadState()) || {};
            return unregisterTrigger(context, triggerId);
        },

        async receive(context) {

            if (!context.messages.webhook) {
                return;
            }
            const state = (await context.loadState()) || {};
            if (!isAuthenticWebhook(context, state)) {
                await context.log({ step: 'webhook-rejected', reason: 'Missing or invalid token in the webhook URL.' });
                return context.response({ error: 'Forbidden' }, 403);
            }
            const payload = context.messages.webhook.content.data || {};
            if (payload.notification_type !== eventType) {
                return context.response();
            }
            for (const { key, item } of toEvents(payload, context.properties || {})) {
                await sendOnce(context, key, item);
            }
            return context.response();
        }
    };
}

// ---- inputs ----------------------------------------------------------------------------------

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
 * Resolve a user supplied endpoint (relative path or absolute URL) against the API base of the
 * account and refuse anything that would send the API secret somewhere else. A relative path is
 * relative to /v1_1/<cloud_name> ("/resources/image"); a path that already starts with /v1_1/ is
 * taken as is.
 */
function resolveApiUrl(context, url) {

    const origin = apiOrigin(context.auth.region);
    const base = '/' + API_VERSION + '/' + checkCloudName(context.auth.cloudName);
    let candidate;
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) {
        candidate = url;
    } else {
        const path = url.startsWith('/') ? url : '/' + url;
        candidate = path.startsWith('/' + API_VERSION + '/') ? path : base + path;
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
    API_VERSION,
    MAX_DATA_URI_FILE_BYTES,
    WEBHOOK_TOKEN_PARAM,
    apiOrigin,
    checkCloudName,
    apiBaseUrl,
    authHeaders,
    toForm,
    apiRequest,
    encodeFolderPath,
    quoteExpressionValue,
    joinExpression,
    toAsset,
    searchAssets,
    assetExpression,
    registerTrigger,
    unregisterTrigger,
    isAuthenticWebhook,
    folderOf,
    matchesTriggerFilter,
    webhookTrigger,
    toDate,
    resolveApiUrl,
    parseJsonInput,
    kvToObject,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv
};
