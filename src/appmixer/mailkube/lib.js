'use strict';

const pathModule = require('path');

// https://docs.mailkube.com/api-reference/overview
const API_ORIGIN = 'https://api.mailkube.com';
const API_BASE_URL = `${API_ORIGIN}/mta/v1`;

const DEFAULT_PREFIX = 'mailkube-objects-export';

// bundle.json is not deployed with the connector, so the version lives here too;
// a unit test keeps the two equal.
const VERSION = '1.0.0';

// The API refuses a request without a User-Agent (400 missing_user_agent) or with a
// browser one (403 browser_not_allowed). An installation can replace this one with the
// `userAgent` key of the connector's service configuration.
const DEFAULT_USER_AGENT = `appmixer-mailkube/${VERSION}`;

// A 429 is retried after Retry-After (capped), or after 1, 2, 4 s when the header is missing.
// https://docs.mailkube.com/api-reference/rate-limits
const MAX_RETRIES = 3;
const MAX_RETRY_DELAY_MS = 30000;

// The largest message any Mailkube plan accepts, attachments included.
// https://docs.mailkube.com/docs/sending-your-first-email
const MAX_ATTACHMENTS_BYTES = 25 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const retryDelay = (response, attempt) => {

    const retryAfter = Number(response.headers?.['retry-after']);
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
        return Math.min(retryAfter * 1000, MAX_RETRY_DELAY_MS);
    }
    return Math.min(1000 * Math.pow(2, attempt), MAX_RETRY_DELAY_MS);
};

// auth.js callbacks may run without context.CancelError.
const cancelError = (context, message) => {

    return context.CancelError ? new context.CancelError(message) : new Error(message);
};

/**
 * The error envelope is { name, message, statusCode }, with the request ID in X-Request-Id.
 * @param {object} response axios response of the failed request
 * @param {Error} error the error context.httpRequest threw
 * @returns {{ code: string|undefined, message: string }}
 */
const describeError = (response, error) => {

    let body = response.data;
    if (Buffer.isBuffer(body)) {
        body = body.toString('utf8');
    }
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch (err) {
            // Not JSON (a proxy's HTML page): keep the text.
        }
    }
    const code = body && typeof body === 'object' && typeof body.name === 'string' ? body.name : undefined;
    const detail = (body && typeof body === 'object' ? body.message : body) || error.message;
    const requestId = response.headers?.['x-request-id'];
    const message = `Mailkube API error (${response.status}${code ? ' ' + code : ''}): ${detail}`
        + (requestId ? ` Request ID: ${requestId}.` : '');
    return { code, message };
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

const userAgent = (context) => {

    const configured = typeof context.config?.userAgent === 'string' ? context.config.userAgent.trim() : '';
    // A value that could split the header is never sent.
    return configured && !/[\r\n]/.test(configured) ? configured : DEFAULT_USER_AGENT;
};

const authHeaders = (context) => {

    const apiKey = context.auth?.apiKey || context.apiKey;
    return {
        'Authorization': `Bearer ${apiKey}`,
        'User-Agent': userAgent(context)
    };
};

