'use strict';

const crypto = require('crypto');
const pathModule = require('path');

const API_ORIGIN = 'https://api.atlassian.com';
// Atlassian cloud ids are UUIDs. The id goes into every request path, so it is
// checked before any URL is built from it.
const CLOUD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_PREFIX = 'confluence-objects-export';
const MAX_RETRIES = 2;
const MAX_RETRY_DELAY_MS = 10000;

// `_links⟧ is read with bracket notation: the repository lint forbids dangling underscores.
const links = (obj) => (obj && obj['_links']) || {};

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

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

const escapeHtml = (text) => String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

module.exports = {

    API_ORIGIN,

    links,

    /**
     * Pick the Confluence site to connect: the one the user named, or the first site
     * the token can reach with Confluence scopes. The typed site name is only compared
     * with the URLs Atlassian returns; it never becomes part of a request URL.
     */
    pickSite(resources, requestedSite) {

        const sites = (Array.isArray(resources) ? resources : [])
            .filter(site => (site.scopes || []).some(scope => scope.includes('confluence')));
        if (!sites.length) {
            throw new Error('The authorized Atlassian account has no Confluence site this app can access.');
        }
        if (!requestedSite || !String(requestedSite).trim()) {
            return sites[0];
        }

        let host = String(requestedSite).trim().toLowerCase()
            .replace(/^https?:\/\//, '')
            .split('/')[0];
        if (!host.includes('.')) {
            host += '.atlassian.net';
        }
        const site = sites.find(candidate => {
            try {
                return new URL(candidate.url).hostname.toLowerCase() === host;
            } catch (err) {
                return false;
            }
        });
        if (!site) {
            throw new Error(`Confluence site "${requestedSite}" not found. Available sites: ${sites.map(s => s.url).join(', ')}`);
        }
        return site;
    },

    /**
     * The cloud id of the Confluence site the account was connected to (auth.js
     * requestProfileInfo), checked before it becomes part of a URL.
     */
    cloudId(context) {

        const id = context.profileInfo && context.profileInfo.cloudId;
        if (typeof id !== 'string' || !CLOUD_ID_PATTERN.test(id)) {
            throw new context.CancelError('The connected Confluence account has no valid site (cloud id). Reconnect the account.');
        }
        return id;
    },

    /** https://api.atlassian.com/ex/confluence/{cloudId}: every OAuth 2.0 (3LO) call goes through it. */
    siteBase(context) {

        return `${API_ORIGIN}/ex/confluence/${this.cloudId(context)}`;
    },

    /** REST API v2 URL, e.g. v2Url(context, '/pages'). */
    v2Url(context, path) {

        return `${this.siteBase(context)}/wiki/api/v2${path}`;
    },

    /** REST API v1 URL (labels, attachments and CQL search are only there), e.g. v1Url(context, '/search'). */
    v1Url(context, path) {

        return `${this.siteBase(context)}/wiki/rest/api${path}`;
    },

    authHeaders(context) {

        return { 'Authorization': `Bearer ${context.auth.accessToken}` };
    },

    /**
     * The one HTTP client of the connector: adds the credential and retries a 429
     * after the Retry-After delay (at most MAX_RETRIES times, never longer than
     * MAX_RETRY_DELAY_MS per wait).
     */
    async request(context, options, attempt = 0) {

        try {
            return await context.httpRequest({
                ...options,
                headers: {
                    'Accept': 'application/json',
                    ...(options.headers || {}),
                    ...this.authHeaders(context)
                }
            });
        } catch (err) {
            if (this.errorStatus(err) === 429 && attempt < MAX_RETRIES) {
                const headers = (err.response && err.response.headers) || {};
                const retryAfter = Number(headers['retry-after']);
                const delay = Number.isFinite(retryAfter) && retryAfter > 0
                    ? retryAfter * 1000
                    : 2000 * (attempt + 1);
                await sleep(Math.min(delay, MAX_RETRY_DELAY_MS));
                return this.request(context, options, attempt + 1);
            }
            throw err;
        }
    },

    errorStatus(err) {

        return (err && err.response && err.response.status) || (err && err.statusCode);
    },

    /**
     * Body for a page, blog post or comment write. 'plain' is converted to the
     * storage format: every non-empty line becomes an escaped paragraph.
     */
    toBody(context, body, bodyFormat = 'storage') {

        if (bodyFormat === 'plain') {
            const value = String(body)
                .split(/\r?\n/)
                .filter(line => line.trim().length > 0)
                .map(line => `<p>${escapeHtml(line)}</p>`)
                .join('');
            return { representation: 'storage', value };
        }
        if (['storage', 'wiki', 'atlas_doc_format'].includes(bodyFormat)) {
            return { representation: bodyFormat, value: String(body) };
        }
        throw new context.CancelError(`Unsupported body format: ${bodyFormat}`);
    },

    webUrl(base, obj) {

        const webui = links(obj).webui;
        return base && webui ? base + webui : undefined;
    },

    mapVersion(version) {

        if (!version) return undefined;
        return {
            number: version.number,
            createdAt: version.createdAt,
            message: version.message,
            authorId: version.authorId,
            minorEdit: version.minorEdit
        };
    },

    mapBody(body) {

        const format = ['storage', 'atlas_doc_format', 'view']
            .find(name => body && body[name] && body[name].value !== undefined);
        return format ? { body: body[format].value, bodyFormat: format } : {};
    },

    mapPage(page, base) {

        return {
            id: page.id,
            title: page.title,
            status: page.status,
            spaceId: page.spaceId,
            parentId: page.parentId,
            parentType: page.parentType,
            authorId: page.authorId,
            ownerId: page.ownerId,
            createdAt: page.createdAt,
            version: this.mapVersion(page.version),
            ...this.mapBody(page.body),
            webUrl: this.webUrl(base, page)
        };
    },

    mapBlogPost(post, base) {

        return {
            id: post.id,
            title: post.title,
            status: post.status,
            spaceId: post.spaceId,
            authorId: post.authorId,
            createdAt: post.createdAt,
            version: this.mapVersion(post.version),
            ...this.mapBody(post.body),
            webUrl: this.webUrl(base, post)
        };
    },

    mapSpace(space, base) {

        const description = space.description && space.description.plain;
        return {
            id: space.id,
            key: space.key,
            name: space.name,
            type: space.type,
            status: space.status,
            authorId: space.authorId,
            createdAt: space.createdAt,
            homepageId: space.homepageId,
            description: description ? description.value : undefined,
            webUrl: this.webUrl(base, space)
        };
    },

    mapComment(comment, base) {

        return {
            id: comment.id,
            status: comment.status,
            title: comment.title,
            pageId: comment.pageId,
            blogPostId: comment.blogPostId,
            parentCommentId: comment.parentCommentId,
            version: this.mapVersion(comment.version),
            ...this.mapBody(comment.body),
            webUrl: this.webUrl(base, comment)
        };
    },

    /**
     * One page of pages in the given sort order. Shared by FindPages and the page
     * triggers (tick and test), so all of them emit the same item shape.
     * @returns {Promise<{items: object[], hasMore: boolean}>}
     */
    async listPages(context, { spaceId, title, status, sort = '-created-date', limit = 250 } = {}) {

        const params = { sort, limit, 'body-format': 'storage' };
        if (spaceId) params['space-id'] = spaceId;
        if (title) params.title = title;
        if (status) params.status = status;

        const { data } = await this.request(context, {
            method: 'GET',
            url: this.v2Url(context, '/pages'),
            params
        });
        const base = links(data).base;
        return {
            items: (data.results || []).map(page => this.mapPage(page, base)),
            hasMore: Boolean(links(data).next)
        };
    },

    async listBlogPosts(context, { spaceId, sort = '-created-date', limit = 250 } = {}) {

        const params = { sort, limit, 'body-format': 'storage' };
        if (spaceId) params['space-id'] = spaceId;

        const { data } = await this.request(context, {
            method: 'GET',
            url: this.v2Url(context, '/blogposts'),
            params
        });
        const base = links(data).base;
        return {
            items: (data.results || []).map(post => this.mapBlogPost(post, base)),
            hasMore: Boolean(links(data).next)
        };
    },

    async listSpaces(context, { keys, type, status, sort = '-id', limit = 250 } = {}) {

        const params = { sort, limit, 'description-format': 'plain' };
        if (keys) params.keys = keys;
        if (type) params.type = type;
        if (status) params.status = status;

        const { data } = await this.request(context, {
            method: 'GET',
            url: this.v2Url(context, '/spaces'),
            params
        });
        const base = links(data).base;
        return {
            items: (data.results || []).map(space => this.mapSpace(space, base)),
            hasMore: Boolean(links(data).next)
        };
    },

    /**
     * Resolve a MakeApiCall endpoint against the connected site and refuse anything
     * that would send the token elsewhere: another host, another Atlassian product
     * or site under api.atlassian.com, credentials in the URL, protocol-relative input.
     */
    resolveApiUrl(context, url) {

        const base = this.siteBase(context);
        const sitePath = new URL(base).pathname + '/';
        const candidate = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
            ? url
            : base + (url.startsWith('/') ? '' : '/') + url;

        let parsed;
        try {
            parsed = new URL(candidate);
        } catch (error) {
            throw new context.CancelError(`API Endpoint Path is not a valid URL: ${url}`);
        }

        if (parsed.username || parsed.password) {
            throw new context.CancelError('API Endpoint Path must not contain credentials.');
        }
        if (parsed.origin !== API_ORIGIN || !parsed.pathname.startsWith(sitePath)) {
            throw new context.CancelError(`API Endpoint Path must target ${base}/, got ${parsed.origin}${parsed.pathname}.`);
        }

        return parsed.toString();
    },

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
     * Key-value inspector input → plain object. The Designer stores the rows as the
     * JSON string of an object; a plain object and an array of {key, value} rows are
     * accepted too.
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

    getCacheKey(obj) {

        return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
    },

    /** Cached GET for dynamic inspector sources (a burst of calls when an inspector opens). */
    async callEndpointCached(context, url, params) {

        let lock;
        try {
            const key = this.getCacheKey({ url, params, token: context.auth.accessToken });
            lock = await context.lock(key);
            const cached = await context.staticCache.get(key);
            if (cached) return { data: cached };
            const { data } = await this.request(context, { method: 'GET', url, params });
            await context.staticCache.set(key, data, context.config.listCacheTTL || (2 * 60 * 1000));
            return { data };
        } finally {
            lock?.unlock();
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
            }, {
                label: 'Items Count',
                value: 'count',
                schema: { type: 'integer' }
            }], 'out');
        }

        if (outputType === 'file') {
            return context.sendJson([{ label: 'File ID', value: 'fileId' }], 'out');
        }
    },

    // Exported for unit tests.
    toCsv
};
