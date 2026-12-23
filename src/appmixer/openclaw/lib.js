'use strict';

const crypto = require('crypto');

// Every route of the Flow Bridge plugin for OpenClaw (openclaw-flow-bridge) lives under this prefix
const PLUGIN_PATH = '/plugins/flow-bridge';
// The echo of a call (its own ID, the agent or task, the correlation ID) rides in the callback
// URL, not in component state: one component has one webhook URL for all its calls, and the
// result can arrive before a state write after the call would have committed.
const ECHO_PARAM = 'echo';
// The echo is signed with a key derived from the plugin secret and the component ID, so a caller
// who did not get the URL from this component cannot make Done or Progress fire. Derived, not
// kept in state: stopping a flow wipes its state, and runs started before keep reporting.
const SIGNATURE_PARAM = 'sig';

/**
 * A CancelError when a component context is at hand (a bad input or account value does not
 * get better on retry), a plain Error in auth.js.
 * @param {object} [context]
 * @param {string} message
 */
function failure(context, message) {

    return context && context.CancelError ? new context.CancelError(message) : new Error(message);
}

/**
 * The reason in a plugin error response (`{ ok: false, error }`), or the first line of a plain
 * text answer from a proxy.
 * @param {object} error error thrown by context.httpRequest
 * @returns {string}
 */
function errorText(error) {

    const data = error.response && error.response.data;
    if (data && typeof data === 'object') {
        return String(data.error || data.message || JSON.stringify(data)).slice(0, 500);
    }
    return String(data || error.message || '').split('\n')[0].slice(0, 500);
}

