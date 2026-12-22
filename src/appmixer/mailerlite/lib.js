'use strict';

const crypto = require('crypto');

const API_BASE_URL = 'https://connect.mailerlite.com/api';

// MailerLite signs every webhook call: the "Signature" header holds the hex HMAC-SHA256 of the JSON
// body, keyed with the secret MailerLite returns when the webhook is created.
// https://developers.mailerlite.com/api/webhooks#security
const SIGNATURE_HEADER = 'signature';

// The subscriber properties a subscriber.* webhook delivers (and GET /subscribers returns).
const SUBSCRIBER_KEYS = [
    'id', 'email', 'status', 'source', 'sent', 'opens_count', 'clicks_count', 'open_rate', 'click_rate',
    'ip_address', 'subscribed_at', 'unsubscribed_at', 'created_at', 'updated_at', 'fields',
    'opted_in_at', 'optin_ip'
];

// MailerLite takes dates as "yyyy-MM-dd HH:mm:ss".
const API_DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

const authHeaders = (context) => {

    return { 'Authorization': 'Bearer ' + context.auth.apiKey };
};

/**
 * Call the MailerLite API.
 * @param {object} context
 * @param {object} options
 * @param {string} [options.method]
 * @param {string} options.path path under https://connect.mailerlite.com/api, e.g. /subscribers
 * @param {object} [options.params]
 * @param {object} [options.data]
 * @returns {Promise<*>} the response body
 */
const request = async (context, { method = 'GET', path, params, data }) => {

    const options = { method, url: API_BASE_URL + path, headers: authHeaders(context) };
    if (params) {
        options.params = params;
    }
    if (data !== undefined) {
        options.data = data;
    }
    const response = await context.httpRequest(options);
    return response.data;
};

/**
 * A key-value input as a plain object. The Designer stores the rows as the JSON string of an object
 * ('{"last_name":"Doe"}'); a plain object and an array of { key, value } rows are accepted too.
 * @param {*} value
 * @returns {object|null} null when the value is not an object of key-value pairs
 */
const parseKeyValue = (value) => {

    let input = value;
    if (input === undefined || input === null) {
        return {};
    }
    if (typeof input === 'string') {
        if (!input.trim()) {
            return {};
        }
        try {
            input = JSON.parse(input);
        } catch (err) {
            return null;
        }
    }
    if (!input || typeof input !== 'object') {
        return null;
    }
    const entries = Array.isArray(input)
        ? input.filter(row => row && typeof row === 'object').map(row => [row.key, row.value])
        : Object.entries(input);
    const result = {};
    for (const [key, val] of entries) {
        if (typeof key === 'string' && key.length > 0) {
            result[key] = val;
        }
    }
    return result;
};

/**
 * The group IDs of a "Groups" expression input ({ AND: [{ groups_item }] }). An array or a
 * comma-separated string (a variable) is accepted too.
 * @param {*} groups
 * @returns {string[]}
 */
const groupIds = (groups) => {

    let items = [];
    if (groups && Array.isArray(groups.AND)) {
        items = groups.AND.map(item => item && item.groups_item);
    } else if (Array.isArray(groups)) {
        items = groups;
    } else if (typeof groups === 'string') {
        items = groups.split(',');
    }
    return items
        .map(item => (item === undefined || item === null ? '' : String(item).trim()))
        .filter(Boolean);
};

/**
 * A date input in the "yyyy-MM-dd HH:mm:ss" (UTC) form MailerLite takes.
 * @param {string|Date} value
 * @returns {string|null} null when the value is not a date
 */
const toApiDateTime = (value) => {

    if (typeof value === 'string' && API_DATE_TIME.test(value.trim())) {
        return value.trim();
    }
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
        return null;
    }
    return date.toISOString().slice(0, 19).replace('T', ' ');
};

/**
 * One subscriber event as the triggers emit it: the subscriber properties and the event name.
 * Shared by receive() and test(), so Flow Test Mode emits the shape a real call does.
 * @param {object} subscriber
 * @param {string} event
 * @returns {object}
 */
const toSubscriberEvent = (subscriber, event) => {

    const output = {};
    for (const key of SUBSCRIBER_KEYS) {
        if (subscriber[key] !== undefined) {
            output[key] = subscriber[key];
        }
    }
    output.event = event;
    return output;
};

