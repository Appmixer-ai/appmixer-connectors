// HTTP routes of the plugin, on the gateway's own HTTP server (auth: "plugin": the plugin checks
// its secret itself). Plain Node request/response objects; the body arrives unparsed.
//
//   GET  <base>/info          agents and tasks a flow may use
//   POST <base>/run           start a job
//   POST <base>/report        a script on the gateway reports a job's result
//   GET  <base>/jobs/<jobId>  the state of a job

import { safeEqual } from './service.js';

export const BASE_PATH = '/plugins/flow-bridge';
const MAX_BODY_BYTES = 256 * 1024;
const BODY_TIMEOUT_MS = 15000;

function send(res, status, body) {
    const payload = JSON.stringify(body);
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(payload);
}

function bearer(req) {
    const header = String(req.headers.authorization || '');
    return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

/** Read a JSON object body, at most MAX_BODY_BYTES; { error } on anything else */
export function readJson(req) {
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return Promise.resolve({ value: req.body });
    return new Promise(resolve => {
        const chunks = [];
        let size = 0;
        let settled = false;
        const done = result => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const timer = setTimeout(() => done({ status: 408, error: 'request body timed out' }), BODY_TIMEOUT_MS);
        req.on('data', chunk => {
            if (settled) return; // past the limit: drain the rest, so the 413 reaches the client
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                chunks.length = 0;
                done({ status: 413, error: `request body is larger than ${MAX_BODY_BYTES} bytes` });
                return;
            }
            chunks.push(chunk);
        });
        req.on('error', error => done({ status: 400, error: error.message }));
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (!text.trim()) return done({ value: {} });
            try {
                const value = JSON.parse(text);
                if (!value || typeof value !== 'object' || Array.isArray(value)) return done({ status: 400, error: 'body must be a JSON object' });
                return done({ value });
            } catch (error) {
                return done({ status: 400, error: 'body is not valid JSON' });
            }
        });
    });
}

/**
 * The handler for every path under BASE_PATH (registered with match: "prefix").
 * @param {import('./service.js').FlowBridge} service
 * @param {object} [logger]
 */
export function createHandler(service, logger) {
    return async function handle(req, res) {
        const url = new URL(req.url || '/', 'http://gateway');
        const path = url.pathname.slice(BASE_PATH.length).replace(/\/+$/, '') || '/';
        const method = String(req.method || 'GET').toUpperCase();
        const token = bearer(req);

        try {
            // /report has its own per-job token, every other route needs the plugin secret
            if (path === '/report') {
                if (method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' }), true;
                const body = await readJson(req);
                if (body.error) return send(res, body.status, { ok: false, error: body.error }), true;
                const result = await service.report(body.value, token);
                return send(res, result.status, result.body), true;
            }

            if (!safeEqual(token, service.config.secret)) {
                return send(res, 401, { ok: false, error: 'unauthorized' }), true;
            }

            if (path === '/info' && method === 'GET') {
                const result = service.info();
                return send(res, result.status, result.body), true;
            }
            if (path === '/run') {
                if (method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' }), true;
                const body = await readJson(req);
                if (body.error) return send(res, body.status, { ok: false, error: body.error }), true;
                const result = await service.run(body.value);
                return send(res, result.status, result.body), true;
            }
            const job = /^\/jobs\/([A-Za-z0-9-]{1,64})$/.exec(path);
            if (job && method === 'GET') {
                const result = service.getJob(job[1]);
                return send(res, result.status, result.body), true;
            }
            return send(res, 404, { ok: false, error: 'not found' }), true;
        } catch (error) {
            if (logger) logger.error(`flow-bridge: ${method} ${path} failed: ${error && error.stack ? error.stack : error}`);
            if (!res.headersSent) send(res, 500, { ok: false, error: 'internal error' });
            return true;
        }
    };
}
