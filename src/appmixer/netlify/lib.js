'use strict';

const crypto = require('crypto');
const pathModule = require('path');

const API_ORIGIN = 'https://api.netlify.com';
const API_PATH = '/api/v1';
const API_BASE_URL = API_ORIGIN + API_PATH;
const DEFAULT_PREFIX = 'netlify-objects-export';

// Netlify returns at most 100 items per page (?per_page, max 100). Find components and the
// private dropdown sources read one page of that size.
const PAGE_SIZE = 100;

// Netlify does not sign the calls of an outgoing webhook unless a JWS secret is set in the UI,
// so each registration carries a random token in its URL and receive() checks it.
const WEBHOOK_TOKEN_PARAM = 'token';
const WEBHOOK_DEDUPE_TTL_MS = 60 * 1000;

const cancelError = (context, message) => {

    return context.CancelError ? new context.CancelError(message) : new Error(message);
};

/**
 * The one place that turns a connected account into request headers.
 * Components read the token from context.auth, auth.js callbacks from context.apiKey.
 * @param {object} context
 * @returns {object}
 */
const authHeaders = (context) => {

    const token = context.auth && context.auth.apiKey ? context.auth.apiKey : context.apiKey;
    return {
        'Authorization': 'Bearer ' + token,
        'User-Agent': 'Appmixer (info@appmixer.com)'
    };
};

/**
 * Call the Netlify API.
 * Netlify answers errors with { code, message }. Client errors other than 429 cannot be fixed
 * by retrying, so they become CancelError with that message (and the HTTP status in .status).
 * @param {object} context
 * @param {object} options
 * @param {string} [options.method]
 * @param {string} options.path path under https://api.netlify.com/api/v1, e.g. /sites
 * @param {object} [options.params]
 * @param {*} [options.data]
 * @returns {Promise<*>} the response body
 */
const request = async (context, { method = 'GET', path, params, data }) => {

    const options = { method, url: API_BASE_URL + path, headers: authHeaders(context) };
    if (params && Object.keys(params).length) {
        options.params = params;
    }
    if (data !== undefined) {
        options.data = data;
    }

    try {
        const response = await context.httpRequest(options);
        return response.data;
    } catch (err) {
        const status = err && err.response && err.response.status;
        const body = err && err.response && err.response.data;
        if (status && status >= 400 && status < 500 && status !== 429) {
            const detail = body && typeof body === 'object' ? (body.message || body.error || body.code) : body;
            const error = cancelError(context, 'Netlify API error (' + status + '): ' + (detail || err.message));
            error.status = status;
            throw error;
        }
        throw err;
    }
};

/**
 * Encode an ID (or a site domain, which Netlify accepts wherever a site ID goes) for a URL path.
 * @param {*} value
 * @returns {string}
 */
const encodeId = (value) => {

    return encodeURIComponent(String(value).trim());
};

/**
 * Read a boolean from a toggle or a mapped variable ("true"/"false").
 * @param {*} value
 * @returns {boolean}
 */
const toBoolean = (value) => {

    return value === true || value === 'true';
};

/**
 * Parse a list typed as comma or newline separated text (or mapped as an array).
 * @param {string|string[]} value
 * @returns {string[]}
 */
const parseList = (value) => {

    if (!value) {
        return [];
    }
    const items = Array.isArray(value) ? value : String(value).split(/[,\n]/);
    return items.map(item => String(item).trim()).filter(Boolean);
};

const getCacheKey = (obj) => {

    return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
};

/**
 * Cache the result of fn() for dynamic inspector sources. The designer fires source calls in
 * concurrent bursts; the lock lets the first call fill the cache for the rest.
 * @param {object} context
 * @param {object} keyParts every input that shapes the result
 * @param {Function} fn
 * @returns {Promise<*>}
 */
const callCached = async (context, keyParts, fn) => {

    const key = 'netlify-' + getCacheKey({ ...keyParts, token: context.auth && context.auth.apiKey });
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const value = await fn();
        await context.staticCache.set(key, value, context.config.listCacheTTL || (2 * 60 * 1000));
        return value;
    } finally {
        lock && await lock.unlock();
    }
};

// Make API Call --------------------------------------------------------------------------

/**
 * Resolve a user supplied endpoint (a path relative to https://api.netlify.com/api/v1, or an
 * absolute URL on api.netlify.com) and refuse anything that would send the account's token
 * somewhere else. The WHATWG URL parser also rejects protocol-relative input (//example.com).
 * @param {object} context
 * @param {string} url
 * @returns {string} absolute URL on the API host
 */
const resolveApiUrl = (context, url) => {

    const value = String(url).trim();
    const isAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//');
    let candidate = value;
    if (!isAbsolute) {
        const path = value.startsWith('/') ? value : '/' + value;
        candidate = path === API_PATH || path.startsWith(API_PATH + '/') || path.startsWith(API_PATH + '?')
            ? path
            : API_PATH + path;
    }

    let parsed;
    try {
        parsed = new URL(candidate, API_ORIGIN);
    } catch (error) {
        throw cancelError(context, 'API Endpoint Path is not a valid URL: ' + value);
    }

    if (parsed.username || parsed.password) {
        throw cancelError(context, 'API Endpoint Path must not contain credentials.');
    }

    if (parsed.origin !== API_ORIGIN) {
        throw cancelError(context, 'API Endpoint Path must target ' + API_ORIGIN + ', got ' + parsed.origin + '.');
    }

    return parsed.toString();
};

