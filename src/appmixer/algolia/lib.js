'use strict';

const crypto = require('crypto');
const pathModule = require('path');

const DEFAULT_PREFIX = 'algolia-objects-export';

// An Algolia Application ID is letters and digits only (e.g. "LATENCY", "ABC123XYZ9"). It becomes
// part of the request host and the API key is sent to that host, so it is checked as typed before
// any request: "evil.example/x?" must never turn into a host.
const APPLICATION_ID_PATTERN = /^[a-z0-9]+$/i;

// One request of a component reads at most this many records (the maximum hitsPerPage of the
// search and browse endpoints).
const MAX_HITS_PER_PAGE = 1000;

// Waiting for a write task: first inline, with a short backoff (Algolia usually publishes within a
// second), then as a continuation chain (context.setTimeout, at least one minute between polls)
// until the deadline.
const INLINE_WAIT_MS = 20 * 1000;
const CONTINUATION_INTERVAL_MS = 60 * 1000;
const CONTINUATION_DEADLINE_MS = 15 * 60 * 1000;
const WAIT_MARKER = 'algoliaWaitForTask';

const REQUEST_TIMEOUT_MS = 30 * 1000;

/**
 * The Application ID of the account, checked as typed.
 * @param {string} applicationId
 * @returns {string}
 */
function checkApplicationId(applicationId) {

    if (typeof applicationId !== 'string' || !APPLICATION_ID_PATTERN.test(applicationId)) {
        throw new Error('Invalid Algolia Application ID. Enter the Application ID only (letters and digits), '
            + 'as shown in the Algolia dashboard under Account > API Keys.');
    }
    return applicationId;
}

/**
 * The primary host of the application and the fallback hosts the official API clients retry on
 * (https://{appId}.algolia.net, https://{appId}-1|2|3.algolianet.com).
 * @param {string} applicationId
 * @returns {string[]} origins, primary first
 */
function apiOrigins(applicationId) {

    const appId = checkApplicationId(applicationId);
    return [
        `https://${appId}.algolia.net`,
        `https://${appId}-1.algolianet.com`,
        `https://${appId}-2.algolianet.com`,
        `https://${appId}-3.algolianet.com`
    ];
}

function apiOrigin(applicationId) {

    return apiOrigins(applicationId)[0];
}

/**
 * The one place that turns a connected account into request headers.
 * @param {object} auth { applicationId, apiKey }
 */
function authHeaders(auth = {}) {

    return {
        'x-algolia-application-id': auth.applicationId,
        'x-algolia-api-key': auth.apiKey
    };
}

/**
 * Turns an HTTP error of Algolia ({ message, status }) into an Error that names the status and the
 * API's own message, so a 403 (missing ACL) or a 404 (no such record) is readable in the flow log.
 */
