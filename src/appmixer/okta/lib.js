'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Okta Management API: https://developer.okta.com/docs/api/openapi/okta-management/
// Every customer has their own org host (https://acme.okta.com) and the API lives under /api/v1.
// API tokens are sent as "Authorization: SSWS <token>":
// https://developer.okta.com/docs/reference/core-okta-api/#authentication

// The org domain becomes the request host and the API token is sent to it, so it is checked as
// typed against Okta's own domains before any URL is built: "evil.example/x?" never reaches a
// request. A custom domain (login.acme.com) fronts the same org, whose API is also served on its
// Okta domain, so only the Okta domain is accepted. The Admin Console domain
// (acme-admin.okta.com) is refused: the API is served on the org domain.
const DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*\.(okta\.com|oktapreview\.com|okta-emea\.com|okta-gov\.com|okta\.mil)$/i;

// Largest page used by Find components and pickers. Users and apps allow at most 200 per page;
// groups allow more, but Okta recommends a smaller page to avoid timeouts.
const PAGE_SIZE = 200;

// System Log polling reads up to 1000 events per request.
const LOG_PAGE_SIZE = 1000;

// Inspector pickers are called in bursts when an inspector opens.
const DEFAULT_LIST_CACHE_TTL = 2 * 60 * 1000;

const DEFAULT_PREFIX = 'okta-objects-export';

// Okta object IDs (users, groups, apps) are alphanumeric, e.g. 00ub0oNGTSWTBKOLGLNR.
const ID_PATTERN = /^[A-Za-z0-9]+$/;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * The origin of an Okta org. Throws before any request when the domain is not an Okta org domain.
 * @param {string} domain e.g. acme.okta.com
 * @returns {string} e.g. https://acme.okta.com
 */
const oktaOrigin = (domain) => {

    if (typeof domain !== 'string' || !DOMAIN_PATTERN.test(domain)) {
        throw new Error(
            'Invalid Okta domain. Enter the domain of your Okta org only, e.g. "acme.okta.com" ' +
            '(no https://, no path).'
        );
    }
    if (/-admin\./i.test(domain)) {
        throw new Error(
            'Enter the domain of your Okta org, not of its Admin Console: "acme.okta.com" instead of ' +
            '"acme-admin.okta.com".'
        );
    }
    return 'https://' + domain.toLowerCase();
};

/**
 * The origin of the connected account, as a CancelError when the stored domain is invalid.
 */
const accountOrigin = (context) => {

    try {
        return oktaOrigin(context.auth && context.auth.domain);
    } catch (err) {
        throw new context.CancelError(err.message);
    }
};

/**
 * The credential header of an API token.
 * @param {{apiToken: string}} auth
 */
const authHeaders = (auth) => {

    const token = String((auth && auth.apiToken) || '').trim();
    return {
        'Authorization': 'SSWS ' + token,
        'Accept': 'application/json'
    };
};

/**
 * Milliseconds to wait after a 429. Okta sends X-Rate-Limit-Reset (epoch seconds of the reset).
 */
const retryDelay = (headers, attempt) => {

    const reset = parseInt((headers || {})['x-rate-limit-reset'], 10);
    if (Number.isFinite(reset)) {
        const ms = reset * 1000 - Date.now();
        if (ms > 0) {
            return ms + 500;
        }
    }
    return 2000 * Math.pow(2, attempt);
};

/**
 * context.httpRequest against the account's Okta org with the credential, and a retry on 429.
 * @param {object} context
 * @param {{method?: string, path?: string, url?: string, params?: object, data?: *, headers?: object}} options
 *   path is relative to the org origin (e.g. '/api/v1/users'); url is an absolute URL that must be
 *   on the org origin (a "next" link Okta returned).
 */
const request = async (context, options, { maxRetries = 2 } = {}) => {

    const { path, url, headers = {}, ...rest } = options;
    const origin = accountOrigin(context);
    let target;
    if (url) {
        const parsed = new URL(url);
        if (parsed.origin !== origin || parsed.username || parsed.password) {
            throw new context.CancelError('Refusing to call ' + parsed.origin + ': it is not the connected Okta org.');
        }
        target = parsed.toString();
    } else {
        target = origin + path;
    }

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
                const waitMs = retryDelay(err.response.headers, attempt);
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
 * An Okta object ID for a URL path or a filter expression. Refuses anything but letters and
 * digits, so user input cannot change the path or the filter.
 */
const requireId = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        throw new context.CancelError(label + ' is required!');
    }
    const text = String(value).trim();
    if (!ID_PATTERN.test(text)) {
        throw new context.CancelError(label + ' must be an Okta ID (letters and digits), got "' + value + '".');
    }
    return text;
};

/**
 * A user ID or login for GET /api/v1/users/{id}: Okta accepts the ID, the login or the login
 * short name there. Encoded for the path.
 */
const requireUserKey = (context, value, label) => {

    if (value === undefined || value === null || String(value).trim() === '') {
        throw new context.CancelError(label + ' is required!');
    }
    return encodeURIComponent(String(value).trim());
};

/**
 * A quoted string value for an Okta filter expression: profile.login eq "jane@example.com".
 */
