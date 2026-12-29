'use strict';

const crypto = require('crypto');

const API_BASE_URL = 'https://api.intercom.io';
const API_VERSION = '2.14';

// Search endpoints return at most 150 items per page.
const SEARCH_PAGE_SIZE = 150;

// Polling triggers look this far back. Intercom matches date filters of the search
// endpoints by calendar day in the workspace's timezone, so a filter on the last
// stored timestamp would skip items created later on the same day. The known IDs
// (and the floor) decide what is new, the window only bounds the search.
const POLL_WINDOW_SECONDS = 30 * 24 * 60 * 60;

/**
 * Headers every Intercom request needs: the account's token and the API version.
 * @param {object} context
 * @returns {object}
 */
function authHeaders(context) {

    return {
        'Authorization': `Bearer ${context.auth.accessToken}`,
        'Intercom-Version': API_VERSION
    };
}

/**
 * One request to the Intercom REST API.
 * @param {object} context
 * @param {{ method?: string, path: string, data?: object, params?: object }} options
 * @returns {Promise<object>} the response body
 */
async function apiRequest(context, { method = 'GET', path, data, params }) {

    const response = await context.httpRequest({
        method,
        url: `${API_BASE_URL}${path}`,
        headers: authHeaders(context),
        data,
        params
    });
    return response.data;
}

/**
 * One page of a search endpoint (/contacts/search, /conversations/search), newest first.
 * @param {object} context
 * @param {{ path: string, collection: string, filters: Array<object>, perPage?: number }} options
 * @returns {Promise<{ items: Array<object>, totalCount: number }>}
 */
async function searchNewest(context, { path, collection, filters, perPage = SEARCH_PAGE_SIZE }) {

    const query = filters.length === 1 ? filters[0] : { operator: 'AND', value: filters };
    const data = await apiRequest(context, {
        method: 'POST',
        path,
        data: {
            query,
            sort: { field: 'created_at', order: 'descending' },
            pagination: { per_page: perPage }
        }
    });
    const items = data[collection] || [];
    const totalCount = typeof data.total_count === 'number' ? data.total_count : items.length;
    return { items, totalCount };
}

/**
 * The filter a polling trigger searches with: items created in the polling window.
 * @param {number} [nowMs]
 * @returns {object}
 */
function createdInWindowFilter(nowMs = Date.now()) {

    return {
        field: 'created_at',
        operator: '>',
        value: Math.floor(nowMs / 1000) - POLL_WINDOW_SECONDS
    };
}

/**
 * Shared polling step of the New* triggers. Reads the newest page and compares it with
 * the IDs known from the previous tick.
 * - First tick (no known IDs): records the page, emits nothing.
 * - An empty page while IDs are known: a degraded answer, state is kept (returns null state).
 * - An unseen item not newer than the floor was pulled onto a truncated page; it is not new.
 * @param {object} context
 * @param {{ path: string, collection: string, filters: Array<object> }} options
 * @returns {Promise<{ emit: Array<object>, state: object|null }>} items to emit, oldest first
 */
async function pollNewest(context, options) {

    const { items, totalCount } = await searchNewest(context, options);
    const state = context.state || {};
    const known = Array.isArray(state.known) ? new Set(state.known) : null;

    if (known && known.size && !items.length) {
        return { emit: [], state: null };
    }

    const floor = state.floor;
    const emit = known
        ? items.filter(item => !known.has(item.id) && (!floor || item.created_at > floor)).reverse()
        : [];

    const oldest = items[items.length - 1];
    return {
        emit,
        state: {
            known: items.map(item => item.id),
            floor: oldest && totalCount > items.length ? oldest.created_at : null
        }
    };
}

/**
 * GET request cached for dynamic inspector sources (one cache entry per token and path).
 * @param {object} context
 * @param {string} path
 * @returns {Promise<object>} the response body
 */
async function callEndpointCached(context, path) {

    const key = 'intercom-source-' + crypto.createHash('sha256')
        .update(JSON.stringify({ path, token: context.auth.accessToken }))
        .digest('hex');
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const data = await apiRequest(context, { path });
        await context.staticCache.set(key, data, context.config.listCacheTTL || (2 * 60 * 1000));
        return data;
    } finally {
        lock?.unlock();
    }
}

/**
 * Parse a textarea input that holds a JSON object (custom attributes, ticket attributes).
 * Empty input is `undefined`; an object coming from a variable is passed through.
 * @param {object} context
 * @param {string|object} value
 * @param {string} label human readable input name for the error message
 * @returns {object|undefined}
 */
function parseJsonObject(context, value, label) {

    if (value === null || value === undefined || value === '') {
        return undefined;
    }
    let parsed = value;
    if (typeof value === 'string') {
        if (!value.trim()) {
            return undefined;
        }
        try {
            parsed = JSON.parse(value);
        } catch (err) {
            throw new context.CancelError(`${label} must be a valid JSON object, e.g. {"plan": "pro"}.`);
        }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new context.CancelError(`${label} must be a JSON object, e.g. {"plan": "pro"}.`);
    }
    return parsed;
}

/**
 * Convert a date-time input (ISO string, Date or UNIX seconds) to UNIX seconds.
 * @param {object} context
 * @param {string|number|Date} value
 * @param {string} label
 * @returns {number}
 */
function toUnixSeconds(context, value, label) {

    if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value.trim()))) {
        return Number(value);
    }
    const ms = new Date(value).getTime();
    if (Number.isNaN(ms)) {
        throw new context.CancelError(`${label} must be a date, e.g. 2026-12-31T09:00:00Z.`);
    }
    return Math.floor(ms / 1000);
}

/**
 * The admin who performs an action: the given one, or the admin of the connected account.
 * @param {object} context
 * @param {string} [adminId]
 * @returns {string}
 */
function resolveAdminId(context, adminId) {

    const id = adminId || context.auth?.profileInfo?.id || context.profileInfo?.id;
    if (!id) {
        throw new context.CancelError('Admin ID is required!');
    }
    return String(id);
}

module.exports = {
    API_BASE_URL,
    API_VERSION,
    SEARCH_PAGE_SIZE,
    POLL_WINDOW_SECONDS,
    authHeaders,
    apiRequest,
    searchNewest,
    createdInWindowFilter,
    pollNewest,
    callEndpointCached,
    parseJsonObject,
    toUnixSeconds,
    resolveAdminId
};