function sign(secret, value) {

    return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

function signingKey(context) {

    const secret = (context.auth || {}).secret;
    return secret ? sign(secret, `appmixer.openclaw:${context.componentId}`) : null;
}

function signatureMatches(key, raw, signature) {

    if (!key || typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) return false;
    const expected = Buffer.from(sign(key, raw), 'hex');
    const actual = Buffer.from(signature, 'hex');
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function text(value) {

    return value === undefined || value === null ? '' : String(value);
}

module.exports = {

    PLUGIN_PATH,

    /**
     * The origin of the gateway the account points at. The plugin secret is sent to it, so it
     * must be an https URL with no credentials in it; any path, query or fragment typed into
     * the field is dropped.
     * @param {string} value the Gateway URL account field
     * @param {object} [context] component context, for CancelError
     * @returns {string} e.g. https://openclaw.example.com
     */
    gatewayOrigin(value, context) {

        let parsed;
        try {
            parsed = new URL(String(value || '').trim());
        } catch (error) {
            throw failure(context, `Gateway URL is not a valid URL: ${value}`);
        }
        if (parsed.protocol !== 'https:') {
            throw failure(context, 'Gateway URL must use https: the plugin secret travels with every request.');
        }
        if (parsed.username || parsed.password) {
            throw failure(context, 'Gateway URL must not contain credentials.');
        }
        return parsed.origin;
    },

    /**
     * The one place that turns the account into request headers.
     * @param {object} auth the account (context.auth in a component, the context in auth.js)
     * @returns {object}
     */
    authHeaders(auth) {

        return { 'Authorization': `Bearer ${auth.secret}` };
    },

    /**
     * A request to a route of the plugin. Answers a retry cannot fix (bad secret, no plugin, a
     * request the plugin refused) become a CancelError with the plugin's own reason; throttling
     * and outages are rethrown so the engine retries them.
     * @param {object} context component context
     * @param {object} options
     * @param {string} [options.method]
     * @param {string} options.path e.g. /run
     * @param {object} [options.data]
     * @returns {Promise<object>} the response body
     */
    async pluginRequest(context, { method = 'GET', path, data }) {

        const url = module.exports.gatewayOrigin(context.auth.gatewayUrl, context) + PLUGIN_PATH + path;
        try {
            const headers = module.exports.authHeaders(context.auth);
            const response = await context.httpRequest({ method, url, headers, data });
            return response.data;
        } catch (error) {
            const status = error.response && error.response.status;
            const reason = errorText(error);
            if (status === 401) {
                throw new context.CancelError('The gateway rejected the plugin secret (HTTP 401). Reconnect the account with the current secret.');
            }
            if (status === 404 && !(error.response.data && error.response.data.ok === false)) {
                throw new context.CancelError(
                    // eslint-disable-next-line max-len
                    `No Flow Bridge plugin at ${url} (HTTP 404). Install and enable the openclaw-flow-bridge plugin on the gateway, and check that a reverse proxy forwards ${PLUGIN_PATH}/.`
                );
            }
            if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
                throw new context.CancelError(`The gateway refused the request (HTTP ${status}): ${reason}`);
            }
            throw new Error(status ? `OpenClaw gateway answered HTTP ${status}: ${reason}` : `OpenClaw gateway unreachable: ${error.message}`);
        }
    },

    /**
     * Start a job on the plugin with this component's signed callback URL, and send Out.
     * @param {object} context component context
     * @param {object} request the /run body without callbackUrl
     * @param {object} echo what Progress and Done repeat: { agent } or { task }, correlationId
     */
    async startJob(context, request, echo) {

        const key = signingKey(context);
        if (!key) {
            throw new context.CancelError('The account has no plugin secret: reconnect the OpenClaw account.');
        }
        const signed = { ...echo, callId: crypto.randomUUID() };
        const raw = JSON.stringify(signed);
        const base = context.getWebhookUrl();
        const separator = base.indexOf('?') === -1 ? '?' : '&';
        const callbackUrl = `${base}${separator}${ECHO_PARAM}=${encodeURIComponent(raw)}&${SIGNATURE_PARAM}=${sign(key, raw)}`;

        const data = await module.exports.pluginRequest(context, { method: 'POST', path: '/run', data: { ...request, callbackUrl } });
        if (!data || !data.jobId) {
            // Without a job ID nothing links the run to this flow: fail instead of a silent Done
            throw new context.CancelError('The gateway accepted the request but returned no job ID, so no result can come back.');
        }
        return context.sendJson({
            jobId: data.jobId,
            runId: text(data.runId),
            sessionKey: text(data.sessionKey),
            ...echo
        }, 'out');
    },

    /**
     * The plugin reporting back: Progress for `"final": false`, Done for the result. Anything
     * can POST to the webhook URL; only the URL this component handed out carries an echo with
     * a valid signature.
     * @param {object} context component context
     */
    async handleCallback(context) {

        const content = context.messages.webhook.content || {};
        const query = content.query || {};
        const raw = query[ECHO_PARAM];
        let echo = null;
        if (typeof raw === 'string' && signatureMatches(signingKey(context), raw, query[SIGNATURE_PARAM])) {
            try {
                echo = JSON.parse(raw);
            } catch (error) {
                echo = null;
            }
        }
        const body = content.data && typeof content.data === 'object' && !Array.isArray(content.data) ? content.data : null;
        if (!echo || typeof echo !== 'object' || !body || !body.jobId) {
            await context.log({ step: 'ignored-callback', reason: 'no valid signature, or no job ID in the body' });
            return context.response({ ok: false, error: 'unknown job' }, 403);
        }

        // callId only makes each URL unique; it is not repeated on the ports
        const repeat = { ...echo };
        delete repeat.callId;
        try {
            if (body.final === false) {
                await context.sendJson({
                    jobId: text(body.jobId),
                    ...repeat,
                    message: text(body.message),
                    data: body.data === undefined ? null : body.data
                }, 'progress');
            } else {
                await context.sendJson({
                    jobId: text(body.jobId),
                    runId: text(body.runId),
                    ...repeat,
                    status: text(body.status) || 'ok',
                    output: text(body.output),
                    result: body.result === undefined ? null : body.result,
                    error: text(body.error)
                }, 'done');
            }
        } finally {
            // Acknowledge even if the emit threw: without a 2xx the plugin retries, and the
            // retry re-runs whatever just failed.
            await context.response({ ok: true });
        }
    },

    /**
     * GET /info of the plugin (agents and tasks), cached for the dropdowns.
     * @param {object} context component context
     * @returns {Promise<{ agents: string[], tasks: object[] }>}
     */
    async getInfo(context) {

        const key = 'openclaw-info-' + crypto.createHash('sha256')
            .update(JSON.stringify({ gatewayUrl: context.auth.gatewayUrl, secret: context.auth.secret }))
            .digest('hex');
        let lock;
        try {
            lock = await context.lock(key);
            const cached = await context.staticCache.get(key);
            if (cached) return cached;
            const data = await module.exports.pluginRequest(context, { path: '/info' });
            const info = {
                agents: Array.isArray(data && data.agents) ? data.agents : [],
                tasks: Array.isArray(data && data.tasks) ? data.tasks : []
            };
            await context.staticCache.set(key, info, context.config.listCacheTTL || (2 * 60 * 1000));
            return info;
        } finally {
            if (lock) await lock.unlock();
        }
    },

    /**
     * A whole number of seconds from an optional input.
     * @param {object} context component context
     * @param {*} value
     * @param {string} label
     * @returns {number|undefined}
     */
    seconds(context, value, label) {

        if (value === undefined || value === null || value === '') return undefined;
        const number = Number(value);
        if (!Number.isInteger(number) || number < 1) {
            throw new context.CancelError(`${label} must be a whole number of seconds.`);
        }
        return number;
    },

    /**
     * Resolve a user supplied endpoint (relative path or absolute URL) against the gateway
     * origin and refuse anything that would send the plugin secret somewhere else.
     *
     * Resolving through the WHATWG URL parser and comparing the resulting origin also rejects
     * protocol-relative input such as `//example.com/x`, which would otherwise silently resolve
     * to a foreign host.
     * @param {object} context Appmixer component context
     * @param {string} url relative path (e.g. '/plugins/flow-bridge/info') or absolute URL on the gateway
     * @returns {string} absolute URL on the gateway
     */
    resolveApiUrl(context, url) {

        const origin = module.exports.gatewayOrigin(context.auth.gatewayUrl, context);
        const candidate = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
            ? url
            : `${url.startsWith('/') ? '' : '/'}${url}`;

        let parsed;
        try {
            parsed = new URL(candidate, origin);
        } catch (error) {
            throw new context.CancelError(`API Endpoint Path is not a valid URL: ${url}`);
        }

        if (parsed.username || parsed.password) {
            throw new context.CancelError('API Endpoint Path must not contain credentials.');
        }

        if (parsed.origin !== origin) {
            throw new context.CancelError(`API Endpoint Path must target ${origin}, got ${parsed.origin}.`);
        }

        return parsed.toString();
    },

    /**
     * Parse a textarea JSON input. Empty input means "no body"; an object is passed through
     * (the designer may already have parsed a variable).
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string|object} value raw input
     * @param {string} label human readable input name for the error message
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

    /**
     * Convert a key-value inspector input into a plain object.
     * The Designer stores the rows as the JSON string of an object
     * ('{"Accept":"application/json"}'). A plain object and an array of
     * {key, value} rows (also as a JSON string) are accepted too, for values
     * mapped from a variable. Accepting only the array form silently drops
     * every row the user set.
     * @param {string|object|Array<{key: string, value: *}>} value
     * @param {string} [label]
     * @returns {object}
     */
    kvToObject(value, label = 'Request Headers and Query Parameters') {

        let input = value;
        if (typeof input === 'string') {
            if (!input.trim()) {
                return {};
            }
            try {
                input = JSON.parse(input);
            } catch (error) {
                throw new Error(`${label} must be a JSON object of key-value pairs.`);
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
};
