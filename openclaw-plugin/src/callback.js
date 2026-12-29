// Posting results to the Appmixer component that started a job.
// Appmixer answers a webhook with 5xx now and then (a busy engine, a deploy); a result lost there
// leaves the flow waiting forever, so network errors, 408, 429 and 5xx are retried for a while.
// Any other 4xx is final: the component refused the URL (a bad signature, a deleted flow).

const RETRY_DELAYS_MS = [2000, 5000, 15000, 30000, 60000, 120000, 300000, 300000];
const REQUEST_TIMEOUT_MS = 30000;

function retryable(status) {
    return status === 408 || status === 429 || status >= 500;
}

/**
 * POST a JSON body to a callback URL that was already checked against the allowlist.
 * @param {string} url
 * @param {object} body
 * @param {object} [options]
 * @param {Function} [options.fetchImpl]
 * @param {Function} [options.sleep]
 * @param {number[]} [options.delays]
 * @param {object} [options.logger]
 * @returns {Promise<{ ok: boolean, status?: number, attempts: number, error?: string }>}
 */
export async function postCallback(url, body, options = {}) {
    const fetchImpl = options.fetchImpl || fetch;
    const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const delays = options.delays || RETRY_DELAYS_MS;
    const logger = options.logger;
    const payload = JSON.stringify(body);
    let last = '';
    for (let attempt = 0; attempt <= delays.length; attempt++) {
        if (attempt > 0) await sleep(delays[attempt - 1]);
        try {
            const response = await fetchImpl(url, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: payload,
                redirect: 'error',
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });
            if (response.ok) return { ok: true, status: response.status, attempts: attempt + 1 };
            last = `HTTP ${response.status}`;
            if (!retryable(response.status)) {
                return { ok: false, status: response.status, attempts: attempt + 1, error: last };
            }
        } catch (error) {
            last = error && error.message ? error.message : String(error);
        }
        if (logger) logger.warn(`flow-bridge: callback attempt ${attempt + 1} failed (${last})`);
    }
    return { ok: false, attempts: delays.length + 1, error: last };
}
