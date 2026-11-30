'use strict';

const crypto = require('crypto');

// An in-memory fake of the Mailkube API (openapi.json 1.8.0), installed as context.httpRequest.
// It answers like axios does: a 2xx resolves { status, headers, data }, anything else rejects
// with error.response. Scheduled emails live in memory, only a `scheduled` email can be
// rescheduled or canceled, and every request is recorded for the assertions.
const ORIGIN = 'https://api.mailkube.com';
const BASE_PATH = '/mta/v1';
const PAGE_SIZE = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const API_KEY = {
    object: 'api_key',
    key_id: 'mk_live_3f9a',
    name: 'Production',
    description: null,
    created_at: '2026-10-01T09:00:00Z',
    last_auth_at: '2026-11-30T08:00:00Z',
    allowed_source_ips: [],
    domain: { name: 'example.com' },
    organization: { name: 'Acme', alias: 'acme' },
    plan: {
        code: '6b1f4c2e-8d3a-4f5b-9c7e-1a2b3c4d5e6f',
        name: 'Launch',
        status: 'active',
        quotas: [{ name: 'emails_per_month', limit: 50000, used: 120, remaining: 49880, period: '2026-11' }]
    }
};

const httpError = (status, name, message, headers = {}) => {

    const error = new Error(`Request failed with status code ${status}`);
    error.response = {
        status,
        headers: { 'content-type': 'application/json', 'x-request-id': 'req_' + crypto.randomBytes(4).toString('hex'), ...headers },
        data: { name, message, statusCode: status }
    };
    return error;
};

const ok = (status, data) => ({ status, headers: { 'content-type': 'application/json', 'x-request-id': 'req_ok' }, data });

const header = (headers, name) => {

    const entry = Object.entries(headers || {}).find(([key]) => key.toLowerCase() === name);
    return entry ? entry[1] : undefined;
};

const LIST_FIELDS = ['id', 'message_id', 'object', 'status', 'scheduled_at', 'created_at', 'batch_id',
    'subject', 'recipients', 'topic', 'tags'];

const listItem = email => Object.fromEntries(LIST_FIELDS.map(field => [field, email[field]]));

/**
 * @param {object} [options]
 * @param {string} [options.apiKey] the only key the fake accepts
 * @param {string} [options.userAgent] when set, any other agent is refused
 * @returns {Function} an async httpRequest(options) with .requests, .scheduled, .sent and .failNext(error)
 */
