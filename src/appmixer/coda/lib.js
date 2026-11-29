'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Coda (Superhuman Docs) REST API v1: https://coda.io/developers/apis/v1
// Coda was renamed Superhuman Docs in 2026. The official OpenAPI spec
// (https://coda.io/apis/v1/openapi.json) names https://docs.superhuman.com/apis/v1 as its server; the old
// https://coda.io/apis/v1 host keeps working. Every request carries the personal API token as a Bearer token.
const API_ORIGIN = 'https://docs.superhuman.com';
const API_BASE_PATH = '/apis/v1';
const API_BASE = API_ORIGIN + API_BASE_PATH;

// Both hosts serve the same API, so MakeApiCall accepts a full URL on either of them.
const ALLOWED_ORIGINS = [API_ORIGIN, 'https://coda.io'];

// One page of the list endpoints. Find components and pickers read one page only.
const PAGE_SIZE = 100;

// Inspector pickers are called in bursts when an inspector opens.
const DEFAULT_LIST_CACHE_TTL = 2 * 60 * 1000;

// Writes are queued by Coda and "generally processed within several seconds"; the write components wait
// for GET /mutationStatus/{requestId} to report completion for at most this long.
const MUTATION_WAIT_MS = 30 * 1000;
const MUTATION_POLL_MS = 2000;

const DEFAULT_PREFIX = 'coda-objects-export';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

const authHeaders = (auth) => {

    const token = String((auth && auth.apiKey) || '').trim();
    return { 'Authorization': 'Bearer ' + token };
};

/**
 * context.httpRequest against the Coda API with the account's token, and a retry on 429
 * (Coda rate limits per user and asks clients to back off and retry).
 * @param {object} context
 * @param {{method?: string, path?: string, url?: string, params?: object, data?: *, headers?: object}} options
 *   path is relative to /apis/v1 (e.g. '/docs'); url is an absolute URL already checked by resolveApiUrl.
 */
const request = async (context, options, { maxRetries = 2 } = {}) => {

    const { path, url, headers = {}, ...rest } = options;
    const target = url || API_BASE + path;

    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
        try {
            return await context.httpRequest({
                method: 'GET',
                ...rest,
                url: target,
                headers: { ...headers, ...authHeaders(context.auth) }
            });
        } catch (err) {
            const status = err.response && err.response.status;
            if (status === 429 && attempt < maxRetries) {
                const responseHeaders = err.response.headers || {};
                const retryAfter = parseInt(responseHeaders['retry-after'], 10);
                const waitMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 3000 * Math.pow(2, attempt);
                await context.log({ step: 'rate-limited', status, attempt, waitMs });
                await sleep(Math.min(waitMs, 20000));
                attempt += 1;
                continue;
            }
            throw err;
        }
    }
};

/**
 * One path segment (a doc ID, a table ID or name, a row ID or name, ...). Names may hold spaces and other
 * characters, so the value is URL-encoded; "." and ".." are refused so user input cannot change the path.
 */
const segment = (context, value, label) => {

    if (value === undefined || value === null || String(value).trim() === '') {
        throw new context.CancelError(label + ' is required!');
    }
    const text = String(value).trim();
    if (text === '.' || text === '..') {
        throw new context.CancelError(label + ' is not valid: "' + text + '".');
    }
    return encodeURIComponent(text);
};

const rowsPath = (context, docId, tableId) => {

    return '/docs/' + segment(context, docId, 'Doc') + '/tables/' + segment(context, tableId, 'Table') + '/rows';
};

const rowPath = (context, docId, tableId, rowId) => {

    return rowsPath(context, docId, tableId) + '/' + segment(context, rowId, 'Row ID');
};

/**
 * Items and the next page token of a list response ({ items, nextPageToken, nextSyncToken }).
 */
const listPage = async (context, path, params = {}) => {

    const { data } = await request(context, { method: 'GET', path, params: { limit: PAGE_SIZE, ...params } });
    return {
        items: (data && Array.isArray(data.items)) ? data.items : [],
        nextPageToken: (data && data.nextPageToken) || null,
        nextSyncToken: (data && data.nextSyncToken) || null
    };
};

/**
 * listPage for inspector sources: cached per account, endpoint and query, behind a lock so a burst of
 * designer calls makes one request.
 */
