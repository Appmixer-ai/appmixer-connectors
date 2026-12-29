'use strict';

const crypto = require('crypto');
const pathModule = require('path');

const API_ORIGIN = 'https://api.hunter.io';
const API_URL = API_ORIGIN + '/v2';
const DEFAULT_PREFIX = 'hunter-objects-export';

// Hunter does not sign webhook deliveries; its docs recommend a long random token in the URL.
const WEBHOOK_TOKEN_PARAM = 'token';
const WEBHOOK_EVENT_PARAM = 'event';
// A failed delivery is retried for about 35 hours: remember what was emitted a bit longer.
const WEBHOOK_DEDUPE_TTL_MS = 36 * 60 * 60 * 1000;
const MESSAGE_EVENTS = ['message.sent', 'message.read', 'message.clicked', 'message.replied'];

/**
 * The one place that turns the connected account into request headers.
 * @param {object} context
 * @returns {object}
 */
function authHeaders(context) {

    return { 'X-API-KEY': context.auth.apiKey };
}

/**
 * Turn a Hunter error into a CancelError that carries Hunter's own details.
 * 403 (Hunter's rate limit) and 5xx stay as they are, so the engine retries them.
 * @param {object} context
 * @param {Error} error
 * @returns {Error}
 */
function normalizeError(context, error) {

    const response = error && error.response;
    if (!response || !response.status || response.status === 403 || response.status >= 500) {
        return error;
    }
    const errors = (response.data && Array.isArray(response.data.errors)) ? response.data.errors : [];
    const details = errors.map(item => [item.id, item.details].filter(Boolean).join(': ')).join('; ');
    const cancel = new context.CancelError(`Hunter API error ${response.status}: ${details || error.message}`);
    cancel.status = response.status;
    cancel.hunterErrorId = errors[0] && errors[0].id;
    return cancel;
}

/**
 * Serialize query parameters the way Hunter (Rails) reads them: an array becomes repeated
 * `key[]=value` pairs. Empty values are left out.
 * @param {object} params
 * @returns {string} query string without the leading "?"
 */
function toQueryString(params = {}) {

    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (Array.isArray(value)) {
            value.forEach(item => search.append(key + '[]', String(item)));
        } else {
            search.append(key, String(value));
        }
    }
    return search.toString();
}

/**
 * Call a Hunter endpoint and return the whole response (status, headers, body).
 * @param {object} context
 * @param {{ method?: string, path: string, params?: object, data?: object }} options
 * @returns {Promise<object>}
 */
async function requestRaw(context, { method = 'GET', path, params, data }) {

    const query = toQueryString(params);
    const options = {
        method,
        url: API_URL + path + (query ? '?' + query : ''),
        headers: authHeaders(context)
    };
    if (data !== undefined) {
        options.data = data;
    }
    try {
        return await context.httpRequest(options);
    } catch (error) {
        throw normalizeError(context, error);
    }
}

/**
 * Call a Hunter endpoint and return the response body.
 * @param {object} context
 * @param {{ method?: string, path: string, params?: object, data?: object }} options
 * @returns {Promise<object>}
 */
async function request(context, options) {

    const response = await requestRaw(context, options);
    return response.data;
}

