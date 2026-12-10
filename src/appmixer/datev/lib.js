'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// DATEV runs every Online API in two environments. Sandbox credentials work only in the sandbox
// and production credentials only in production, so the environment is part of the service
// configuration (next to clientId / clientSecret), never a user input.
// https://developer.datev.de/en/guides/authentication
const ENVIRONMENTS = {
    production: {
        authorizeUrl: 'https://login.datev.de/openid/authorize',
        tokenUrl: 'https://api.datev.de/token',
        userinfoUrl: 'https://api.datev.de/userinfo',
        platform: 'platform'
    },
    sandbox: {
        authorizeUrl: 'https://login.datev.de/openidsandbox/authorize',
        tokenUrl: 'https://sandbox-api.datev.de/token',
        userinfoUrl: 'https://sandbox-api.datev.de/userinfo',
        platform: 'platform-sandbox'
    }
};

// The Online APIs the connector calls: https://<host>/<platform>/v<n>
const APIS = {
    clients: { host: 'accounting-clients.api.datev.de', version: 'v2' },
    documents: { host: 'accounting-documents.api.datev.de', version: 'v2' },
    extf: { host: 'accounting-extf-files.api.datev.de', version: 'v3' },
    exchange: { host: 'accounting-data-exchange.api.datev.de', version: 'v1' }
};

// Patterns of the clientId path parameter in the accounting:dataexchange OpenAPI document:
// ^(?<consultant>[1-9]\d{3,6})-(?<client>[1-9]\d{0,4})$
const CONSULTANT_NUMBER_PATTERN = /^[1-9]\d{3,6}$/;
const CLIENT_NUMBER_PATTERN = /^[1-9]\d{0,4}$/;

// Appmixer does not schedule a continuation sooner than one minute (06-component-behavior.md).
const POLL_INTERVAL_MS = 60 * 1000;

const DEFAULT_PREFIX = 'datev-objects-export';

const cancelError = (context, message) => {

    return context && context.CancelError ? new context.CancelError(message) : new Error(message);
};

/**
 * The environment settings of the service configuration. Empty means production; any other value
 * than "sandbox" or "production" is refused instead of guessed.
 * @param {object} context
 * @returns {{ name: string, authorizeUrl: string, tokenUrl: string, userinfoUrl: string, platform: string }}
 */
const environment = (context) => {

    const raw = context && context.config && context.config.environment;
    const name = raw === undefined || raw === null || raw === '' ? 'production' : String(raw).trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(ENVIRONMENTS, name)) {
        throw new Error('The DATEV service configuration has an unknown environment "' + raw
            + '". Use "sandbox" or "production".');
    }
    return { name, ...ENVIRONMENTS[name] };
};

/**
 * The consultant and client number of the connected account (auth.js "pre" fields). Checked as
 * stored, every time: they become part of request paths and of the client-id scope.
 * @param {object} context component context (context.auth) or auth context
 * @returns {{ consultantNumber: string, clientNumber: string, clientId: string }}
 */
const clientIdentity = (context) => {

    const source = context.auth || context;
    const consultantNumber = source.consultantNumber;
    const clientNumber = source.clientNumber;
    if (typeof consultantNumber !== 'string' || !CONSULTANT_NUMBER_PATTERN.test(consultantNumber)) {
        throw cancelError(context, 'The consultant number (Beraternummer) of the DATEV account must have 4 to 7 digits '
            + 'and must not start with 0. Reconnect the account with a valid consultant number.');
    }
    if (typeof clientNumber !== 'string' || !CLIENT_NUMBER_PATTERN.test(clientNumber)) {
        throw cancelError(context, 'The client number (Mandantennummer) of the DATEV account must have 1 to 5 digits '
            + 'and must not start with 0. Reconnect the account with a valid client number.');
    }
    return { consultantNumber, clientNumber, clientId: consultantNumber + '-' + clientNumber };
};

/**
 * The base URL of one of the Online APIs in the configured environment.
 * @param {object} context
 * @param {'clients'|'documents'|'extf'|'exchange'} api
 * @returns {string}
 */
const apiBase = (context, api) => {

    const { host, version } = APIS[api];
    return 'https://' + host + '/' + environment(context).platform + '/' + version;
};

/**
 * The client ID of the DATEV app (sent as X-DATEV-Client-Id).
 * @param {object} context
 * @returns {string|undefined}
 */
const appClientId = (context) => {

    return (context.auth && context.auth.clientId) || context.clientId || (context.config && context.config.clientId);
};

/**
 * Headers of every Online API call: the access token and the client ID of the app, which every
 * DATEV OpenAPI document declares as the X-DATEV-Client-Id security scheme.
 * @param {object} context
 * @returns {object}
 */
const authHeaders = (context) => {

    const accessToken = (context.auth && context.auth.accessToken) || context.accessToken;
    const headers = { 'Authorization': 'Bearer ' + accessToken };
    const clientId = appClientId(context);
    if (clientId) {
        headers['X-DATEV-Client-Id'] = clientId;
    }
    return headers;
};