const listPageCached = async (context, path, params = {}) => {

    const key = 'coda-source-' + hash({ token: context.auth && context.auth.apiKey, path, params });
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const page = await listPage(context, path, params);
        await context.staticCache.set(key, page, context.config.listCacheTTL || DEFAULT_LIST_CACHE_TTL);
        return page;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
};

/**
 * Wait until Coda has applied a queued write (GET /mutationStatus/{requestId}), for at most maxWaitMs.
 * A 404 right after the write means the request is not known yet and counts as "not completed".
 * @returns {Promise<{completed: boolean, warning?: string}>}
 */
const waitForMutation = async (context, requestId, options = {}) => {

    const { maxWaitMs = MUTATION_WAIT_MS, pollMs = MUTATION_POLL_MS } = options;

    if (!requestId) {
        return { completed: false };
    }
    const deadline = Date.now() + maxWaitMs;
    // eslint-disable-next-line no-constant-condition
    while (true) {
        await sleep(pollMs);
        try {
            const { data } = await request(context, {
                method: 'GET',
                path: '/mutationStatus/' + encodeURIComponent(requestId)
            });
            if (data && data.completed) {
                return data.warning ? { completed: true, warning: data.warning } : { completed: true };
            }
        } catch (err) {
            const status = err.response && err.response.status;
            if (status !== 404) {
                throw err;
            }
        }
        if (Date.now() + pollMs > deadline) {
            await context.log({ step: 'mutation not completed in time', requestId, maxWaitMs });
            return { completed: false };
        }
    }
};

/**
 * Normalize a multiselect input (array or string) to an array. Strings are a single value or a
 * comma-separated list (the value of a variable).
 */
const normalizeMultiselectInput = (input, context, fieldName) => {

    if (Array.isArray(input)) {
        return input.map(item => String(item).trim()).filter(item => item.length > 0);
    } else if (typeof input === 'string') {
        return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
    } else {
        throw new context.CancelError(fieldName + ' must be a string or an array');
    }
};

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as the JSON string
 * of an object ('{"Accept":"application/json"}'). A plain object and an array of {key, value} rows (also as
 * a JSON string) are accepted too.
 */
