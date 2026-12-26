'use strict';

const pathModule = require('path');

// The domain is typed by the user and becomes the request host, and the API key is sent to that
// host - so anything but a plain Freshdesk subdomain (letters, digits, hyphens) is rejected.
// Checked as typed, not normalized: components build their URLs from the stored value.
const SUBDOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*$/i;

// Hard timeout of every Freshdesk API request, so a hung call cannot hold a trigger's tick (and
// its lock) open indefinitely.
const HTTP_TIMEOUT = 30 * 1000;

// Polling triggers read at most this many pages (100 tickets each) per tick and continue on the
// next tick. Without a cap, a backlog made every tick walk to the last page, and a tick that never
// got there (rate limit, timeout) replayed the same backlog forever.
const MAX_PAGES_PER_TICK = 10;

// TTL of a trigger's tick lock. Re-armed before every API call, so it only has to cover one
// request (HTTP_TIMEOUT) plus the emits in between.
const LOCK_TTL = 60 * 1000;

// While emitting, re-arm the lock once this much of the TTL has elapsed since the last extension
// (sendJson() and saveState() have no timeout of their own).
const LOCK_REARM_AFTER = LOCK_TTL / 3;

// Raised when the tick lock could no longer be extended: the tick stops instead of carrying on
// without mutual exclusion. Progress is saved per page, so the next tick resumes from there.
class LockLostError extends Error {}

/**
 * @param {string} domain - e.g. "example" for example.freshdesk.com
 * @return {string} https origin of the Freshdesk account
 * @throws Error
 */
function freshdeskOrigin(domain) {

    if (typeof domain !== 'string' || !SUBDOMAIN_PATTERN.test(domain)) {
        throw new Error('Invalid Freshdesk domain. Enter the subdomain only, e.g. "example" for example.freshdesk.com.');
    }
    return `https://${domain}.freshdesk.com`;
}

/**
 * Authenticated Freshdesk API request via context.httpRequest (replaces the axios dependency).
 * Centralizes base URL, Basic auth (apiKey:X) and default JSON content type so every component
 * issues requests the same way. Returns the raw response ({ data, status, headers }) — the same
 * shape call sites previously consumed from axios.
 * @param {object} context - Appmixer component context
 * @param {object} opts
 * @param {string} [opts.method='GET'] - HTTP method
 * @param {string} opts.url - absolute URL, or a path starting with '/' appended to the /api/v2 base
 * @param {object} [opts.params] - query params
 * @param {*} [opts.data] - request body (plain object or a form-data instance)
 * @param {object} [opts.headers] - extra headers (e.g. formData.getHeaders())
 * @param {string} [opts.responseType] - e.g. 'stream'
 * @returns {Promise<object>} response with { data, status, headers }
 */
async function apiCall(context, { method = 'GET', url, params, data, headers = {}, responseType } = {}) {

    const baseUrl = `${freshdeskOrigin(context.auth.domain)}/api/v2`;
    const targetUrl = /^https?:\/\//.test(url) ? url : `${baseUrl}${url}`;
    const credentials = Buffer.from(`${context.auth.apiKey}:X`).toString('base64');
    const hasContentType = Object.keys(headers).some(name => name.toLowerCase() === 'content-type');

    const options = {
        method,
        url: targetUrl,
        timeout: HTTP_TIMEOUT,
        headers: {
            Authorization: `Basic ${credentials}`,
            ...(hasContentType ? {} : { 'Content-Type': 'application/json' }),
            ...headers
        }
    };
    if (params) options.params = params;
    if (data !== undefined) options.data = data;
    if (responseType) options.responseType = responseType;

    return context.httpRequest(options);
}

/**
 * Map a raw Freshdesk ticket into the output `fields` object emitted by the ticket triggers
 * (NewTicket / UpdatedTicket). Single source of truth for the trigger output shape so the
 * triggers and their test() methods can never drift apart.
 * @param {object} ticket - raw ticket from the Freshdesk API
 * @param {string[]} [normalizedEmbed] - embed fields requested by the component
 * @returns {object}
 */
function mapTicket(ticket, normalizedEmbed = []) {

    const fields = {
        id: ticket.id,
        createdAt: ticket.created_at,
        updatedAt: ticket.updated_at,
        dueBy: ticket.due_by,
        frDueBy: ticket.fr_due_by,
        subject: ticket.subject,
        type: ticket.type,
        source: ticket.source,
        sourceInfo: ticket.source_info || null,
        status: ticket.status,
        priority: ticket.priority,
        agentId: ticket.responder_id,
        groupId: ticket.group_id,
        emailConfigId: ticket.email_config_id,
        productId: ticket.product_id,
        tags: ticket.tags,
        customFields: ticket.custom_fields,
        ticketJson: ticket
    };

    if (normalizedEmbed.includes('requester') && ticket.requester) {
        fields.requesterId = ticket.requester.id;
        fields.requesterName = ticket.requester.name;
        fields.requesterEmail = ticket.requester.email;
    }
    if (normalizedEmbed.includes('description')) {
        fields.description = ticket.description_text;
    }

    return fields;
}