function getCacheKey(obj) {

    return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

/**
 * The cached GET behind the inspector dropdowns: the designer fires them in bursts.
 * @param {object} context
 * @param {string} path
 * @param {object} params
 * @returns {Promise<object>}
 */
async function callEndpointCached(context, path, params = {}) {

    let lock;
    try {
        const key = 'hunter-source-' + getCacheKey({ path, params, apiKey: context.auth.apiKey });
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const body = await request(context, { path, params });
        await context.staticCache.set(key, body, context.config.listCacheTTL || (2 * 60 * 1000));
        return body;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
}

/**
 * Keep the entries that have a value.
 * @param {object} values
 * @returns {object}
 */
function compact(values) {

    const result = {};
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (Array.isArray(value) && value.length === 0) {
            continue;
        }
        result[key] = value;
    }
    return result;
}

/**
 * Split a list typed into a text input (commas, semicolons or new lines) into its items.
 * Hunter takes these as a JSON array, so a typed list has to become one.
 * @param {string|string[]} value
 * @returns {string[]}
 */
function splitList(value) {

    if (value === undefined || value === null || value === '') {
        return [];
    }
    const items = Array.isArray(value) ? value : String(value).split(/[,;\n]/);
    return items.map(item => String(item).trim()).filter(item => item.length > 0);
}

function sleep(ms) {

    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * The lead attributes shared by Create Lead and Update Lead, as Hunter names them.
 * @param {object} input the component's input message
 * @returns {object}
 */
function leadAttributes(input) {

    const customAttributes = kvToObject(input.customAttributes);
    const confidenceScore = input.confidenceScore === undefined || input.confidenceScore === ''
        ? undefined
        : Number(input.confidenceScore);
    return compact({
        email: input.email,
        first_name: input.firstName,
        last_name: input.lastName,
        position: input.position,
        company: input.company,
        company_industry: input.companyIndustry,
        company_size: input.companySize,
        confidence_score: confidenceScore,
        website: input.website,
        country_code: input.countryCode,
        linkedin_url: input.linkedinUrl,
        phone_number: input.phoneNumber,
        twitter: input.twitter,
        notes: input.notes,
        source: input.source,
        leads_list_id: input.leadsListId,
        custom_attributes: Object.keys(customAttributes).length ? customAttributes : undefined
    });
}

/**
 * One page of leads, newest first unless asked otherwise.
 * @param {object} context
 * @param {object} params GET /leads query parameters
 * @returns {Promise<{ leads: object[], count: number }>}
 */
async function requestLeads(context, params) {

    const body = await request(context, { path: '/leads', params: { sort: 'newest', ...params } });
    const leads = (body.data && body.data.leads) || [];
    const meta = body.meta || {};
    return { leads, count: typeof meta.count === 'number' ? meta.count : leads.length };
}

function isAuthenticToken(received, expected) {

    if (typeof received !== 'string' || typeof expected !== 'string' || !expected) {
        return false;
    }
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function deleteWebhook(context, webhookId) {

    try {
        await request(context, { method: 'DELETE', path: '/webhooks/' + encodeURIComponent(webhookId) });
    } catch (error) {
        // Already gone (deleted in Hunter, or by Hunter after failed deliveries).
        if (error.status !== 404) {
            throw error;
        }
    }
}

/**
 * Register one Hunter webhook per event for the trigger. Hunter's webhook body does not name the
 * event, so each webhook gets its own URL with the event in it, next to a random token that
 * receive() checks (Hunter does not sign deliveries).
 * @param {object} context
 * @param {string[]} events
 */
async function registerWebhooks(context, events) {

    const token = crypto.randomBytes(24).toString('hex');
    const webhookUrl = context.getWebhookUrl();
    const separator = webhookUrl.indexOf('?') === -1 ? '?' : '&';
    const webhooks = [];
    try {
        for (const event of events) {
            const query = new URLSearchParams({ [WEBHOOK_TOKEN_PARAM]: token, [WEBHOOK_EVENT_PARAM]: event });
            const body = await request(context, {
                method: 'POST',
                path: '/webhooks',
                data: { target_url: webhookUrl + separator + query.toString(), event }
            });
            webhooks.push({ id: body.data.id, event });
        }
    } catch (error) {
        // Leave nothing registered behind a flow that failed to start.
        for (const webhook of webhooks) {
            await deleteWebhook(context, webhook.id).catch(() => {});
        }
        throw error;
    }
    return context.saveState({ token, webhooks });
}

async function unregisterWebhooks(context) {

    const state = (await context.loadState()) || {};
    for (const webhook of (state.webhooks || [])) {
        await deleteWebhook(context, webhook.id);
    }
}

/**
 * The trigger output of one message event: the message as Hunter delivers it, plus the event.
 * @param {object} message
 * @param {string} event
 * @returns {object}
 */
function toMessageOutput(message, event) {

    return { ...message, event };
}

/**
 * Whether a message belongs to the sequence the trigger is limited to (if any).
 * @param {object} message
 * @param {string|number} [sequenceId]
 * @returns {boolean}
 */
function matchesSequence(message, sequenceId) {

    if (sequenceId === undefined || sequenceId === null || sequenceId === '') {
        return true;
    }
    return !!(message.campaign && message.campaign.id !== null && message.campaign.id !== undefined
        && String(message.campaign.id) === String(sequenceId));
}

/**
 * Handle one Hunter webhook delivery: check the token, drop other events, other sequences
 * and repeats, emit.
 * @param {object} context
 * @param {{ events: string[], sequenceId?: string }} options
 */
async function receiveMessageEvent(context, { events, sequenceId }) {

    const content = context.messages.webhook.content || {};
    const query = content.query || {};
    const state = (await context.loadState()) || {};
    if (!isAuthenticToken(query[WEBHOOK_TOKEN_PARAM], state.token)) {
        await context.log({ step: 'webhook-rejected', reason: 'Missing or invalid token in the webhook URL.' });
        return context.response({ error: 'Forbidden' }, 403);
    }

    const event = query[WEBHOOK_EVENT_PARAM];
    const message = content.data || {};
    if (!events.includes(event) || message.id === undefined || !matchesSequence(message, sequenceId)) {
        return context.response();
    }

    let lock;
    try {
        // One message sends a delivery per open and per click, all with the same id; Hunter's docs
        // tell repeats apart by the counters. A retried delivery repeats all of them.
        const dedupeKey = [event, message.id, message.opens, message.clicks, message.replied, message.last_activity_at].join(':');
        const cacheKey = 'hunter-event-' + context.componentId + '-' + getCacheKey(dedupeKey);
        lock = await context.lock(cacheKey, { ttl: 10000, retryDelay: 500, maxRetryCount: 6 });
        if (await context.staticCache.get(cacheKey)) {
            return;
        }
        await context.staticCache.set(cacheKey, true, WEBHOOK_DEDUPE_TTL_MS);
        await context.sendJson(toMessageOutput(message, event), 'out');
    } finally {
        if (lock) {
            await lock.unlock();
        }
        await context.response();
    }
}

/**
 * The newest message of the team's sequences that matches the filters, for a trigger's test().
 * @param {object} context
 * @param {object} params GET /messages filters
 * @returns {Promise<object|undefined>}
 */
async function fetchLatestMessage(context, params) {

    const body = await request(context, { path: '/messages', params: { ...params, limit: 1 } });
    return ((body.data && body.data.messages) || [])[0];
}

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as
 * the JSON string of an object; a plain object and an array of {key, value} rows are accepted too.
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
}

module.exports = {

    API_ORIGIN,
    API_URL,
    MESSAGE_EVENTS,

    authHeaders,
    toQueryString,
    requestRaw,
    request,
    callEndpointCached,
    compact,
    splitList,
    sleep,
    leadAttributes,
    requestLeads,
    registerWebhooks,
    unregisterWebhooks,
    receiveMessageEvent,
    fetchLatestMessage,
    toMessageOutput,
    matchesSequence,
    kvToObject,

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

    /**
     * Resolve a user supplied endpoint against the Hunter API and refuse anything that would
     * send the API key somewhere else. A relative path is relative to https://api.hunter.io/v2
     * ("/leads"); a path that already starts with /v2 is kept.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string} url relative path or absolute URL on the API host
     * @returns {string} absolute URL on the API host
     */
    resolveApiUrl(context, url) {

        let candidate;
        if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) {
            candidate = url;
        } else {
            const path = url.startsWith('/') ? url : '/' + url;
            candidate = /^\/v2(\/|\?|$)/.test(path) ? path : '/v2' + path;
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
            throw new context.CancelError(
                `API Endpoint Path must target ${API_ORIGIN}, got ${parsed.origin}.`
            );
        }

        return parsed.toString();
    },

    /**
     * Parse a textarea JSON input. Empty input means "no body".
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