const kvToObject = (value, label = 'The value') => {

    let input = value;
    if (typeof input === 'string') {
        if (!input.trim()) {
            return {};
        }
        try {
            input = JSON.parse(input);
        } catch (error) {
            throw new Error(label + ' must be a JSON object of key-value pairs.');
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
        if (typeof key !== 'string' || !key.trim()) {
            continue;
        }
        result[key.trim()] = val;
    }
    return result;
};

/**
 * Row cells for POST/PUT rows: [{ column, value }] from the "Cells" key-value input, keyed by column ID or
 * column name. Coda parses string values (dates, numbers, currencies) unless disableParsing is set.
 */
const toCells = (context, value) => {

    let object;
    try {
        object = kvToObject(value, 'Cells');
    } catch (err) {
        throw new context.CancelError(err.message);
    }
    return Object.entries(object)
        .filter(([, cell]) => cell !== undefined)
        .map(([column, cell]) => ({ column, value: cell === null ? '' : cell }));
};

/**
 * Query parameters shared by the row readers: the cell value format and column naming.
 */
const rowReadParams = ({ valueFormat, useColumnNames } = {}) => {

    const params = {};
    if (valueFormat) {
        params.valueFormat = valueFormat;
    }
    if (useColumnNames) {
        params.useColumnNames = true;
    }
    return params;
};

/**
 * The "query" parameter of GET rows: <column_id_or_name>:<json value>. A column name (not a c-... ID) must
 * be quoted. The value is a JSON value: numbers, true/false and an already quoted string are sent as typed,
 * anything else is sent as a JSON string.
 */
const rowQuery = (column, value) => {

    const columnText = String(column).trim();
    const columnPart = /^c-[A-Za-z0-9_-]+$/.test(columnText) ? columnText : JSON.stringify(columnText);
    const valueText = value === undefined || value === null ? '' : String(value).trim();
    let valuePart = JSON.stringify(valueText);
    if (/^-?\d+(\.\d+)?$/.test(valueText) || valueText === 'true' || valueText === 'false') {
        valuePart = valueText;
    } else if (/^".*"$/.test(valueText)) {
        try {
            valuePart = JSON.stringify(JSON.parse(valueText));
        } catch (err) {
            valuePart = JSON.stringify(valueText);
        }
    }
    return columnPart + ':' + valuePart;
};

/**
 * Resolve a doc given by ID or by its exact name (used by the triggers, whose properties cannot take
 * variables). The value is tried as an ID first (GET /docs/{docId}); when that is not found, docs whose
 * name matches exactly are looked up (GET /docs?query=).
 * @returns {Promise<string>} the doc ID
 */
const resolveDocId = async (context, value) => {

    const text = String(value || '').trim();
    if (!text) {
        throw new context.CancelError('Doc is required!');
    }
    try {
        const { data } = await request(context, { method: 'GET', path: '/docs/' + segment(context, text, 'Doc') });
        return data.id;
    } catch (err) {
        const status = err.response && err.response.status;
        if (status !== 404 && status !== 400) {
            throw err;
        }
    }
    const { items } = await listPage(context, '/docs', { query: text });
    const matches = items.filter(doc => doc.name === text);
    if (matches.length === 1) {
        return matches[0].id;
    }
    if (matches.length > 1) {
        throw new context.CancelError('More than one doc is named "' + text + '". Use the doc ID instead.');
    }
    throw new context.CancelError('No doc with the ID or name "' + text + '" is accessible to this account.');
};

// outputType helpers ------------------------------------------------------------------------

// One CSV cell per RFC 4180: null/undefined -> empty, objects -> JSON, and a value holding a comma, a double
// quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {
    // An empty result set is ordinary: an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with a different key order
    // or a missing key stays under the right header.
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

module.exports = {

    API_BASE,
    PAGE_SIZE,
    authHeaders,
    request,
    segment,
    rowsPath,
    rowPath,
    listPage,
    listPageCached,
    waitForMutation,
    normalizeMultiselectInput,
    kvToObject,
    toCells,
    rowReadParams,
    rowQuery,
    resolveDocId,
    csvCell,
    toCsv,

    /**
     * Resolve a user supplied endpoint (a path relative to /apis/v1 or an absolute URL) and refuse anything
     * that would send the token somewhere else. "/docs" is read as "/apis/v1/docs". A full URL is accepted on
     * https://docs.superhuman.com and https://coda.io only.
     */
    resolveApiUrl(context, url) {

        const text = String(url).trim();
        const absolute = /^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('//');
        let candidate = text;
        if (!absolute) {
            candidate = text.startsWith('/') ? text : '/' + text;
            if (!/^\/apis\/v1(\/|$|\?)/.test(candidate)) {
                candidate = API_BASE_PATH + candidate;
            }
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

        if (!ALLOWED_ORIGINS.includes(parsed.origin)) {
            throw new context.CancelError('API Endpoint Path must target ' + API_BASE + ', got ' + parsed.origin + '.');
        }

        return parsed.toString();
    },

    /**
     * Parse a textarea JSON input. Empty input means "no body"; an object is passed through.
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
            throw new context.CancelError(label + ' must be valid JSON.');
        }
    },

    async sendArrayOutput({ context, outputPortName = 'out', outputType = 'array', records = [] }) {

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
    },

    getOutputPortOptions(context, outputType, itemSchema, { label, value = 'result' }) {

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
};

// Row triggers ------------------------------------------------------------------------------
// GET rows has no newest-first order (sortBy createdAt/updatedAt is ascending only), so the triggers use the
// sync token the endpoint returns on its last page (nextSyncToken): the first ticks read the whole table once
// as a baseline without emitting, later ticks pass syncToken and get only the rows that changed since.
// Paging is spread over ticks (at most MAX_SYNC_PAGES pages per tick), so a large table never blocks one tick.

const MAX_SYNC_PAGES = 20;

// Rows the triggers remember as emitted, to drop repeats when a sync answer returns a row twice.
const MAX_RECENT = 300;

// A row created through the API or the UI can carry an updatedAt a moment after its createdAt. Updated Row
// ignores rows whose last update is within this window of their creation (that is New Row's event).
const UPDATE_SLACK_MS = 2000;

const later = (a, b) => (!b || (a && a > b)) ? a : b;

/**
 * Read the next pages of a row sync and return the rows that changed since the previous tick.
 * Saves nothing; the caller saves the returned state after emitting.
 * @returns {Promise<{rows: object[], state: object, baseline: boolean}>}
 */
const syncRows = async (context, state) => {

    const { docId: docInput, tableId, valueFormat, useColumnNames } = context.properties;
    const docText = String(docInput || '').trim();
    const sameSource = state && state.docInput === docText && state.tableId === tableId;
    const current = sameSource ? { ...state } : { docInput: docText, tableId };

    if (!current.docId) {
        current.docId = await resolveDocId(context, docText);
    }
    const path = rowsPath(context, current.docId, tableId);
    const baseParams = rowReadParams({ valueFormat, useColumnNames });
    const baseline = !current.syncToken;
    const rows = [];

    for (let pageCount = 0; pageCount < MAX_SYNC_PAGES; pageCount++) {
        const params = { ...baseParams };
        if (current.syncToken) {
            params.syncToken = current.syncToken;
        }
        if (current.pageToken) {
            params.pageToken = current.pageToken;
        }
        let page;
        try {
            page = await listPage(context, path, params);
        } catch (err) {
            const status = err.response && err.response.status;
            if (current.syncToken && (status === 400 || status === 410)) {
                // The sync token is no longer accepted: start a new baseline, emit nothing.
                await context.log({ step: 'sync token rejected, starting a new baseline', status });
                const reset = { docInput: current.docInput, tableId, docId: current.docId };
                return { rows: [], state: reset, baseline: true };
            }
            throw err;
        }
        for (const row of page.items) {
            current.createdFloor = later(row.createdAt, current.createdFloor);
            current.updatedFloor = later(row.updatedAt, current.updatedFloor);
            if (!baseline) {
                rows.push(row);
            }
        }
        if (page.nextPageToken) {
            current.pageToken = page.nextPageToken;
            continue;
        }
        current.pageToken = null;
        current.syncToken = page.nextSyncToken || current.syncToken || null;
        break;
    }
    return { rows, state: current, baseline };
};

/**
 * One tick of New Row ('new') or Updated Row ('updated').
 */
const tickRows = async (context, kind) => {

    const previous = context.state || {};
    const floors = { created: previous.createdFloor, updated: previous.updatedFloor };
    const { rows, state, baseline } = await syncRows(context, previous);
    const recent = Array.isArray(previous.recent) ? previous.recent.slice() : [];
    const seen = new Set(recent);

    if (!baseline) {
        const fresh = [];
        for (const row of rows) {
            if (kind === 'new') {
                if (floors.created && row.createdAt && row.createdAt <= floors.created) continue;
                if (seen.has(row.id)) continue;
                seen.add(row.id);
                recent.push(row.id);
                fresh.push(row);
            } else {
                if (floors.updated && row.updatedAt && row.updatedAt <= floors.updated) continue;
                const edited = Date.parse(row.updatedAt) - Date.parse(row.createdAt);
                if (!(edited > UPDATE_SLACK_MS)) continue;
                const key = row.id + ':' + row.updatedAt;
                if (seen.has(key)) continue;
                seen.add(key);
                recent.push(key);
                fresh.push(row);
            }
        }
        const field = kind === 'new' ? 'createdAt' : 'updatedAt';
        fresh.sort((a, b) => String(a[field]).localeCompare(String(b[field])));
        for (const row of fresh) {
            await context.sendJson(row, 'out');
        }
    }

    await context.saveState({ ...state, recent: recent.slice(-MAX_RECENT) });
};

/**
 * Flow Test Mode for the row triggers: one real row of the configured table, read the way tick() reads
 * rows. Read-only, no state.
 * @returns {Promise<object|null>}
 */
const fetchExampleRow = async (context) => {

    const { docId: docInput, tableId, valueFormat, useColumnNames } = context.properties;
    const docId = await resolveDocId(context, docInput);
    const { items } = await listPage(context, rowsPath(context, docId, tableId), {
        ...rowReadParams({ valueFormat, useColumnNames }),
        limit: 1
    });
    return items.length ? items[0] : null;
};

module.exports.syncRows = syncRows;
module.exports.tickRows = tickRows;
module.exports.fetchExampleRow = fetchExampleRow;
module.exports.UPDATE_SLACK_MS = UPDATE_SLACK_MS;
