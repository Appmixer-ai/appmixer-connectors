'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Every Search Console method is served from this origin: the Sites, Sitemaps and Search Analytics
// resources under /webmasters/v3, URL Inspection under /v1 (see the searchconsole v1 discovery doc).
const API_ORIGIN = 'https://searchconsole.googleapis.com';
const WEBMASTERS_PATH = '/webmasters/v3';

// The API reference shows the legacy host for the /webmasters/v3 resources. MakeApiCall accepts a
// full URL on either host; both are Google API hosts that take the same OAuth token.
const ALLOWED_ORIGINS = [API_ORIGIN, 'https://www.googleapis.com'];

// searchAnalytics.query: rowLimit must be 1..25000.
const MAX_ROW_LIMIT = 25000;

const DEFAULT_PREFIX = 'google-searchconsole-export';

// The dimensions a Search Analytics row can be grouped by, in the request's naming.
const DIMENSIONS = ['date', 'hour', 'query', 'page', 'country', 'device', 'searchAppearance', 'brandedClassification'];

// Output contract of one site (WmxSite).
const SITE_SCHEMA = {
    type: 'object',
    required: ['siteUrl', 'permissionLevel'],
    properties: {
        siteUrl: { type: 'string', title: 'Site URL', example: 'sc-domain:example.com' },
        permissionLevel: { type: 'string', title: 'Permission Level', example: 'siteOwner' }
    }
};

// Output contract of one sitemap (WmxSitemap). errors, warnings and contents[].submitted are int64
// values the API sends as strings.
const SITEMAP_SCHEMA = {
    type: 'object',
    required: ['path'],
    properties: {
        path: { type: 'string', title: 'Path', example: 'https://www.example.com/sitemap.xml' },
        type: { type: 'string', title: 'Type', example: 'sitemap' },
        lastSubmitted: { type: 'string', format: 'date-time', title: 'Last Submitted', example: '2026-11-30T08:15:42.120Z' },
        lastDownloaded: { type: 'string', format: 'date-time', title: 'Last Downloaded', example: '2026-12-01T03:02:11.517Z' },
        isPending: { type: 'boolean', title: 'Is Pending', example: false },
        isSitemapsIndex: { type: 'boolean', title: 'Is Sitemaps Index', example: false },
        errors: { type: 'string', title: 'Errors', example: '0' },
        warnings: { type: 'string', title: 'Warnings', example: '2' },
        contents: {
            type: 'array',
            title: 'Contents',
            items: {
                type: 'object',
                properties: {
                    type: { type: 'string', title: 'Type', example: 'web' },
                    submitted: { type: 'string', title: 'Submitted', example: '128' }
                }
            },
            example: [{ type: 'web', submitted: '128' }]
        }
    }
};

// Output contract of one Search Analytics row. Each requested dimension is copied from keys[] to a
// field of its own name, so a row grouped by query and page has query and page set.
const ROW_SCHEMA = {
    type: 'object',
    required: ['clicks', 'impressions', 'ctr', 'position'],
    properties: {
        date: { type: 'string', title: 'Date', example: '2026-11-30' },
        hour: { type: 'string', title: 'Hour', example: '2026-11-30T14:00:00-08:00' },
        query: { type: 'string', title: 'Query', example: 'appmixer workflow automation' },
        page: { type: 'string', title: 'Page', example: 'https://www.example.com/pricing' },
        country: { type: 'string', title: 'Country', example: 'usa' },
        device: { type: 'string', title: 'Device', example: 'DESKTOP' },
        searchAppearance: { type: 'string', title: 'Search Appearance', example: 'VIDEO' },
        brandedClassification: { type: 'string', title: 'Branded Classification', example: 'NON_BRANDED' },
        keys: {
            type: 'array',
            title: 'Keys',
            items: { type: 'string' },
            example: ['appmixer workflow automation', 'https://www.example.com/pricing']
        },
        clicks: { type: 'number', title: 'Clicks', example: 42 },
        impressions: { type: 'number', title: 'Impressions', example: 1310 },
        ctr: { type: 'number', title: 'CTR', example: 0.0320610687 },
        position: { type: 'number', title: 'Position', example: 7.42 }
    }
};

/**
 * Credential header for every request.
 * @param {object} context
 * @returns {object}
 */
function authHeaders(context) {

    return { 'Authorization': `Bearer ${context.auth.accessToken}` };
}

/**
 * The property URL as one path segment. Search Console takes the whole URL URL-encoded
 * (https%3A%2F%2Fwww.example.com%2F, sc-domain%3Aexample.com).
 * @param {object} context
 * @param {string} siteUrl
 * @returns {string}
 */