function toApiError(err) {

    const response = err && err.response;
    if (!response) {
        return err;
    }
    const body = response.data;
    let detail = '';
    if (body && typeof body === 'object' && body.message) {
        detail = body.message;
    } else if (body) {
        detail = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const error = new Error('Algolia API error ' + response.status + (detail ? ': ' + String(detail).slice(0, 2000) : ''));
    error.response = response;
    return error;
}

/**
 * A request may move to the next host when the host did not answer (network error, timeout) or
 * answered with a server error. A 4xx is the API's answer and is never retried on another host.
 */
function isRetryable(err) {

    const status = err && err.response && err.response.status;
    return !status || status >= 500;
}

/**
 * Calls the Algolia Search API of the connected account. Tries the primary host first and the
 * fallback hosts after it when a host is unreachable or fails with a 5xx.
 * @param {object} context Appmixer context
 * @param {object} options { method, path, params, data, headers }
 * @param {object} [auth] credentials, context.auth by default (auth.js passes the form values)
 * @returns {Promise<object>} the axios-like response
 */
async function apiRequest(context, { method = 'GET', path, params, data, headers } = {}, auth = context.auth) {

    const origins = apiOrigins(auth.applicationId);
    let lastError;
    for (const origin of origins) {
        const options = {
            method,
            url: origin + path,
            headers: { ...(headers || {}), ...authHeaders(auth) },
            timeout: REQUEST_TIMEOUT_MS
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
            if (!isRetryable(err)) {
                throw toApiError(err);
            }
            lastError = err;
        }
    }
    throw toApiError(lastError);
}

/**
 * Path of an index, with the index name encoded.
 */
function indexPath(indexName, suffix = '') {

    return '/1/indexes/' + encodeURIComponent(indexName) + suffix;
}

function getCacheKey(obj) {

    return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

/**
 * GET with a short cache for inspector dropdown sources: the designer calls them in bursts.
 * The key covers the credential, the application, the path and the query.
 */
async function getCached(context, path, params = {}) {

    const key = 'algolia-' + getCacheKey({
        applicationId: context.auth.applicationId,
        apiKey: context.auth.apiKey,
        path,
        params
    });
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

// ---- inputs ----------------------------------------------------------------------------------

/**
 * Parse a textarea JSON input. Empty input means "no value"; an object is passed through (the
 * designer may already have parsed a variable).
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
 * A JSON input that must be an object (a record, a set of attributes, index settings).
 */
function parseJsonObject(context, value, label) {

    const parsed = parseJsonInput(context, value, label);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new context.CancelError(label + ' must be a JSON object, for example {"name": "Blue T-shirt"}.');
    }
    return parsed;
}

/**
 * A comma separated list of attribute names as an array. Empty means undefined.
 */
function toAttributeList(value) {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const list = Array.isArray(value) ? value : String(value).split(',');
    const items = list.map(item => String(item).trim()).filter(item => item.length > 0);
    return items.length ? items : undefined;
}

/**
 * A record as one output item: the object ID and the record itself. Algolia's search decorations
 * (_highlightResult, _snippetResult, _rankingInfo, _distinctSeqID) are dropped.
 */
function toRecordItem(hit = {}) {

    // eslint-disable-next-line no-unused-vars
    const { _highlightResult, _snippetResult, _rankingInfo, _distinctSeqID, ...record } = hit || {};
    return { objectID: record.objectID, record };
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

// ---- waiting for write tasks -----------------------------------------------------------------

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getTaskStatus(context, indexName, taskID) {

    const { data } = await apiRequest(context, {
        path: indexPath(indexName, '/task/' + encodeURIComponent(String(taskID)))
    });
    return data && data.status;
}

/**
 * Polls the task of a write until Algolia reports it published, for at most budgetMs.
 * @returns {Promise<boolean>} true when published
 */
async function waitForTaskInline(context, indexName, taskID, budgetMs = INLINE_WAIT_MS) {

    const start = Date.now();
    let delay = 100;
    for (;;) {
        if (await getTaskStatus(context, indexName, taskID) === 'published') {
            return true;
        }
        const left = budgetMs - (Date.now() - start);
        if (left <= 0) {
            return false;
        }
        await sleep(Math.min(delay, left));
        delay = Math.min(delay * 2, 2000);
    }
}

/**
 * Sends the output of a write component. With wait, the output is sent only after Algolia has
 * published the task (the change is then visible to Get and Search). A task still pending after the
 * inline wait continues as a continuation chain: the component is called again every minute until
 * the task is published or the deadline passes.
 * @param {object} context Appmixer context
 * @param {object} options { indexName, taskID, wait, output, port }
 */
async function sendAfterTask(context, { indexName, taskID, wait, output, port = 'out' }) {

    if (wait && await deferUntilPublished(context, { indexName, taskID, output, port })) {
        return;
    }
    return context.sendJson(output, port);
}

/**
 * Waits inline for the task of a write. When the task is still pending after the inline wait,
 * schedules a continuation that sends the output later (see continueWaitForTask).
 * @param {object} context Appmixer context
 * @param {object} options { indexName, taskID, output, port }
 * @returns {Promise<boolean>} true when the output is deferred to a continuation (do not send it
 * now), false when the task is published (or there is no task to wait for) and the output can be sent
 */
async function deferUntilPublished(context, { indexName, taskID, output, port = 'out' }) {

    if (taskID === undefined || taskID === null) {
        return false;
    }
    // config.taskInlineWaitMs lets an installation (and the unit tests) change the inline budget.
    const budget = Number(context.config && context.config.taskInlineWaitMs) || INLINE_WAIT_MS;
    if (await waitForTaskInline(context, indexName, taskID, budget)) {
        return false;
    }
    await context.setTimeout({
        [WAIT_MARKER]: true,
        indexName,
        taskID,
        output,
        port,
        deadline: Date.now() + CONTINUATION_DEADLINE_MS
    }, CONTINUATION_INTERVAL_MS);
    return true;
}

/**
 * True when the component was called by a continuation scheduled in sendAfterTask.
 */
function isWaitContinuation(context) {

    const timeout = context.messages && context.messages.timeout;
    return !!(timeout && timeout.content && timeout.content[WAIT_MARKER]);
}

/**
 * Handles a continuation scheduled in sendAfterTask: sends the stored output once the task is
 * published, schedules the next poll, or fails after the deadline.
 */
async function continueWaitForTask(context) {

    const { indexName, taskID, output, port, deadline } = context.messages.timeout.content;
    if (await getTaskStatus(context, indexName, taskID) === 'published') {
        return context.sendJson(output, port || 'out');
    }
    if (Date.now() >= deadline) {
        throw new context.CancelError('Algolia did not publish task ' + taskID + ' of index "' + indexName
            + '" within ' + (CONTINUATION_DEADLINE_MS / 60000) + ' minutes.');
    }
    return context.setTimeout(context.messages.timeout.content, CONTINUATION_INTERVAL_MS);
}

// ---- MakeApiCall -----------------------------------------------------------------------------

/**
 * Resolve a user supplied endpoint (relative path or absolute URL) against the application's API
 * host and refuse anything that would send the API key somewhere else.
 * @returns {string} absolute URL on https://{appId}.algolia.net
 */
function resolveApiUrl(context, url) {

    // Normalized by the URL parser (the host is lower-cased), so it compares with parsed.origin.
    const origin = new URL(apiOrigin(context.auth.applicationId)).origin;
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
        ? url
        : (url.startsWith('/') ? '' : '/') + url;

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
    MAX_HITS_PER_PAGE,
    INLINE_WAIT_MS,
    CONTINUATION_INTERVAL_MS,
    CONTINUATION_DEADLINE_MS,
    checkApplicationId,
    apiOrigins,
    apiOrigin,
    authHeaders,
    toApiError,
    apiRequest,
    indexPath,
    getCached,
    parseJsonInput,
    parseJsonObject,
    toAttributeList,
    toRecordItem,
    normalizeMultiselectInput,
    getTaskStatus,
    waitForTaskInline,
    sendAfterTask,
    deferUntilPublished,
    isWaitContinuation,
    continueWaitForTask,
    resolveApiUrl,
    kvToObject,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv
};