/**
 * Fetch one page of tickets and map them to the trigger output shape. Shared by the polling
 * triggers' tick() AND test() so the request, mapping and pagination parsing live in one place.
 * @param {object} context
 * @param {URLSearchParams|string} urlOrParams - query params (first page) or an absolute next-page URL
 * @param {string[]} [normalizedEmbed]
 * @returns {Promise<{ records: object[], nextUrl: (string|null) }>}
 */
async function requestTickets(context, urlOrParams, normalizedEmbed = []) {

    const url = typeof urlOrParams === 'string'
        ? urlOrParams
        : `/tickets?${urlOrParams.toString()}`;

    const res = await apiCall(context, { url });
    const records = (res.data || []).map(ticket => mapTicket(ticket, normalizedEmbed));

    return { records, nextUrl: nextPageUrl(res) };
}

/**
 * The `Link: <...>; rel="next"` URL of a Freshdesk list response, or null on the last page.
 * @param {object} res - response of apiCall()
 * @returns {string|null}
 */
function nextPageUrl(res) {

    const match = ((res.headers && res.headers.link) || '').match(/<([^>]+)>;\s*rel="next"/);
    return match ? match[1] : null;
}

/**
 * Where a polling trigger continues a page walk an earlier tick did not finish: the saved next-page
 * URL, one page back. Records can shift by a few positions between ticks (a ticket updated or
 * deleted meanwhile); re-reading one page covers that, and the trigger's cursor skips what was
 * already emitted. Returns null (start from the first page) for anything that is not a ticket list
 * URL of this Freshdesk account.
 * @param {object} context
 * @param {string} [url] - next-page URL saved by the previous tick
 * @returns {string|null}
 */
function resumePageUrl(context, url) {

    if (typeof url !== 'string' || !url) return null;
    let parsed;
    try {
        parsed = new URL(url);
    } catch (err) {
        return null;
    }
    if (parsed.origin !== freshdeskOrigin(context.auth.domain) || parsed.pathname !== '/api/v2/tickets') {
        return null;
    }
    const page = parseInt(parsed.searchParams.get('page'), 10);
    if (page > 1) {
        parsed.searchParams.set('page', String(page - 1));
    }
    return parsed.toString();
}

/**
 * Bounded page walk of a polling trigger. Reads at most `maxPages` pages of `/tickets`, re-arms the
 * tick lock before every request and saves progress after every page, so a tick that fails or is
 * capped midway never replays the pages it already emitted: the next tick continues from there.
 * @param {object} context
 * @param {object} lease - from acquireTickLock()
 * @param {object} opts
 * @param {string} opts.firstUrl - first page, used when there is nothing to resume
 * @param {string} [opts.resumeUrl] - next-page URL the previous tick saved
 * @param {number} [opts.maxPages=MAX_PAGES_PER_TICK]
 * @param {function(object[]): Promise<void>} opts.processPage - receives the raw tickets of a page
 * @param {function((string|null)): Promise<void>} opts.saveProgress - receives the next-page URL,
 *   null once the last page was read
 */
async function walkTicketPages(context, lease, {
    firstUrl,
    resumeUrl,
    maxPages = MAX_PAGES_PER_TICK,
    processPage,
    saveProgress
}) {

    let url = resumePageUrl(context, resumeUrl) || firstUrl;
    for (let page = 0; url && page < maxPages; page++) {
        await lease.extend();
        const res = await apiCall(context, { url });
        url = nextPageUrl(res);
        await processPage(Array.isArray(res.data) ? res.data : []);
        await saveProgress(url);
    }
}

/**
 * Take the per-component tick lock without waiting. Returns null when another tick of the same
 * component still holds it: that tick is already working through the pages, so this one is
 * skipped instead of walking the same pages and emitting the same tickets again.
 * @param {object} context
 * @returns {Promise<object|null>} lease with extend(), extendIfStale() and release()
 */