function siteSegment(context, siteUrl) {

    if (typeof siteUrl !== 'string' || !siteUrl.trim()) {
        throw new context.CancelError('Site URL is required!');
    }
    return encodeURIComponent(siteUrl.trim());
}

/**
 * Path of a site, relative to the API origin.
 * @param {object} context
 * @param {string} siteUrl
 * @returns {string}
 */
function sitePath(context, siteUrl) {

    return `${WEBMASTERS_PATH}/sites/${siteSegment(context, siteUrl)}`;
}

/**
 * The full URL of a sitemap. A full http(s) URL is used as typed. A path ("/sitemap.xml") is
 * resolved against the property: a URL-prefix property is its own base, a Domain property
 * (sc-domain:example.com) resolves to https://example.com/.
 * @param {object} context
 * @param {string} siteUrl
 * @param {string} feedpath
 * @returns {string}
 */
function resolveFeedpath(context, siteUrl, feedpath) {

    if (typeof feedpath !== 'string' || !feedpath.trim()) {
        throw new context.CancelError('Sitemap URL is required!');
    }
    const value = feedpath.trim();
    if (/^https?:\/\//i.test(value)) {
        return value;
    }
    const site = (siteUrl || '').trim();
    const base = site.toLowerCase().startsWith('sc-domain:')
        ? `https://${site.slice('sc-domain:'.length)}/`
        : site;
    let resolved;
    try {
        resolved = new URL(value, base);
    } catch (error) {
        throw new context.CancelError(`Sitemap URL must be a full URL or a path on the property, got: ${value}`);
    }
    if (!/^https?:$/.test(resolved.protocol)) {
        throw new context.CancelError(`Sitemap URL must be a full URL or a path on the property, got: ${value}`);
    }
    return resolved.toString();
}

/**
 * Path of a sitemap, relative to the API origin.
 * @param {object} context
 * @param {string} siteUrl
 * @param {string} feedpath
 * @returns {string}
 */
function sitemapPath(context, siteUrl, feedpath) {

    const url = resolveFeedpath(context, siteUrl, feedpath);
    return `${sitePath(context, siteUrl)}/sitemaps/${encodeURIComponent(url)}`;
}

/**
 * Call the Search Console API. Returns the response body.
 * @param {object} context
 * @param {{method?: string, path: string, params?: object, data?: *}} options
 * @returns {Promise<*>}
 */
async function request(context, { method = 'GET', path, params, data }) {

    const options = {
        method,
        url: `${API_ORIGIN}${path}`,
        headers: authHeaders(context)
    };
    if (params && Object.keys(params).length) {
        options.params = params;
    }
    if (data !== undefined) {
        options.data = data;
    }
    const response = await context.httpRequest(options);
    return response.data;
}

/**
 * The account's properties. sites.list has no paging: one response holds them all.
 * @param {object} context
 * @returns {Promise<Array<object>>}
 */
async function listSites(context) {

    const data = await request(context, { path: `${WEBMASTERS_PATH}/sites` });
    return data?.siteEntry || [];
}

/**
 * The sitemaps submitted for a property, or the sitemaps of a sitemap index. sitemaps.list has
 * no paging: one response holds them all.
 * @param {object} context
 * @param {string} siteUrl
 * @param {string} [sitemapIndex]
 * @returns {Promise<Array<object>>}
 */
async function listSitemaps(context, siteUrl, sitemapIndex) {

    const params = {};
    if (sitemapIndex) {
        params.sitemapIndex = resolveFeedpath(context, siteUrl, sitemapIndex);
    }
    const data = await request(context, { path: `${sitePath(context, siteUrl)}/sitemaps`, params });
    return data?.sitemap || [];
}

function getCacheKey(obj) {

    return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

/**
 * Run a read for a dynamic inspector source once per key and TTL. The designer fires source
 * calls in bursts; the lock lets the first call fill the cache while the others wait for it.
 * @param {object} context
 * @param {object} keyParts every input that shapes the result
 * @param {function(): Promise<*>} fetch
 * @returns {Promise<*>}
 */
async function callEndpointCached(context, keyParts, fetch) {

    let lock;
    try {
        const key = 'google-searchconsole-source-' + getCacheKey({ ...keyParts, token: context.auth.accessToken });
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const result = await fetch();
        await context.staticCache.set(key, result, context.config?.listCacheTTL || (2 * 60 * 1000));
        return result;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
}

/**
 * A date input as YYYY-MM-DD. The date picker may send a full ISO timestamp; Search Console
 * dates are calendar days in Pacific Time, so only the date part is used.
 * @param {object} context
 * @param {string} value
 * @param {string} label
 * @returns {string}
 */
function toDate(context, value, label) {

    if (!value) {
        throw new context.CancelError(`${label} is required!`);
    }
    const text = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
        return text.slice(0, 10);
    }
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) {
        throw new context.CancelError(`${label} must be a date in YYYY-MM-DD format, got: ${text}`);
    }
    return parsed.toISOString().slice(0, 10);
}