const registerWebhook = async (context, event) => {

    const body = await request(context, {
        method: 'POST',
        path: '/webhooks',
        data: {
            name: event + ' (flow ' + context.flowId + ')',
            events: [event],
            url: context.getWebhookUrl(),
            enabled: true,
            batchable: false
        }
    });
    const webhook = body && body.data;
    if (!webhook || !webhook.id || !webhook.secret) {
        throw new Error('MailerLite did not return the ID and the secret of the new webhook.');
    }
    return { webhookId: String(webhook.id), secret: webhook.secret };
};

const unregisterWebhook = async (context, webhookId) => {

    if (!webhookId) {
        return;
    }
    try {
        await request(context, { method: 'DELETE', path: '/webhooks/' + encodeURIComponent(webhookId) });
    } catch (err) {
        // Already deleted in MailerLite: nothing left to clean up.
        const status = err.response && err.response.status;
        if (status !== 404) {
            throw err;
        }
    }
};

/**
 * Checks the Signature header against the webhook's secret. The engine hands over the parsed body;
 * MailerLite signs the JSON it sends, which the same serialization reproduces. The raw body is
 * used when the engine has one.
 * @param {string} secret
 * @param {object} content context.messages.webhook.content
 * @returns {boolean}
 */
const verifySignature = (secret, content) => {

    const headers = content.headers || {};
    const name = Object.keys(headers).find(key => key.toLowerCase() === SIGNATURE_HEADER);
    const signature = name ? headers[name] : undefined;
    if (typeof secret !== 'string' || !secret || typeof signature !== 'string' || !signature) {
        return false;
    }
    const candidates = [];
    if (content.rawBody) {
        candidates.push(Buffer.isBuffer(content.rawBody) ? content.rawBody : Buffer.from(String(content.rawBody)));
    }
    if (content.data !== undefined) {
        candidates.push(Buffer.from(typeof content.data === 'string' ? content.data : JSON.stringify(content.data)));
    }

    const actual = Buffer.from(signature.trim().toLowerCase(), 'utf8');
    return candidates.some(raw => {
        const expected = Buffer.from(crypto.createHmac('sha256', secret).update(raw).digest('hex'), 'utf8');
        return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    });
};

/**
 * Shared receive() of the subscriber webhook triggers: check the signature, ignore other events and
 * repeated deliveries (MailerLite retries a call it considers failed), emit the subscriber.
 * @param {object} context
 * @param {string} event e.g. subscriber.created
 */
const receiveWebhook = async (context, event) => {

    const content = context.messages.webhook.content;
    const { secret } = await context.loadState() || {};

    if (!verifySignature(secret, content)) {
        await context.log({ step: 'Rejected a webhook call with a missing or invalid Signature header.' });
        return context.response({ error: 'Invalid signature.' }, 401);
    }

    let body = content.data || {};
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch (err) {
            return context.response({});
        }
    }
    // A batchable webhook delivers { events: [...] }; the triggers register non-batchable ones.
    const items = Array.isArray(body.events) ? body.events : [body];

    for (const item of items) {
        if (!item || !item.id || (item.event && item.event !== event)) {
            continue;
        }
        const cacheKey = ['mailerlite', context.componentId, event, item.id, item.updated_at || ''].join('-');
        let lock;
        try {
            lock = await context.lock(cacheKey, { ttl: 10 * 1000, retryDelay: 500, maxRetryCount: 3 });
            if (await context.staticCache.get(cacheKey)) {
                continue;
            }
            await context.staticCache.set(cacheKey, true, 60 * 60 * 1000);
            await context.sendJson(toSubscriberEvent(item, event), 'out');
        } finally {
            if (lock) {
                await lock.unlock();
            }
        }
    }

    return context.response({});
};

/**
 * Flow Test Mode: the newest subscriber the event would fire for, read with GET /subscribers.
 * Read-only, no state.
 * @param {object} context
 * @param {string} event subscriber.created or subscriber.unsubscribed
 * @returns {Promise<object|null>}
 */
const fetchLatestExample = async (context, event) => {

    const params = { limit: 1, sort: '-created_at' };
    if (event === 'subscriber.unsubscribed') {
        params['filter[status]'] = 'unsubscribed';
        params.sort = '-unsubscribed_at';
    }
    const body = await request(context, { path: '/subscribers', params });
    const subscriber = body && Array.isArray(body.data) ? body.data[0] : null;
    return subscriber ? toSubscriberEvent(subscriber, event) : null;
};

module.exports = {
    API_BASE_URL,
    authHeaders,
    request,
    parseKeyValue,
    groupIds,
    toApiDateTime,
    toSubscriberEvent,
    registerWebhook,
    unregisterWebhook,
    verifySignature,
    receiveWebhook,
    fetchLatestExample
};