async function acquireTickLock(context) {

    let lock;
    try {
        lock = await context.lock(context.componentId, { ttl: LOCK_TTL, maxRetryCount: 0 });
    } catch (err) {
        await context.log({ step: 'tick-skipped', reason: 'Previous tick is still running.', error: err.message });
        return null;
    }

    let armedAt = Date.now();

    const extend = async () => {
        try {
            await lock.extend(LOCK_TTL);
        } catch (err) {
            throw new LockLostError(`Cannot extend the Freshdesk trigger lock: ${err.message}`);
        }
        armedAt = Date.now();
    };

    return {
        extend,
        async extendIfStale() {
            if (Date.now() - armedAt >= LOCK_REARM_AFTER) {
                await extend();
            }
        },
        // Never throws: must not mask an error already propagating out of tick().
        async release() {
            try {
                await lock.unlock();
            } catch (err) {
                try {
                    await context.log({ step: 'unlock-failed', error: err.message });
                } catch (logErr) {
                    // nothing else to do
                }
            }
        }
    };
}

/**
 * Run a polling trigger's tick body under the tick lock. Skips the tick when the lock is held,
 * and ends it quietly (progress is already saved) when the lock was lost midway.
 * @param {object} context
 * @param {function(object): Promise<void>} body - receives the lease
 */
async function withTickLock(context, body) {

    const lease = await acquireTickLock(context);
    if (!lease) return;
    try {
        await body(lease);
    } catch (err) {
        if (!(err instanceof LockLostError)) throw err;
        await context.log({ step: 'tick-stopped', reason: err.message });
    } finally {
        await lease.release();
    }
}

/**
 * Remove undefined/null keys from body object.
 * Preserves falsy values like false, 0, and empty string.
 * @param {Object} body
 * @returns {Object}
 */
const trimUndefined = (body) => {

    const result = {};
    Object.keys(body).forEach(key => {
        if (body[key] !== undefined && body[key] !== null) {
            result[key] = body[key];
        }
    });
    return result;
};

/**
 * Normalize multiselect input (array or string) to array format.
 * Strings are treated as single values or comma-separated lists.
 * @param {string|string[]} input
 * @param {object} context
 * @param {string} fieldName
 * @returns {string[]}
 */
const normalizeMultiselectInput = (input, context, fieldName) => {

    if (Array.isArray(input)) {
        return input;
    } else if (typeof input === 'string') {
        // Handle single string value or comma-separated string
        return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
    } else {
        throw new context.CancelError(`${fieldName} must be a string or an array`);
    }
};

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value
// holding a comma, a double quote or a line break is quoted with inner quotes doubled.
function csvCell(value) {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function toCsv(records) {
    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with
    // a different key order or a missing key stays under the right header.
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
}

/**
 * Send output based on outputType ('first', 'object', 'array', 'file').
 * @param {Object} opts
 * @param {Object} opts.context - Appmixer component context
 * @param {Object[]} opts.records - array of records to output
 * @param {string} opts.outputType - 'first' | 'object' | 'array' | 'file'
 * @param {string} opts.defaultPrefix - filename prefix used for file output
 */
async function sendArrayOutput({ context, records, outputType, defaultPrefix = 'freshdesk-export' }) {

    if (outputType === 'first') {
        if (records.length === 0) {
            throw new context.CancelError('No records available for first output type');
        }
        await context.sendJson(
            { ...records[0], index: 0, count: records.length },
            'out'
        );
    } else if (outputType === 'object') {
        for (let index = 0; index < records.length; index++) {
            await context.sendJson(
                { ...records[index], index, count: records.length },
                'out'
            );
        }
    } else if (outputType === 'array') {
        await context.sendJson({ result: records, count: records.length }, 'out');
    } else if (outputType === 'file') {
        const csvString = toCsv(records);
        const buffer = Buffer.from(csvString, 'utf8');
        const componentName = context.flowDescriptor[context.componentId].label || context.componentId;
        const fileName = `${context.config.outputFilePrefix || defaultPrefix}-${componentName}.csv`;
        const savedFile = await context.saveFileStream(pathModule.normalize(fileName), buffer);
        await context.log({ step: 'File was saved', fileName, fileId: savedFile.fileId });
        await context.sendJson({ fileId: savedFile.fileId }, 'out');
    } else {
        throw new context.CancelError('Unsupported outputType ' + outputType);
    }
}

module.exports = {
    HTTP_TIMEOUT,
    MAX_PAGES_PER_TICK,
    LOCK_TTL,
    LockLostError,
    freshdeskOrigin,
    apiCall,
    nextPageUrl,
    resumePageUrl,
    walkTicketPages,
    acquireTickLock,
    withTickLock,
    mapTicket,
    requestTickets,
    trimUndefined,
    normalizeMultiselectInput,
    toCsv,
    sendArrayOutput
};
