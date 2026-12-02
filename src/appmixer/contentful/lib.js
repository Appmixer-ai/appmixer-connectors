'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Contentful Content Management API (CMA):
// https://www.contentful.com/developers/docs/references/content-management-api/
// Requests go to https://api.contentful.com (EU data residency: https://api.eu.contentful.com) with
// a personal access token (CMA token) in the Authorization header. The connected account is bound
// to one space; every component works in an environment of that space ('master' by default).

const ORIGINS = {
    us: 'https://api.contentful.com',
    eu: 'https://api.eu.contentful.com'
};

// Space, environment, content type, entry, asset and locale IDs go into URL paths. Contentful IDs
// are made of letters, digits, '.', '_' and '-' (locale codes such as 'en-US' too), at most 64
// characters. Anything else is refused before a request is made, so input cannot change the path.
const ID_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;

// Largest page of the CMA collection endpoints (limit: 1-1000).
const PAGE_SIZE = 1000;

const DEFAULT_ENVIRONMENT = 'master';

// Inspector pickers are called in bursts when an inspector opens.
const DEFAULT_LIST_CACHE_TTL = 2 * 60 * 1000;

const DEFAULT_PREFIX = 'contentful-objects-export';

const CMA_CONTENT_TYPE = 'application/vnd.contentful.management.v1+json';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * The CMA origin of a region. An empty region is the default (US) one.
 * @param {string} region 'us' | 'eu' | ''
 * @returns {string}
 */
const apiOrigin = (region) => {

    const key = region === undefined || region === null || region === '' ? 'us' : region;
    if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(ORIGINS, key)) {
        throw new Error('Invalid Contentful region. Choose "us" (api.contentful.com) or "eu" (api.eu.contentful.com).');
    }
    return ORIGINS[key];
};

/**
 * The space ID of the account, checked as typed.
 */
const checkSpaceId = (spaceId) => {

    if (typeof spaceId !== 'string' || !ID_PATTERN.test(spaceId)) {
        throw new Error('Invalid Contentful Space ID. Copy it from Settings > General settings of the space.');
    }
    return spaceId;
};

const authHeaders = (auth) => {

    const token = String((auth && auth.accessToken) || '').trim();
    return { 'Authorization': 'Bearer ' + token };
};

/**
 * The origin and the space of the connected account, as a CancelError when the stored values are
 * invalid.
 */
const account = (context) => {

    try {
        const auth = context.auth || {};
        return { origin: apiOrigin(auth.region), spaceId: checkSpaceId(auth.spaceId) };
    } catch (err) {
        throw new context.CancelError(err.message);
    }
};

/**
 * Base URL of the account's space: https://api.contentful.com/spaces/{spaceId}
 */
const spaceUrl = (context) => {

    const { origin, spaceId } = account(context);
    return origin + '/spaces/' + spaceId;
};

/**
 * A Contentful ID checked before it goes into a URL path.
 */
const requireId = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        throw new context.CancelError(label + ' is required!');
    }
    const text = String(value).trim();
    if (!ID_PATTERN.test(text)) {
        throw new context.CancelError(
            label + ' must be a Contentful ID (letters, digits, ".", "_" or "-"), got "' + value + '".'
        );
    }
    return text;
};

/**
 * The environment ID input, 'master' when empty.
 */
const environmentId = (context, value) => {

    if (value === undefined || value === null || String(value).trim() === '') {
        return DEFAULT_ENVIRONMENT;
    }
    return requireId(context, value, 'Environment');
};

/**
 * context.httpRequest against the CMA with the credential, and a retry on 429. Contentful answers
 * 429 with X-Contentful-RateLimit-Reset (seconds until the limit resets).
 * @param {object} context
 * @param {{method?: string, path?: string, url?: string, params?: object, data?: *, headers?: object}} options
 *   path is relative to the space (e.g. '/environments/master/entries'); url is absolute.
 */