/**
 * Parse a textarea JSON input. Empty input means "no body"; an object is passed through.
 * @param {object} context
 * @param {string|object} value
 * @param {string} label
 * @returns {*}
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
        throw cancelError(context, label + ' must be valid JSON.');
    }
};

/**
 * Convert a key-value inspector input into a plain object.
 * The Designer stores the rows as the JSON string of an object ('{"Accept":"application/json"}').
 * A plain object and an array of {key, value} rows (also as a JSON string) are accepted too.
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

// outputType helpers ----------------------------------------------------------------------

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value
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

const sendArrayOutput = async ({
    context,
    outputPortName = 'out',
    outputType = 'array',
    records = []
}) => {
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

// Shared reads ------------------------------------------------------------------------------

const getSite = async (context, siteId) => {

    return request(context, { path: '/sites/' + encodeId(siteId) });
};

/**
 * One page of the forms of a site (GET /sites/{site_id}/forms).
 * @param {object} context
 * @param {string} siteId
 * @returns {Promise<object[]>}
 */
const listForms = async (context, siteId) => {

    const forms = await request(context, { path: '/sites/' + encodeId(siteId) + '/forms' });
    return Array.isArray(forms) ? forms : [];
};

/**
 * One page of verified (or spam) submissions, of one form or of all forms of a site.
 * @param {object} context
 * @param {{ formId?: string, siteId?: string, state?: string, perPage?: number }} options
 * @returns {Promise<object[]>}
 */
const listSubmissions = async (context, { formId, siteId, state, perPage = PAGE_SIZE }) => {

    const path = formId
        ? '/forms/' + encodeId(formId) + '/submissions'
        : '/sites/' + encodeId(siteId) + '/submissions';
    const params = { per_page: perPage };
    if (state) {
        params.state = state;
    }
    const submissions = await request(context, { path, params });
    return Array.isArray(submissions) ? submissions : [];
};

/**
 * One page of the deploys of a site, newest first (GET /sites/{site_id}/deploys).
 * @param {object} context
 * @param {string} siteId
 * @param {object} [params] filters
 * @returns {Promise<object[]>}
 */
const listDeploys = async (context, siteId, params = {}) => {

    const deploys = await request(context, {
        path: '/sites/' + encodeId(siteId) + '/deploys',
        params: { per_page: PAGE_SIZE, ...params }
    });
    return Array.isArray(deploys) ? deploys : [];
};

// Webhook triggers ----------------------------------------------------------------------------

const isAuthenticToken = (received, expected) => {

    if (typeof expected !== 'string' || !expected || typeof received !== 'string') {
        return false;
    }
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * Register an outgoing webhook ("url" hook) of a site for one event (POST /hooks).
 * The site property may hold a site ID or a site domain; the hook is created for the site ID.
 * @param {object} context
 * @param {{ event: string, siteId: string, formId?: string }} options
 * @returns {Promise<{hookId: string, siteId: string, token: string}>}
 */
const registerHook = async (context, { event, siteId, formId }) => {

    if (!siteId) {
        throw cancelError(context, 'Site is required!');
    }
    const site = await getSite(context, siteId);
    const token = crypto.randomBytes(32).toString('hex');
    const webhookUrl = context.getWebhookUrl();
    const separator = webhookUrl.indexOf('?') === -1 ? '?' : '&';
    const data = {
        site_id: site.id,
        type: 'url',
        event,
        data: { url: webhookUrl + separator + WEBHOOK_TOKEN_PARAM + '=' + token }
    };
    if (formId) {
        data.form_id = formId;
    }
    const hook = await request(context, { method: 'POST', path: '/hooks', params: { site_id: site.id }, data });
    return { hookId: hook.id, siteId: site.id, token };
};

const unregisterHook = async (context, hookId) => {

    if (!hookId) {
        return;
    }
    try {
        await request(context, { method: 'DELETE', path: '/hooks/' + encodeId(hookId) });
    } catch (error) {
        // Already gone (deleted in Netlify, or removed after a 410 answer): nothing to clean up.
        if (error.status !== 404) {
            throw error;
        }
    }
};

/**
 * Handle one delivery of an outgoing webhook: check the token, drop repeats, emit the object.
 * Netlify posts the JSON representation of the object of the event (a deploy, a submission).
 * @param {object} context
 * @returns {Promise<*>}
 */
const receiveHook = async (context) => {

    const content = context.messages.webhook.content || {};
    const state = (await context.loadState()) || {};
    const received = (content.query || {})[WEBHOOK_TOKEN_PARAM];
    if (!isAuthenticToken(received, state.token)) {
        await context.log({ step: 'webhook-rejected', reason: 'Missing or invalid token in the webhook URL.' });
        return context.response({ error: 'Forbidden' }, 403);
    }

    const item = content.data;
    if (!item || typeof item !== 'object' || !item.id) {
        return context.response();
    }

    let lock;
    try {
        const cacheKey = 'netlify-hook-' + context.componentId + '-' + item.id + '-' + (item.state || '');
        lock = await context.lock(cacheKey, { ttl: 10000, retryDelay: 500, maxRetryCount: 6 });
        if (!(await context.staticCache.get(cacheKey))) {
            await context.staticCache.set(cacheKey, true, WEBHOOK_DEDUPE_TTL_MS);
            await context.sendJson(item, 'out');
        }
    } finally {
        lock && await lock.unlock();
    }
    return context.response();
};

module.exports = {
    API_ORIGIN,
    API_BASE_URL,
    PAGE_SIZE,
    WEBHOOK_TOKEN_PARAM,
    authHeaders,
    request,
    encodeId,
    toBoolean,
    parseList,
    callCached,
    resolveApiUrl,
    parseJsonInput,
    kvToObject,
    toCsv,
    sendArrayOutput,
    getOutputPortOptions,
    getSite,
    listForms,
    listSubmissions,
    listDeploys,
    isAuthenticToken,
    registerHook,
    unregisterHook,
    receiveHook
};