/**
 * A Search Analytics row with each requested dimension copied to a field of its own name.
 * @param {object} row
 * @param {string[]} dimensions
 * @returns {object}
 */
function mapRow(row, dimensions) {

    const record = {};
    const keys = row.keys || [];
    dimensions.forEach((dimension, index) => {
        if (keys[index] !== undefined) {
            record[dimension] = keys[index];
        }
    });
    if (row.keys) {
        record.keys = row.keys;
    }
    record.clicks = row.clicks;
    record.impressions = row.impressions;
    record.ctr = row.ctr;
    record.position = row.position;
    return record;
}

/**
 * Resolve a user supplied endpoint (relative path or absolute URL) against the API origin and
 * refuse anything that would send the account's credential somewhere else. A relative path is
 * appended to https://searchconsole.googleapis.com (/webmasters/v3/sites, /v1/urlInspection/...);
 * an absolute URL must be on that host or on https://www.googleapis.com. Resolving through the
 * WHATWG URL parser and comparing the origin also rejects protocol-relative input
 * such as //example.com/x.
 * @param {object} context
 * @param {string} url
 * @returns {string}
 */
function resolveApiUrl(context, url) {

    const isAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//');
    const candidate = isAbsolute ? url : `${API_ORIGIN}${url.startsWith('/') ? '' : '/'}${url}`;

    let parsed;
    try {
        parsed = new URL(candidate, API_ORIGIN);
    } catch (error) {
        throw new context.CancelError(`API Endpoint Path is not a valid URL: ${url}`);
    }

    if (parsed.username || parsed.password) {
        throw new context.CancelError('API Endpoint Path must not contain credentials.');
    }

    if (!ALLOWED_ORIGINS.includes(parsed.origin)) {
        throw new context.CancelError(`API Endpoint Path must target ${ALLOWED_ORIGINS.join(' or ')}, got ${parsed.origin}.`);
    }

    return parsed.toString();
}

/**
 * Parse a textarea JSON input. Empty input means "no value"; an object is passed through.
 * @param {object} context
 * @param {string|object} value
 * @param {string} label
 * @returns {*}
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
        throw new context.CancelError(`${label} must be valid JSON.`);
    }
}

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows
 * as the JSON string of an object ('{"Accept":"application/json"}'); a plain object and an
 * array of {key, value} rows are accepted too.
 * @param {string|object|Array<{key: string, value: *}>} value
 * @returns {object}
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
 * Normalize multiselect input (array or string) to an array.
 * Strings are treated as single values or comma-separated lists.
 * @param {string|string[]} input
 * @param {object} context
 * @param {string} fieldName
 * @returns {string[]}
 */
function normalizeMultiselectInput(input, context, fieldName) {

    if (Array.isArray(input)) {
        return input;
    } else if (typeof input === 'string') {
        return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
    } else {
        throw new context.CancelError(`${fieldName} must be a string or an array`);
    }
}

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value
// holding a comma, a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {
    // An empty result set is ordinary: an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, so a record with a different key order or a
    // missing key stays under the right header.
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
        const buffer = Buffer.from(toCsv(records), 'utf8');
        const componentName = context.flowDescriptor?.[context.componentId]?.label || context.componentId;
        const fileName = `${context.config?.outputFilePrefix || DEFAULT_PREFIX}-${componentName}.csv`;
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
            label: 'Items Count',
            value: 'count',
            schema: { type: 'integer' }
        }, {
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

module.exports = {
    API_ORIGIN,
    WEBMASTERS_PATH,
    ALLOWED_ORIGINS,
    MAX_ROW_LIMIT,
    DIMENSIONS,
    SITE_SCHEMA,
    SITEMAP_SCHEMA,
    ROW_SCHEMA,
    authHeaders,
    siteSegment,
    sitePath,
    resolveFeedpath,
    sitemapPath,
    request,
    listSites,
    listSitemaps,
    callEndpointCached,
    toDate,
    mapRow,
    resolveApiUrl,
    parseJsonInput,
    kvToObject,
    normalizeMultiselectInput,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv
};