const request = async (context, options, { maxRetries = 2 } = {}) => {

    const { path, url, headers = {}, ...rest } = options;
    const target = url || spaceUrl(context) + path;
    const requestHeaders = { ...headers };
    const hasContentType = Object.keys(requestHeaders).some(key => key.toLowerCase() === 'content-type');
    if (rest.data !== undefined && !hasContentType) {
        requestHeaders['Content-Type'] = CMA_CONTENT_TYPE;
    }

    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
        try {
            return await context.httpRequest({
                method: 'GET',
                ...rest,
                url: target,
                headers: { ...requestHeaders, ...authHeaders(context.auth) }
            });
        } catch (err) {
            const status = err.response && err.response.status;
            if (status === 429 && attempt < maxRetries) {
                const responseHeaders = err.response.headers || {};
                const reset = parseInt(responseHeaders['x-contentful-ratelimit-reset'], 10);
                const waitMs = Number.isFinite(reset) ? Math.max(reset, 1) * 1000 : 1000 * Math.pow(2, attempt);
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
 * One page of a collection endpoint ({ sys: { type: 'Array' }, total, skip, limit, items }).
 */
const listPage = async (context, path, params = {}) => {

    const { data } = await request(context, { method: 'GET', path, params: { limit: PAGE_SIZE, ...params } });
    const items = data && Array.isArray(data.items) ? data.items : [];
    return { items, total: data && Number.isFinite(data.total) ? data.total : items.length };
};

/**
 * listPage for inspector sources: cached per account, endpoint and query, behind a lock so a burst
 * of designer calls makes one request.
 */
const listPageCached = async (context, path, params = {}) => {

    const auth = context.auth || {};
    const key = 'contentful-source-' + hash({
        region: auth.region,
        spaceId: auth.spaceId,
        token: auth.accessToken,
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
 * The default locale code of an environment (e.g. 'en-US'), cached for 10 minutes.
 */
const defaultLocale = async (context, envId) => {

    const auth = context.auth || {};
    const key = 'contentful-default-locale-' + hash({
        region: auth.region,
        spaceId: auth.spaceId,
        token: auth.accessToken,
        envId
    });
    const cached = await context.staticCache.get(key);
    if (cached) {
        return cached;
    }
    const { items } = await listPage(context, '/environments/' + envId + '/locales');
    const locale = items.find(item => item.default) || items[0];
    if (!locale || !locale.code) {
        throw new context.CancelError('The environment "' + envId + '" has no locale.');
    }
    await context.staticCache.set(key, locale.code, 10 * 60 * 1000);
    return locale.code;
};

/**
 * The locale input, or the default locale of the environment when it is empty.
 */
const resolveLocale = async (context, envId, value) => {

    if (value === undefined || value === null || String(value).trim() === '') {
        return defaultLocale(context, envId);
    }
    return requireId(context, value, 'Locale');
};

/**
 * Parse a textarea JSON input. Empty input means undefined; an object is passed through.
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
        throw new context.CancelError(label + ' must be valid JSON.');
    }
};

/**
 * The Fields input: a JSON object of field ID and value. Each value is stored under the locale,
 * the shape the CMA expects: { title: 'Hello' } becomes { title: { 'en-US': 'Hello' } }.
 */
const localizeFields = (context, value, locale, label = 'Fields') => {

    const fields = parseJsonInput(context, value, label);
    if (fields === undefined) {
        return {};
    }
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
        throw new context.CancelError(label + ' must be a JSON object of field IDs and values, e.g. {"title": "Hello"}.');
    }
    const result = {};
    for (const [fieldId, fieldValue] of Object.entries(fields)) {
        if (!ID_PATTERN.test(fieldId)) {
            throw new context.CancelError(label + ': "' + fieldId + '" is not a Contentful field ID.');
        }
        result[fieldId] = { [locale]: fieldValue };
    }
    return result;
};

/**
 * Publishing status of an entry or asset, the way the Contentful web app shows it.
 */
const entityStatus = (sys = {}) => {

    if (sys.archivedVersion || sys.archivedAt) {
        return 'archived';
    }
    if (!sys.publishedVersion) {
        return 'draft';
    }
    if (sys.version === sys.publishedVersion + 1) {
        return 'published';
    }
    return 'changed';
};

const linkId = (link) => (link && link.sys && link.sys.id) || undefined;

const compact = (object) => {

    const result = {};
    for (const [key, value] of Object.entries(object)) {
        if (value !== undefined && value !== null && value !== '') {
            result[key] = value;
        }
    }
    return result;
};

/**
 * The entry as the components emit it: system fields flattened, fields keyed by locale.
 */
const toEntry = (raw = {}) => {

    const sys = raw.sys || {};
    const metadata = raw.metadata || {};
    return compact({
        id: sys.id,
        contentTypeId: linkId(sys.contentType),
        environmentId: linkId(sys.environment),
        spaceId: linkId(sys.space),
        status: entityStatus(sys),
        version: sys.version,
        publishedVersion: sys.publishedVersion,
        createdAt: sys.createdAt,
        updatedAt: sys.updatedAt,
        publishedAt: sys.publishedAt,
        firstPublishedAt: sys.firstPublishedAt,
        archivedAt: sys.archivedAt,
        fields: raw.fields || {},
        tags: Array.isArray(metadata.tags) ? metadata.tags.map(linkId).filter(Boolean) : []
    });
};

/**
 * The asset as the components emit it. Title, file name, MIME type and URL are read for one
 * locale (the given one, or the first the asset has).
 */
const toAsset = (raw = {}, locale) => {

    const sys = raw.sys || {};
    const fields = raw.fields || {};
    const pick = (field) => {
        if (!field || typeof field !== 'object') return undefined;
        if (locale && field[locale] !== undefined) return field[locale];
        const keys = Object.keys(field);
        return keys.length ? field[keys[0]] : undefined;
    };
    const file = pick(fields.file) || {};
    const details = file.details || {};
    const url = typeof file.url === 'string' && file.url.startsWith('//') ? 'https:' + file.url : file.url;
    return compact({
        id: sys.id,
        environmentId: linkId(sys.environment),
        spaceId: linkId(sys.space),
        status: entityStatus(sys),
        version: sys.version,
        publishedVersion: sys.publishedVersion,
        createdAt: sys.createdAt,
        updatedAt: sys.updatedAt,
        publishedAt: sys.publishedAt,
        title: pick(fields.title),
        description: pick(fields.description),
        fileName: file.fileName,
        mimeType: file.contentType,
        url,
        size: details.size,
        fields
    });
};

/**
 * The content type as the components emit it.
 */
const toContentType = (raw = {}) => {

    const sys = raw.sys || {};
    return compact({
        id: sys.id,
        name: raw.name,
        description: raw.description,
        displayField: raw.displayField,
        version: sys.version,
        publishedVersion: sys.publishedVersion,
        createdAt: sys.createdAt,
        updatedAt: sys.updatedAt,
        fields: (raw.fields || []).map(field => compact({
            id: field.id,
            name: field.name,
            type: field.type,
            linkType: field.linkType,
            itemsType: field.items && field.items.type,
            required: !!field.required,
            localized: !!field.localized,
            disabled: !!field.disabled,
            omitted: !!field.omitted
        }))
    });
};

// Entries and assets --------------------------------------------------------------------------

const getEntity = async (context, envId, kind, id) => {

    const { data } = await request(context, { method: 'GET', path: '/environments/' + envId + '/' + kind + '/' + id });
    return data;
};

/**
 * Publish an entry or asset. Contentful needs the current version in X-Contentful-Version, so the
 * entity is read first.
 */
const publishEntity = async (context, envId, kind, id) => {

    const current = await getEntity(context, envId, kind, id);
    const { data } = await request(context, {
        method: 'PUT',
        path: '/environments/' + envId + '/' + kind + '/' + id + '/published',
        headers: { 'X-Contentful-Version': String(current.sys.version) }
    });
    return data;
};

const unpublishEntity = async (context, envId, kind, id) => {

    const { data } = await request(context, {
        method: 'DELETE',
        path: '/environments/' + envId + '/' + kind + '/' + id + '/published'
    });
    return data;
};

/**
 * Delete an entry or asset. A published one is unpublished first (Contentful refuses to delete it
 * otherwise).
 */
const deleteEntity = async (context, envId, kind, id) => {

    const current = await getEntity(context, envId, kind, id);
    if (current && current.sys && current.sys.publishedVersion) {
        await unpublishEntity(context, envId, kind, id);
    }
    await request(context, { method: 'DELETE', path: '/environments/' + envId + '/' + kind + '/' + id });
};

// Webhooks ------------------------------------------------------------------------------------
// Webhook definitions belong to the space: POST /spaces/{space_id}/webhook_definitions with the
// topics, filters (environment, content type) and headers. A trigger registers one definition
// when the flow starts and deletes it when the flow stops.
// https://www.contentful.com/developers/docs/references/content-management-api/#/reference/webhooks

// The webhook URL is public. Each definition sends a random secret in this header (marked secret,
// so Contentful does not show it again), the trigger keeps it in its state and answers 403 to
// calls without it.
const WEBHOOK_SECRET_HEADER = 'x-appmixer-webhook-secret';

// Contentful sends webhook calls as application/vnd.contentful.management.v1+json by default, which
// the Appmixer webhook endpoint answers with 415 Unsupported Media Type, so the trigger never runs.
// The definition's transformation sends the same JSON payload as application/json instead.
// https://www.contentful.com/developers/docs/webhooks/transformations/
const WEBHOOK_CONTENT_TYPE = 'application/json';

/**
 * Register a webhook definition that calls the trigger's webhook URL.
 * @param {object} context
 * @param {{topics: string[], envId: string, contentTypeId?: string}} options
 * @returns {Promise<{webhookId: string, secret: string}>} save both in the trigger state
 */
const registerWebhook = async (context, { topics, envId, contentTypeId }) => {

    const secret = crypto.randomBytes(32).toString('hex');
    const filters = [{ equals: [{ doc: 'sys.environment.sys.id' }, envId] }];
    if (contentTypeId) {
        filters.push({ equals: [{ doc: 'sys.contentType.sys.id' }, contentTypeId] });
    }
    const { data } = await request(context, {
        method: 'POST',
        path: '/webhook_definitions',
        data: {
            name: ('Appmixer ' + topics[0] + ' ' + context.componentId).slice(0, 255),
            url: context.getWebhookUrl(),
            topics,
            filters,
            headers: [{ key: WEBHOOK_SECRET_HEADER, value: secret, secret: true }],
            transformation: { contentType: WEBHOOK_CONTENT_TYPE },
            active: true
        }
    });
    return { webhookId: data.sys.id, secret };
};

const unregisterWebhook = async (context, webhookId) => {

    if (!webhookId) {
        return;
    }
    try {
        await request(context, { method: 'DELETE', path: '/webhook_definitions/' + webhookId });
    } catch (err) {
        const status = err.response && err.response.status;
        // Already removed in Contentful.
        if (status !== 404) {
            throw err;
        }
    }
};

/**
 * True when a webhook call carries the secret this trigger registered with its definition.
 * Fails closed: no secret in the state (or none in the call) means the call is not authentic.
 */
const isAuthenticWebhook = (context) => {

    const expected = context.state && context.state.secret;
    const headers = (context.messages.webhook.content || {}).headers || {};
    const name = Object.keys(headers).find(key => key.toLowerCase() === WEBHOOK_SECRET_HEADER);
    const received = name ? headers[name] : undefined;
    if (typeof expected !== 'string' || !expected || typeof received !== 'string') {
        return false;
    }
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * Body of a webhook call, parsed when it arrives as a string (Contentful sends
 * application/vnd.contentful.management.v1+json).
 */
const webhookBody = (context) => {

    const content = context.messages.webhook.content || {};
    let data = content.data;
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch (err) {
            data = {};
        }
    }
    return data || {};
};

/**
 * The entity ID of a webhook payload, or null when it is not a Contentful ID.
 */
const webhookEntityId = (body) => {

    const id = body && body.sys && body.sys.id;
    return typeof id === 'string' && ID_PATTERN.test(id) ? id : null;
};

/**
 * True the first time a key is seen within the TTL, across concurrent webhook calls (Contentful
 * retries a call that failed or timed out).
 */
const onceByKey = async (context, key, ttl = 10 * 60 * 1000) => {

    let lock;
    try {
        lock = await context.lock('contentful-webhook-' + context.componentId, {
            ttl: 10 * 1000,
            retryDelay: 500,
            maxRetryCount: 10
        });
        const cacheKey = 'contentful-webhook-' + context.componentId + '-' + key;
        if (await context.staticCache.get(cacheKey)) {
            return false;
        }
        await context.staticCache.set(cacheKey, true, ttl);
        return true;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
};

/**
 * Handle a webhook call: check the secret, read the entity back from the CMA, emit it once per
 * dedupe key. The entity is read back so the output is the same as Get Entry / Get Asset returns
 * and does not depend on the webhook payload format.
 * @param {object} context
 * @param {{kind: string, dedupeKey: function(object): string, transform: function(object): object}} options
 */
const handleWebhook = async (context, { kind, dedupeKey, transform }) => {

    if (!isAuthenticWebhook(context)) {
        await context.log({ step: 'Ignored a webhook call without the webhook secret.' });
        return context.response({ error: 'Forbidden' }, 403);
    }
    const body = webhookBody(context);
    const id = webhookEntityId(body);
    if (!id) {
        await context.log({ step: 'Ignored a webhook call without an entity ID.' });
        return context.response();
    }
    const envId = environmentId(context, context.properties.environmentId);
    let raw;
    try {
        raw = await getEntity(context, envId, kind, id);
    } catch (err) {
        const status = err.response && err.response.status;
        if (status === 404) {
            // Deleted before the call arrived.
            await context.log({ step: 'The entity of the webhook call no longer exists.', id });
            return context.response();
        }
        throw err;
    }
    if (await onceByKey(context, dedupeKey(raw))) {
        await context.sendJson(transform(raw), 'out');
    }
    return context.response();
};

/**
 * The newest entity of the trigger's environment for test(), read the same way receive() reads it.
 */
const latestEntity = async (context, kind, params) => {

    const envId = environmentId(context, context.properties.environmentId);
    const { data } = await request(context, {
        method: 'GET',
        path: '/environments/' + envId + '/' + kind,
        params: { limit: 1, ...params }
    });
    return data && Array.isArray(data.items) && data.items.length ? data.items[0] : null;
};

// outputType helpers --------------------------------------------------------------------------

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value holding a
// comma, a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {
    // An empty result set is ordinary: an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with a
    // different key order or a missing key stays under the right header.
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

module.exports = {

    ORIGINS,
    ID_PATTERN,
    PAGE_SIZE,
    DEFAULT_ENVIRONMENT,
    WEBHOOK_SECRET_HEADER,
    apiOrigin,
    checkSpaceId,
    authHeaders,
    account,
    spaceUrl,
    requireId,
    environmentId,
    request,
    listPage,
    listPageCached,
    defaultLocale,
    resolveLocale,
    parseJsonInput,
    localizeFields,
    entityStatus,
    compact,
    toEntry,
    toAsset,
    toContentType,
    getEntity,
    publishEntity,
    unpublishEntity,
    deleteEntity,
    registerWebhook,
    unregisterWebhook,
    isAuthenticWebhook,
    webhookBody,
    webhookEntityId,
    handleWebhook,
    onceByKey,
    latestEntity,
    csvCell,
    toCsv,

    /**
     * Normalize a multiselect input (array or string) to an array. Strings are a single value or
     * a comma-separated list (the value of a variable).
     */
    normalizeMultiselectInput(input, context, fieldName) {

        if (Array.isArray(input)) {
            return input.map(item => String(item).trim()).filter(item => item.length > 0);
        } else if (typeof input === 'string') {
            return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
        } else {
            throw new context.CancelError(fieldName + ' must be a string or an array');
        }
    },

    /**
     * Resolve a user supplied endpoint against the CMA origin of the account and refuse anything
     * that would send the credential somewhere else. A path that starts with /spaces/,
     * /organizations/ or /users/ is taken from the API root; any other relative path is relative
     * to the connected space (/environments/master/entries is
     * https://api.contentful.com/spaces/{spaceId}/environments/master/entries).
     */
    resolveApiUrl(context, url) {

        const { origin, spaceId } = account(context);
        const text = String(url).trim();
        const absolute = /^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('//');
        let candidate = text;
        if (!absolute) {
            candidate = text.startsWith('/') ? text : '/' + text;
            if (!/^\/(spaces|organizations|users)(\/|$|\?)/.test(candidate)) {
                candidate = '/spaces/' + spaceId + candidate;
            }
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
    },

    /**
     * Convert a key-value inspector input into a plain object. The Designer stores the rows as
     * the JSON string of an object ('{"Accept":"application/json"}'). A plain object and an
     * array of {key, value} rows (also as a JSON string) are accepted too.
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
                throw new Error('Key-value inputs must be a JSON object of key-value pairs.');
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