module.exports = {

    API_ORIGIN,
    API_BASE_URL,
    VERSION,
    DEFAULT_USER_AGENT,

    /**
     * The User-Agent every request carries: the service configuration's `userAgent`,
     * or appmixer-mailkube/<version>.
     * @param {object} context Appmixer component or auth context
     * @returns {string}
     */
    userAgent,

    /**
     * The one place that turns a connected account into request headers. Components
     * read the key from context.auth, auth.js callbacks from context.apiKey.
     * @param {object} context Appmixer component or auth context
     * @returns {object}
     */
    authHeaders,

    /**
     * The only caller of context.httpRequest. A 429 is retried after Retry-After. Other
     * client errors cannot be fixed by retrying, so they become CancelError, except 409
     * concurrent_idempotent_requests, which a retry resolves. 5xx and the last 429 are
     * thrown as plain errors, which the engine retries.
     * @param {object} context Appmixer component or auth context
     * @param {object} options { method, path (under /mta/v1) or url (absolute), params, data, headers }
     * @returns {Promise<object>} the response
     */
    async request(context, { method = 'GET', path, url, params, data, headers = {} }) {

        const options = {
            method,
            url: url || `${API_BASE_URL}${path}`,
            headers: { ...headers, ...authHeaders(context) }
        };
        if (params && Object.keys(params).length) {
            options.params = params;
        }
        if (data !== undefined) {
            options.data = data;
            // Attachments travel base64-encoded in the JSON body: lift axios's size caps.
            options.maxBodyLength = Infinity;
            options.maxContentLength = Infinity;
        }

        const send = async (attempt) => {
            try {
                return await context.httpRequest(options);
            } catch (error) {
                const response = error?.response;
                if (!response) {
                    throw error;
                }
                const status = response.status;
                if (status === 429 && attempt < MAX_RETRIES) {
                    await sleep(retryDelay(response, attempt));
                    return send(attempt + 1);
                }
                const { code, message } = describeError(response, error);
                const failure = status >= 400 && status < 500 && status !== 429
                    && code !== 'concurrent_idempotent_requests'
                    ? cancelError(context, message)
                    : new Error(message);
                failure.status = status;
                failure.code = code;
                throw failure;
            }
        };
        return send(0);
    },

    /**
     * Resolve a user supplied endpoint (relative path or absolute URL) against the
     * Mailkube API base and refuse anything that would send the account's API key
     * somewhere else. Uses the WHATWG URL parser, so protocol-relative input such as
     * '//example.com/x' is rejected as a foreign origin.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string} url relative path (e.g. '/scheduled-emails') or absolute URL on the API host
     * @returns {string} absolute URL on the API host
     */
    resolveApiUrl(context, url) {

        const isAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//');
        const candidate = isAbsolute ? url : `${API_BASE_URL}/${url.replace(/^\/+/, '')}`;

        let parsed;
        try {
            parsed = new URL(candidate, API_BASE_URL);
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
     * Parse a textarea JSON input. Empty input means "nothing"; an object is
     * passed through (the designer may already have parsed a variable).
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string|object} value raw input
     * @param {string} label human readable input name for the error message
     * @returns {*}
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
     * Convert a key-value inspector input into a plain object.
     * The Designer stores the rows as the JSON string of an object
     * ('{"Accept":"application/json"}'). A plain object and an array of
     * {key, value} rows (also as a JSON string) are accepted too.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string|object|Array<{key: string, value: *}>} value
     * @param {string} label human readable input name for the error message
     * @returns {object}
     */
    kvToObject(context, value, label) {

        let input = value;
        if (typeof input === 'string') {
            if (!input.trim()) {
                return {};
            }
            try {
                input = JSON.parse(input);
            } catch (error) {
                throw new context.CancelError(`${label} must be a JSON object of key-value pairs.`);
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

    /**
     * The API takes one address per string. An array passes through; a string is split on
     * commas and line breaks outside double quotes, so "Doe, Jane" <jane@example.com> stays whole.
     * @param {string|string[]} value
     * @returns {string[]}
     */
    addressList(value) {

        if (Array.isArray(value)) {
            return value.map(address => String(address).trim()).filter(Boolean);
        }
        if (typeof value !== 'string') {
            return [];
        }
        const addresses = [''];
        let quoted = false;
        for (let i = 0; i < value.length; i++) {
            const char = value[i];
            if (quoted && char === '\\') {
                addresses[addresses.length - 1] += value.slice(i, i + 2);
                i++;
            } else if (!quoted && /[,\r\n]/.test(char)) {
                addresses.push('');
            } else {
                quoted = char === '"' ? !quoted : quoted;
                addresses[addresses.length - 1] += char;
            }
        }
        return addresses.map(address => address.trim()).filter(Boolean);
    },

    /**
     * The API refuses an offset-less date-time: send the instant in UTC.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string|number} value a date-time, or a timestamp in milliseconds
     * @param {string} label human readable input name for the error message
     * @returns {string} ISO 8601 in UTC
     */
    isoInstant(context, value, label) {

        const date = new Date(value);
        if (Number.isNaN(date.getTime())) {
            throw new context.CancelError(`${label} must be a valid date and time.`);
        }
        return date.toISOString();
    },

    /**
     * Read the files of the Attachments input ({ ADD: [{ fileId }] }) into the API's
     * { filename, content (base64), content_type } entries. The sizes are checked before any
     * file is loaded. content_type is sent only when known: the API refuses a blank one.
     * @param {object} context Appmixer component context
     * @param {object} attachments the Attachments input
     * @returns {Promise<object[]|undefined>}
     */
    async attachmentList(context, attachments) {

        const fileIds = (attachments?.ADD || []).map(row => row?.fileId).filter(Boolean);
        if (!fileIds.length) {
            return undefined;
        }
        const files = await Promise.all(fileIds.map(fileId => context.getFileInfo(fileId)));
        const total = files.reduce((sum, file) => sum + (Number(file.length) || 0), 0);
        if (total > MAX_ATTACHMENTS_BYTES) {
            throw new context.CancelError(`The attachments total ${total} bytes. Mailkube accepts messages up to 25 MB, attachments included.`);
        }
        return Promise.all(fileIds.map(async (fileId, index) => {
            const content = await context.loadFile(fileId);
            const attachment = { filename: files[index].filename, content: Buffer.from(content).toString('base64') };
            if (files[index].contentType) {
                attachment.content_type = files[index].contentType;
            }
            return attachment;
        }));
    },

    /**
     * Remove undefined, null, empty-string, empty-array and empty-object values, so an
     * optional input left empty is not sent.
     * @param {object} obj
     * @returns {object}
     */
    compact(obj) {

        const isEmpty = value => value === undefined || value === null || value === ''
            || (Array.isArray(value) && !value.length)
            || (value.constructor === Object && !Object.keys(value).length);
        return Object.fromEntries(Object.entries(obj).filter(([, value]) => !isEmpty(value)));
    },

    /**
     * A scheduled email ID as a path segment. The API's IDs are UUIDs; anything else is
     * refused before it reaches the path.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string} id
     * @returns {string}
     */
    emailIdSegment(context, id) {

        const value = String(id).trim();
        if (!UUID.test(value)) {
            throw new context.CancelError(`Scheduled Email ID must be the UUID Send Email returned, got "${value}".`);
        }
        return value;
    },

    /**
     * A batch ID as a path segment: 1 to 64 characters. The API's route cannot match one
     * holding "/", and "." or ".." would change the path, so those are refused.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string} batchId
     * @returns {string} the encoded segment
     */
    batchIdSegment(context, batchId) {

        const value = String(batchId);
        if (value.length > 64 || value.includes('/') || value === '.' || value === '..') {
            throw new context.CancelError('Batch ID must be 1 to 64 characters, without "/", and not "." or "..".');
        }
        return encodeURIComponent(value);
    },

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