module.exports = function createFakeMailkubeApi({ apiKey = 'mk_test', userAgent } = {}) {

    const requests = [];
    const scheduled = new Map();
    const sent = [];
    const failures = [];

    const send = (body) => {

        for (const field of ['from', 'to', 'subject']) {
            if (!body[field] || (Array.isArray(body[field]) && !body[field].length)) {
                throw httpError(422, 'validation_error', `${field}: This field is required.`);
            }
        }
        for (const attachment of body.attachments || []) {
            if (attachment.content_type !== undefined && !String(attachment.content_type || '').trim()) {
                throw httpError(422, 'validation_error', 'attachments: content_type may not be blank.');
            }
        }
        const id = crypto.randomUUID();
        const messageId = `<${id}@msg.mailkube.com>`;
        sent.push({ id, body });
        if (!body.scheduled_at) {
            return ok(200, { id, message_id: messageId });
        }
        const email = {
            id,
            message_id: messageId,
            object: 'scheduled_email',
            status: 'scheduled',
            scheduled_at: new Date(body.scheduled_at).toISOString(),
            created_at: new Date().toISOString(),
            batch_id: body.batch_id || null,
            subject: body.subject,
            recipients: body.to.length > 1 ? `${body.to[0]} +${body.to.length - 1}` : body.to[0],
            topic: body.topic || null,
            tags: body.tags || []
        };
        scheduled.set(id, email);
        return ok(202, Object.fromEntries(['id', 'message_id', 'object', 'status', 'scheduled_at', 'batch_id']
            .map(field => [field, email[field]])));
    };

    const list = (query) => {

        const statuses = (query.status || 'scheduled,canceled,failed').split(',');
        const gte = query.scheduled_at_gte ? Date.parse(query.scheduled_at_gte) : -Infinity;
        const lte = query.scheduled_at_lte ? Date.parse(query.scheduled_at_lte) : Infinity;
        const page = Number(query.page || 1);
        const matches = [...scheduled.values()]
            .filter(email => statuses.includes(email.status))
            .filter(email => !query.batch_id || email.batch_id === query.batch_id)
            .filter(email => Date.parse(email.scheduled_at) >= gte && Date.parse(email.scheduled_at) <= lte)
            .sort((a, b) => Date.parse(b.scheduled_at) - Date.parse(a.scheduled_at));
        const steps = {};
        if (page * PAGE_SIZE < matches.length) {
            steps.next = `${ORIGIN}${BASE_PATH}/scheduled-emails?page=${page + 1}`;
        }
        if (page > 1) {
            steps.previous = `${ORIGIN}${BASE_PATH}/scheduled-emails?page=${page - 1}`;
        }
        return ok(200, {
            pagination: { steps, total_count: matches.length, current_page: page },
            data: matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(listItem)
        });
    };

    const pending = (id) => {

        const email = UUID.test(id) && scheduled.get(id);
        if (!email) {
            throw httpError(404, 'scheduled_email_not_found', 'Scheduled email not found.');
        }
        if (email.status !== 'scheduled') {
            throw httpError(422, 'scheduled_email_not_pending', 'The email has already been sent or canceled.');
        }
        return email;
    };

    const inBatch = (batchId) => [...scheduled.values()]
        .filter(email => email.batch_id === batchId && email.status === 'scheduled');

    const route = (method, path, query, body) => {

        if (method === 'GET' && path === '/api-keys/me') {
            return ok(200, API_KEY);
        }
        if (method === 'POST' && path === '/emails') {
            return send(body || {});
        }
        if (method === 'GET' && path === '/scheduled-emails') {
            return list(query);
        }
        const batch = path.match(/^\/scheduled-emails\/batches\/([^/]+)$/);
        if (batch) {
            const batchId = decodeURIComponent(batch[1]);
            if (method === 'PATCH') {
                const emails = inBatch(batchId);
                const scheduledAt = new Date(body.scheduled_at).toISOString();
                emails.forEach(email => (email.scheduled_at = scheduledAt));
                return ok(200, {
                    object: 'scheduled_email.batch',
                    batch_id: batchId,
                    rescheduled_count: emails.length,
                    scheduled_at: scheduledAt
                });
            }
            if (method === 'DELETE') {
                const emails = inBatch(batchId);
                emails.forEach(email => (email.status = 'canceled'));
                return ok(200, { object: 'scheduled_email.batch', batch_id: batchId, canceled_count: emails.length });
            }
        }
        const single = path.match(/^\/scheduled-emails\/([^/]+)$/);
        if (single) {
            const id = decodeURIComponent(single[1]);
            if (method === 'GET') {
                const email = UUID.test(id) && scheduled.get(id);
                if (!email) {
                    throw httpError(404, 'scheduled_email_not_found', 'Scheduled email not found.');
                }
                return ok(200, listItem(email));
            }
            if (method === 'PATCH') {
                const email = pending(id);
                email.scheduled_at = new Date(body.scheduled_at).toISOString();
                if (body.batch_id !== undefined) {
                    email.batch_id = body.batch_id;
                }
                return ok(200, listItem(email));
            }
            if (method === 'DELETE') {
                const email = pending(id);
                email.status = 'canceled';
                return ok(200, { id: email.id, object: 'scheduled_email', status: 'canceled' });
            }
        }
        throw httpError(404, 'not_found', 'Not found.');
    };

    const httpRequest = async (options) => {

        const url = new URL(options.url);
        const query = { ...Object.fromEntries(url.searchParams), ...(options.params || {}) };
        requests.push({
            method: options.method,
            url: options.url,
            path: url.pathname,
            headers: options.headers || {},
            params: options.params,
            query,
            data: options.data
        });

        if (failures.length) {
            throw failures.shift();
        }
        const agent = header(options.headers, 'user-agent');
        if (!agent) {
            throw httpError(400, 'missing_user_agent', 'A User-Agent header is required.');
        }
        if (agent.startsWith('Mozilla/')) {
            throw httpError(403, 'browser_not_allowed', 'Browser requests are not allowed.');
        }
        if (userAgent && agent !== userAgent) {
            throw httpError(400, 'unexpected_user_agent', `Expected User-Agent ${userAgent}, got ${agent}.`);
        }
        if (header(options.headers, 'authorization') !== `Bearer ${apiKey}`) {
            throw httpError(403, 'invalid_api_key', 'API key is invalid.');
        }
        if (url.origin !== ORIGIN || !url.pathname.startsWith(BASE_PATH + '/')) {
            throw httpError(404, 'not_found', 'Not found.');
        }
        return route(options.method || 'GET', url.pathname.slice(BASE_PATH.length), query, options.data);
    };

    httpRequest.requests = requests;
    httpRequest.scheduled = scheduled;
    httpRequest.sent = sent;
    // The next request fails with this error, before any check.
    httpRequest.failNext = (error) => failures.push(error);
    return httpRequest;
};

module.exports.httpError = httpError;
module.exports.API_KEY = API_KEY;