/**
 * DATEV answers errors as RFC 7807 problem details ({ type, title, detail }), as OAuth errors
 * ({ error, error_description, error_uri }) or with a plain message. The help URL DATEV sends
 * with a 4xx is kept: DATEV wants it shown to the user.
 * @param {object} err
 * @returns {string|null}
 */
const errorDetail = (err) => {

    let body = err && err.response && err.response.data;
    if (Buffer.isBuffer(body) || body instanceof ArrayBuffer) {
        body = Buffer.from(body).toString('utf8');
    }
    if (typeof body === 'string') {
        const text = body.trim();
        if (!text) {
            return null;
        }
        try {
            body = JSON.parse(text);
        } catch (e) {
            return text.slice(0, 500);
        }
    }
    if (!body || typeof body !== 'object') {
        return null;
    }
    const parts = [body.title, body.detail, body.error, body.error_description, body.message]
        .filter(part => typeof part === 'string' && part.trim());
    const help = [body.type, body.error_uri, body.more_information]
        .find(url => typeof url === 'string' && /^https?:\/\//.test(url));
    const text = parts.join(': ');
    if (!text && !help) {
        return null;
    }
    return (text || 'Error') + (help ? ' (help: ' + help + ')' : '');
};

// Status codes a retry cannot fix. 401 stays an ordinary error so the engine refreshes the token;
// 429 and 5xx stay retryable.
const PERMANENT_STATUS_MESSAGES = {
    400: 'DATEV rejected the request',
    403: 'DATEV denied access. The connected user needs the permission for this data service of the client, '
        + 'and the data service has to be ordered and activated at DATEV',
    404: 'Not found in DATEV',
    405: 'DATEV does not allow this method here',
    406: 'DATEV cannot answer in the requested format',
    409: 'DATEV reports a conflict',
    413: 'The file is too large for DATEV',
    415: 'DATEV does not accept this content type'
};

/**
 * Parse an application/x-ndjson answer of accounting:dataexchange. A one-line answer may already
 * arrive parsed by the HTTP client; a line holding a JSON array is flattened.
 * @param {*} data
 * @returns {Array}
 */
const parseNdjson = (data) => {

    if (data === undefined || data === null || data === '') {
        return [];
    }
    if (Buffer.isBuffer(data) || data instanceof ArrayBuffer) {
        return parseNdjson(Buffer.from(data).toString('utf8'));
    }
    if (typeof data !== 'string') {
        return Array.isArray(data) ? data : [data];
    }
    const items = [];
    for (const line of data.split(/\r?\n/)) {
        const text = line.trim();
        if (!text) {
            continue;
        }
        const value = JSON.parse(text);
        if (Array.isArray(value)) {
            items.push(...value);
        } else {
            items.push(value);
        }
    }
    return items;
};

/**
 * "20230101" (a fiscal year ID) → "2023-01-01".
 * @param {number|string} fiscalYearId
 * @returns {string|null}
 */
const fiscalYearIdToDate = (fiscalYearId) => {

    const text = String(fiscalYearId);
    return /^\d{8}$/.test(text) ? text.slice(0, 4) + '-' + text.slice(4, 6) + '-' + text.slice(6, 8) : null;
};

/**
 * A fiscal year ID input as the API expects it (yyyymmdd).
 * @param {object} context
 * @param {*} value
 * @returns {string}
 */
const fiscalYearIdInput = (context, value) => {

    const text = value === undefined || value === null ? '' : String(value).trim();
    if (!text) {
        throw new context.CancelError('Fiscal Year is required!');
    }
    if (!/^\d{8}$/.test(text)) {
        throw new context.CancelError('Fiscal Year must be the fiscal year ID in the form yyyymmdd, for example 20230101.');
    }
    return text;
};

module.exports = {

    ENVIRONMENTS,
    APIS,
    CONSULTANT_NUMBER_PATTERN,
    CLIENT_NUMBER_PATTERN,
    POLL_INTERVAL_MS,
    environment,
    clientIdentity,
    apiBase,
    appClientId,
    authHeaders,
    errorDetail,
    parseNdjson,
    fiscalYearIdToDate,
    fiscalYearIdInput,

    /**
     * Call a DATEV Online API with the connected account.
     * Errors a retry cannot fix become a CancelError carrying DATEV's own message and help URL.
     * @param {object} context
     * @param {object} options { api, path, url, method, params, data, headers, responseType, maxBodyLength }
     * @returns {Promise<object>} the response
     */
    async apiRequest(context, {
        api, path = '', url, method = 'GET', params, data, headers = {}, responseType, maxBodyLength
    } = {}) {

        const options = {
            method,
            url: url || (apiBase(context, api) + path),
            headers: { 'Accept': 'application/json', ...headers, ...authHeaders(context) }
        };
        if (params && Object.keys(params).length) {
            options.params = params;
        }
        if (data !== undefined) {
            options.data = data;
        }
        if (responseType) {
            options.responseType = responseType;
        }
        if (maxBodyLength) {
            options.maxBodyLength = maxBodyLength;
            options.maxContentLength = maxBodyLength;
        }
        try {
            return await context.httpRequest(options);
        } catch (err) {
            const status = err && err.response && err.response.status;
            const prefix = PERMANENT_STATUS_MESSAGES[status];
            if (prefix) {
                const detail = errorDetail(err);
                const error = cancelError(context, prefix + ' (' + status + ')' + (detail ? ': ' + detail : '.'));
                error.status = status;
                throw error;
            }
            throw err;
        }
    },

    /**
     * GET an accounting:dataexchange resource of the connected client and parse its NDJSON answer.
     * @param {object} context
     * @param {string} path relative to /clients/{clientId}
     * @param {object} [params]
     * @returns {Promise<Array>}
     */
    async exchangeRequest(context, path, params) {

        const { clientId } = clientIdentity(context);
        const { data } = await module.exports.apiRequest(context, {
            api: 'exchange',
            path: '/clients/' + clientId + path,
            params,
            headers: { 'Accept': 'application/x-ndjson, application/json' },
            responseType: 'text'
        });
        return parseNdjson(data);
    },

    /**
     * A request for a dynamic inspector source, cached per account, environment and request:
     * the designer fires these calls in bursts whenever an inspector opens.
     * @param {object} context
     * @param {string} cacheName
     * @param {function(): Promise<*>} fetch
     * @returns {Promise<*>}
     */
    async cached(context, cacheName, fetch) {

        const { clientId } = clientIdentity(context);
        const key = 'datev-' + crypto.createHash('sha256')
            .update(JSON.stringify({
                cacheName,
                clientId,
                environment: environment(context).name,
                token: context.auth.accessToken
            }))
            .digest('hex');
        let lock;
        try {
            lock = await context.lock(key);
            const cachedValue = await context.staticCache.get(key);
            if (cachedValue) {
                return cachedValue;
            }
            const value = await fetch();
            await context.staticCache.set(key, value, context.config.listCacheTTL || (2 * 60 * 1000));
            return value;
        } finally {
            if (lock) {
                await lock.unlock();
            }
        }
    },

    /**
     * Resolve a MakeApiCall endpoint and refuse anything that would send the access token outside
     * the DATEV Online APIs the connector uses. Accepted:
     * - a path "/<api name>/v<n>/...", for example /accounting-clients/v2/clients/{clientId},
     *   sent to that API in the configured environment (platform or platform-sandbox)
     * - a full URL on one of these API hosts, for example
     *   https://accounting-clients.api.datev.de/platform-sandbox/v2/clients/455148-1
     * "{clientId}" is replaced with the client ID of the connected account.
     * @param {object} context
     * @param {string} url
     * @returns {string}
     */
    resolveApiUrl(context, url) {

        let value = String(url).trim();
        if (value.includes('{clientId}')) {
            value = value.split('{clientId}').join(clientIdentity(context).clientId);
        }
        const allowedOrigins = Object.values(APIS).map(({ host }) => 'https://' + host);
        const isAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//');

        let candidate = value;
        if (!isAbsolute) {
            const path = value.startsWith('/') ? value : '/' + value;
            const match = /^\/([a-z0-9-]+)(\/.*)?$/i.exec(path);
            const host = match ? match[1].toLowerCase() + '.api.datev.de' : null;
            if (!host || !allowedOrigins.includes('https://' + host)) {
                throw new context.CancelError('API Endpoint Path must start with the API name ('
                    + Object.values(APIS).map(api => '/' + api.host.split('.')[0]).join(', ')
                    + ') or be a full URL on one of these API hosts.');
            }
            candidate = 'https://' + host + '/' + environment(context).platform + (match[2] || '');
        }

        let parsed;
        try {
            parsed = new URL(candidate);
        } catch (error) {
            throw new context.CancelError('API Endpoint Path is not a valid URL: ' + url);
        }
        if (parsed.username || parsed.password) {
            throw new context.CancelError('API Endpoint Path must not contain credentials.');
        }
        if (!allowedOrigins.includes(parsed.origin)) {
            throw new context.CancelError('API Endpoint Path must target one of ' + allowedOrigins.join(', ')
                + ', got ' + parsed.origin + '.');
        }
        return parsed.toString();
    },

    /**
     * Parse a textarea JSON input. Empty input means "no value"; an object is passed through.
     * @param {object} context
     * @param {string|object} value
     * @param {string} label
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
            throw new context.CancelError(label + ' must be valid JSON.');
        }
    },

    /**
     * Convert a key-value inspector input into a plain object. The Designer stores the rows as
     * the JSON string of an object; a plain object and an array of {key, value} rows are
     * accepted too, for values mapped from a variable.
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
            const fileName = (context.config.outputFilePrefix || DEFAULT_PREFIX) + '-' + componentName + '.csv';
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