const filterValue = (value) => {

    return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
};

/**
 * The URL of the "next" relation of a Link header, or null.
 */
const nextLink = (headers) => {

    const raw = (headers && (headers.link || headers.Link)) || '';
    const links = Array.isArray(raw) ? raw.join(',') : String(raw);
    const match = links.match(/<([^>]+)>\s*;\s*rel="next"/);
    return match ? match[1] : null;
};

/**
 * One page of a list endpoint (Okta lists are plain JSON arrays).
 * @returns {Promise<{items: object[], next: string|null}>}
 */
const listPage = async (context, path, params = {}) => {

    const response = await request(context, { method: 'GET', path, params });
    return {
        items: Array.isArray(response.data) ? response.data : [],
        next: nextLink(response.headers)
    };
};

/**
 * listPage for inspector sources: cached per account, endpoint and query, behind a lock so a
 * burst of designer calls makes one request.
 */
const listPageCached = async (context, path, params = {}) => {

    const key = 'okta-source-' + hash({
        domain: context.auth.domain,
        apiToken: context.auth.apiToken,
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
 * Drop undefined values, nulls and empty strings so request bodies only carry what the user set.
 */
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
 * Parse a textarea JSON input. Empty input means "nothing"; an object is passed through.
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

// Standard profile attributes the user components expose as inputs.
const PROFILE_FIELDS = [
    'login', 'email', 'firstName', 'lastName', 'displayName', 'secondEmail', 'mobilePhone',
    'title', 'department', 'organization', 'employeeNumber'
];

/**
 * The profile object of a create or update request: the standard fields the user set, merged
 * over the "Additional Profile Attributes" JSON (custom attributes).
 */
const buildProfile = (context, content) => {

    const additional = parseJsonInput(context, content.additionalProfile, 'Additional Profile Attributes');
    if (additional !== undefined && (typeof additional !== 'object' || Array.isArray(additional))) {
        throw new context.CancelError('Additional Profile Attributes must be a JSON object.');
    }
    const standard = {};
    for (const field of PROFILE_FIELDS) {
        standard[field] = content[field];
    }
    return { ...(additional || {}), ...compact(standard) };
};

// Output mapping ----------------------------------------------------------------------------
// Links, embedded resources and credentials are left out of the outputs: they carry nothing a
// flow needs (credentials only tell which kind of password exists).

const mapUser = (user) => {

    const result = {
        id: user.id,
        status: user.status,
        created: user.created,
        activated: user.activated,
        statusChanged: user.statusChanged,
        lastLogin: user.lastLogin,
        lastUpdated: user.lastUpdated,
        passwordChanged: user.passwordChanged,
        profile: user.profile || {}
    };
    if (user.transitioningToStatus) {
        result.transitioningToStatus = user.transitioningToStatus;
    }
    return result;
};

const mapGroup = (group) => {

    return {
        id: group.id,
        type: group.type,
        created: group.created,
        lastUpdated: group.lastUpdated,
        lastMembershipUpdated: group.lastMembershipUpdated,
        profile: group.profile || {}
    };
};

const mapApplication = (app) => {

    return {
        id: app.id,
        name: app.name,
        label: app.label,
        status: app.status,
        signOnMode: app.signOnMode,
        created: app.created,
        lastUpdated: app.lastUpdated
    };
};

const mapAppUser = (appUser, appId) => {

    return {
        id: appUser.id,
        appId,
        scope: appUser.scope,
        status: appUser.status,
        syncState: appUser.syncState,
        externalId: appUser.externalId,
        created: appUser.created,
        lastUpdated: appUser.lastUpdated,
        statusChanged: appUser.statusChanged,
        credentials: { userName: (appUser.credentials && appUser.credentials.userName) || null }
    };
};

const mapTarget = (target) => {

    if (!target) {
        return null;
    }
    return {
        id: target.id,
        type: target.type,
        alternateId: target.alternateId,
        displayName: target.displayName
    };
};

/**
 * A System Log event as the triggers emit it: the event, its actor, and the user (and group)
 * it is about, picked out of the target list.
 */
const mapEvent = (event, { withGroup = false } = {}) => {

    const targets = Array.isArray(event.target) ? event.target : [];
    const result = {
        uuid: event.uuid,
        published: event.published,
        eventType: event.eventType,
        displayMessage: event.displayMessage,
        severity: event.severity,
        outcome: {
            result: (event.outcome && event.outcome.result) || null,
            reason: (event.outcome && event.outcome.reason) || null
        },
        actor: mapTarget(event.actor) || {},
        user: mapTarget(targets.find(target => target.type === 'User')) || {}
    };
    if (withGroup) {
        result.group = mapTarget(targets.find(target => target.type === 'UserGroup')) || {};
    }
    result.target = targets.map(mapTarget);
    return result;
};

// Users -------------------------------------------------------------------------------------

const getUser = async (context, userKey) => {

    const { data } = await request(context, { method: 'GET', path: '/api/v1/users/' + userKey });
    return data;
};

// System Log polling (triggers) -------------------------------------------------------------
// Event hooks would need a verification handshake while the flow starts and an org allows only
// a few of them, so the triggers poll the System Log. A polling request (since, no until,
// sortOrder ASCENDING) returns events in the order Okta commits them and always carries a "next"
// link; following that link is how Okta documents consuming the log as a stream.
// https://developer.okta.com/docs/reference/system-log-query/

/**
 * The System Log filter of a trigger: one event type, successful outcomes only, optionally one
 * target (a group). targetId must have passed requireId().
 */
const eventFilter = (eventType, { targetId } = {}) => {

    let filter = 'eventType eq "' + eventType + '" and outcome.result eq "SUCCESS"';
    if (targetId) {
        filter += ' and target.id eq "' + targetId + '"';
    }
    return filter;
};

/**
 * One page of System Log events: the shared request of tick() and test().
 * @param {object} context
 * @param {{url?: string, params?: object}} query a "next" link to follow, or query parameters
 * @returns {Promise<{events: object[], next: string|null}>}
 */
const requestEvents = async (context, { url, params } = {}) => {

    const response = url
        ? await request(context, { method: 'GET', url })
        : await request(context, { method: 'GET', path: '/api/v1/logs', params });
    return {
        events: Array.isArray(response.data) ? response.data : [],
        next: nextLink(response.headers)
    };
};

// At most this many pages are read per tick; the cursor is saved after each page, so the next
// tick continues where this one stopped.
const MAX_PAGES_PER_TICK = 5;

// UUIDs of the most recent events are kept to drop an event the cursor returns again.
const SEEN_LIMIT = 200;

/**
 * Poll the System Log for new events of a trigger and emit them in the order Okta committed them.
 * @param {object} context
 * @param {{filter: string, map: function(object): object}} options
 */
const pollEvents = async (context, { filter, map }) => {

    let lock;
    try {
        lock = await context.lock('okta-poll-' + context.componentId, {
            ttl: 5 * 60 * 1000,
            maxRetryCount: 0
        });
    } catch (err) {
        // Another tick of this trigger is still running.
        return;
    }

    try {
        const state = context.state || {};
        // The cursor (Okta's "next" link) belongs to the filter it was opened with: when the
        // trigger's configuration changed, start again from now.
        const sameFilter = state.filter === filter;
        let cursor = sameFilter ? state.next || null : null;
        const since = (sameFilter && state.since) || new Date().toISOString();
        let seen = sameFilter && Array.isArray(state.seen) ? state.seen : [];

        for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
            const { events, next } = await requestEvents(context, cursor
                ? { url: cursor }
                : { params: { since, filter, sortOrder: 'ASCENDING', limit: LOG_PAGE_SIZE } });

            const known = new Set(seen);
            for (const event of events) {
                if (event.uuid && known.has(event.uuid)) {
                    continue;
                }
                await context.sendJson(map(event), 'out');
                if (event.uuid) {
                    known.add(event.uuid);
                    seen.push(event.uuid);
                }
            }
            seen = seen.slice(-SEEN_LIMIT);

            // A polling request always returns a next link. Without one, keep the current
            // position and ask again on the next tick.
            if (next) {
                cursor = next;
            }
            await context.saveState({ filter, since, next: cursor, seen });

            if (!next || events.length < LOG_PAGE_SIZE) {
                break;
            }
        }
    } finally {
        await lock.unlock();
    }
};

/**
 * start() of a polling trigger: events from this moment on are new.
 */
const startPolling = async (context, filter) => {

    return context.saveState({ filter, since: new Date().toISOString(), next: null, seen: [] });
};

/**
 * Flow Test Mode: the newest matching event of the last 7 days (Okta's default window), read
 * with the same request the trigger uses. Read-only, no state. Null when there is none.
 */
const latestEvent = async (context, filter) => {

    const { events } = await requestEvents(context, {
        params: { filter, sortOrder: 'DESCENDING', limit: 1 }
    });
    return events.length ? events[0] : null;
};

// outputType helpers ------------------------------------------------------------------------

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

    DOMAIN_PATTERN,
    PAGE_SIZE,
    LOG_PAGE_SIZE,
    oktaOrigin,
    accountOrigin,
    authHeaders,
    request,
    requireId,
    requireUserKey,
    filterValue,
    nextLink,
    listPage,
    listPageCached,
    compact,
    parseJsonInput,
    buildProfile,
    mapUser,
    mapGroup,
    mapApplication,
    mapAppUser,
    mapEvent,
    getUser,
    eventFilter,
    requestEvents,
    pollEvents,
    startPolling,
    latestEvent,
    csvCell,
    toCsv,

    /**
     * Resolve a user supplied endpoint (relative path or absolute URL) against the account's
     * Okta org and refuse anything that would send the API token somewhere else.
     * Relative paths are relative to https://{domain}; "/users" is read as "/api/v1/users".
     */
    resolveApiUrl(context, url) {

        const origin = accountOrigin(context);
        const text = String(url).trim();
        const absolute = /^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('//');
        let candidate = text;
        if (!absolute) {
            candidate = text.startsWith('/') ? text : '/' + text;
            if (!/^\/(api|oauth2)\//.test(candidate)) {
                candidate = '/api/v1' + candidate;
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
