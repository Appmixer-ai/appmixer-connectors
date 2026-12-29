'use strict';

const crypto = require('crypto');
const pathModule = require('path');

const API_ORIGIN = 'https://graph.microsoft.com';
const API_BASE_URL = `${API_ORIGIN}/v1.0`;

// Triggers read every page of a plan's tasks (the Planner API has no $orderby, so
// "newest first" cannot be requested). The read is bounded: past this many pages the
// answer is treated as truncated, see listTasksForTrigger().
const MAX_TRIGGER_PAGES = 20;

// Planner stores priority as 0-10; its apps write 1, 3, 5 and 9 for the four labels.
// https://learn.microsoft.com/en-us/graph/api/resources/plannertask
const PRIORITY_VALUES = {
    urgent: 1,
    important: 3,
    medium: 5,
    low: 9
};

// Find components read one page and return at most this many items (the component descriptions say so).
const MAX_FIND_RESULTS = 100;

const DEFAULT_PREFIX = 'microsoft-planner-objects-export';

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

function getCacheKey(obj) {

    return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

const lib = {

    API_ORIGIN,
    API_BASE_URL,
    MAX_TRIGGER_PAGES,
    MAX_FIND_RESULTS,
    PRIORITY_VALUES,

    /**
     * The one place that turns the connected account into request headers.
     * @param {object} context
     * @returns {object}
     */
    authHeaders(context) {

        return { 'Authorization': `Bearer ${context.auth.accessToken}` };
    },

    /**
     * Turn a failed Microsoft Graph request into an Error that carries the Graph error
     * code, message and request-id. Without a Graph error body the original error is
     * returned unchanged.
     * @param {Error} error
     * @returns {Error}
     */
    graphError(error) {

        const graphError = error?.response?.data?.error;
        if (!graphError || !graphError.code) {
            return error;
        }
        const requestId = error.response?.headers?.['request-id'];
        let message = `Microsoft Graph error ${graphError.code}`;
        if (graphError.message) {
            message += `: ${graphError.message}`;
        }
        if (requestId) {
            message += ` (request-id: ${requestId})`;
        }
        const wrapped = new Error(message);
        wrapped.cause = error;
        wrapped.status = error.response?.status;
        return wrapped;
    },

    /**
     * Call Microsoft Graph v1.0.
     * @param {object} context
     * @param {object} options { method, path | url, params, data, headers }
     * @returns {Promise<object>} the httpRequest response
     */
    async request(context, { method = 'GET', path, url, params, data, headers = {} }) {

        try {
            return await context.httpRequest({
                method,
                url: url || `${API_BASE_URL}${path}`,
                params,
                data,
                headers: {
                    ...lib.authHeaders(context),
                    'Accept': 'application/json',
                    ...headers
                }
            });
        } catch (error) {
            throw lib.graphError(error);
        }
    },

    /**
     * One page of a Graph collection (Find components and private List sources read one page).
     * @param {object} context
     * @param {string} path
     * @param {object} [options] { params, headers }
     * @returns {Promise<object[]>}
     */
    async listPage(context, path, { params, headers } = {}) {

        const { data } = await lib.request(context, { path, params, headers });
        return (data && data.value) || [];
    },

    /**
     * One page of a Graph collection for a dynamic inspector source, cached per account,
     * path and query (the designer fires these calls in bursts).
     * @param {object} context
     * @param {string} path
     * @param {object} [options] { params, headers }
     * @returns {Promise<object[]>}
     */
    async listPageCached(context, path, { params, headers } = {}) {

        let lock;
        try {
            const key = getCacheKey({ path, params, token: context.auth.accessToken });
            lock = await context.lock(key);
            const cached = await context.staticCache.get(key);
            if (cached) {
                return cached;
            }
            const items = await lib.listPage(context, path, { params, headers });
            await context.staticCache.set(key, items, context.config.listCacheTTL || (2 * 60 * 1000));
            return items;
        } finally {
            lock?.unlock();
        }
    },

    /**
     * The tasks a trigger watches: the tasks of one plan, or the tasks assigned to the
     * user when no plan is given. Follows @odata.nextLink up to maxPages.
     * @param {object} context
     * @param {string} [planId]
     * @param {object} [options] { maxPages }
     * @returns {Promise<{tasks: object[], truncated: boolean}>}
     */
    async listTasksForTrigger(context, planId, { maxPages = MAX_TRIGGER_PAGES } = {}) {

        let url = planId
            ? `${API_BASE_URL}/planner/plans/${encodeURIComponent(planId)}/tasks`
            : `${API_BASE_URL}/me/planner/tasks`;
        const tasks = [];
        let pages = 0;
        while (url && pages < maxPages) {
            const { data } = await lib.request(context, { url });
            tasks.push(...((data && data.value) || []));
            url = data && data['@odata.nextLink'];
            pages++;
        }
        return { tasks, truncated: Boolean(url) };
    },

    /**
     * Read the current ETag of a Planner resource (PATCH and DELETE need it in If-Match).
     * @param {object} context
     * @param {string} path
     * @returns {Promise<string>}
     */
    async getEtag(context, path) {

        const { data } = await lib.request(context, { path });
        const etag = data && data['@odata.etag'];
        if (!etag) {
            throw new Error(`Microsoft Graph returned no ETag for ${path}.`);
        }
        return etag;
    },

    /**
     * Run a Planner write that needs the resource's current ETag. A 409 or 412 means the
     * resource changed between the read and the write: read the ETag again and retry once,
     * as the Planner docs ask clients to do.
     * @param {object} context
     * @param {string} path
     * @param {function(string): Promise<*>} write receives the ETag
     * @returns {Promise<*>}
     */
    async withEtag(context, path, write) {

        const etag = await lib.getEtag(context, path);
        try {
            return await write(etag);
        } catch (error) {
            if (error.status === 409 || error.status === 412) {
                return write(await lib.getEtag(context, path));
            }
            throw error;
        }
    },

    async patchWithEtag(context, path, data) {

        return lib.withEtag(context, path, etag => lib.request(context, {
            method: 'PATCH',
            path,
            data,
            headers: { 'If-Match': etag }
        }));
    },

    async deleteWithEtag(context, path) {

        return lib.withEtag(context, path, etag => lib.request(context, {
            method: 'DELETE',
            path,
            headers: { 'If-Match': etag }
        }));
    },

    /**
     * Output shape of a plan, bucket or task: the Graph object without its @odata.*
     * annotations, with the ETag as a plain `etag` field.
     * @param {object} entity
     * @returns {object}
     */
    mapEntity(entity) {

        const result = {};
        for (const [key, value] of Object.entries(entity || {})) {
            if (!key.startsWith('@odata.')) {
                result[key] = value;
            }
        }
        result.etag = entity && entity['@odata.etag'];
        return result;
    },

    /**
     * Output shape of a task: mapEntity() plus `assigneeIds`, the user IDs of the
     * assignments map (an open type keyed by user ID).
     * @param {object} task
     * @returns {object}
     */
    mapTask(task) {

        const result = lib.mapEntity(task);
        result.assigneeIds = Object.keys((task && task.assignments) || {});
        return result;
    },

    /**
     * Split a list of IDs typed as text (comma, semicolon, whitespace or newline separated).
     * An array (from a variable) is accepted as well.
     * @param {string|string[]} value
     * @returns {string[]}
     */
    splitIds(value) {

        if (Array.isArray(value)) {
            return value.map(item => String(item).trim()).filter(Boolean);
        }
        if (typeof value !== 'string') {
            return [];
        }
        return value.split(/[\s,;]+/).map(item => item.trim()).filter(Boolean);
    },

    /**
     * Lines of a textarea, trimmed, without empty ones.
     * @param {string} value
     * @returns {string[]}
     */
    splitLines(value) {

        if (typeof value !== 'string') {
            return [];
        }
        return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    },

    /**
     * The plannerAssignments map: users to assign get an assignment object, users to
     * unassign get null (https://learn.microsoft.com/en-us/graph/api/resources/plannerassignments).
     * @param {string|string[]} assign
     * @param {string|string[]} [unassign]
     * @returns {object|undefined} undefined when there is nothing to change
     */
    buildAssignments(assign, unassign) {

        const assignments = {};
        for (const userId of lib.splitIds(unassign)) {
            assignments[userId] = null;
        }
        for (const userId of lib.splitIds(assign)) {
            assignments[userId] = {
                '@odata.type': '#microsoft.graph.plannerAssignment',
                'orderHint': ' !'
            };
        }
        return Object.keys(assignments).length ? assignments : undefined;
    },

    /**
     * Planner priority (0-10) for a priority label.
     * @param {object} context
     * @param {string} label urgent | important | medium | low
     * @returns {number}
     */
    toPriority(context, label) {

        const value = PRIORITY_VALUES[String(label).toLowerCase()];
        if (value === undefined) {
            throw new context.CancelError(`Priority must be one of ${Object.keys(PRIORITY_VALUES).join(', ')}.`);
        }
        return value;
    },

    /**
     * An ISO 8601 UTC timestamp for a date-time input.
     * @param {object} context
     * @param {string} value
     * @param {string} label
     * @returns {string}
     */
    toIsoDate(context, value, label) {

        const date = new Date(value);
        if (Number.isNaN(date.getTime())) {
            throw new context.CancelError(`${label} is not a valid date: ${value}`);
        }
        return date.toISOString();
    },

    /**
     * percentComplete: an integer from 0 to 100.
     * @param {object} context
     * @param {number|string} value
     * @returns {number}
     */
    toPercentComplete(context, value) {

        const number = Number(value);
        if (!Number.isInteger(number) || number < 0 || number > 100) {
            throw new context.CancelError('Percent Complete must be a whole number from 0 to 100.');
        }
        return number;
    },

    /**
     * Property name of a reference in plannerExternalReferences: the URL with the
     * characters OData forbids in open-type property names (% . : @ #) percent-encoded.
     * https://learn.microsoft.com/en-us/graph/api/resources/plannerexternalreferences
     * @param {string} url
     * @returns {string}
     */
    encodeReferenceKey(url) {

        return url
            .replace(/%/g, '%25')
            .replace(/\./g, '%2E')
            .replace(/:/g, '%3A')
            .replace(/@/g, '%40')
            .replace(/#/g, '%23');
    },

    /**
     * Resolve a user supplied endpoint (a path relative to https://graph.microsoft.com/v1.0,
     * a /v1.0/... or /beta/... path, or an absolute URL) and refuse anything that would send
     * the account's token to another origin. Resolving through the WHATWG URL parser also
     * rejects protocol-relative input such as //example.com/x.
     * @param {object} context
     * @param {string} url
     * @returns {string}
     */
    resolveApiUrl(context, url) {

        let candidate;
        if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) {
            candidate = url;
        } else {
            const path = url.startsWith('/') ? url : `/${url}`;
            candidate = /^\/(v1\.0|beta)(\/|\?|$)/.test(path) ? path : `/v1.0${path}`;
        }

        let parsed;
        try {
            parsed = new URL(candidate, API_ORIGIN);
        } catch (error) {
            throw new context.CancelError(`API Endpoint Path is not a valid URL: ${url}`);
        }

        if (parsed.username || parsed.password) {
            throw new context.CancelError('API Endpoint Path must not contain credentials.');
        }

        if (parsed.origin !== API_ORIGIN) {
            throw new context.CancelError(`API Endpoint Path must target ${API_ORIGIN}, got ${parsed.origin}.`);
        }

        return parsed.toString();
    },

    /**
     * Parse a textarea JSON input. Empty input means "no body"; an object is passed through.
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
     * Convert a key-value inspector input into a plain object. The Designer stores the rows
     * as the JSON string of an object ('{"Accept":"application/json"}'); a plain object and an
     * array of {key, value} rows are accepted too.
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
            const buffer = Buffer.from(csvString, 'utf8');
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
    }
};

module.exports = lib;
