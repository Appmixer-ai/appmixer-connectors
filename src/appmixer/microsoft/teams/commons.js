'use strict';

const commons = require('../microsoft-commons');

const BASE_URL = 'https://graph.microsoft.com/v1.0';

// Graph throttles Teams per chat or channel (about 1 request per second for message writes), so a
// short burst can answer 429. Retry a few times, honouring Retry-After, capped so a component does
// not hold its worker (or a dropdown lock) for long.
// https://learn.microsoft.com/en-us/graph/throttling-limits#microsoft-teams-service-limits
const MAX_RETRIES = 3;
const MAX_RETRY_AFTER_SECONDS = 10;

const retryAfterMs = (error) => {

    const seconds = Number(error.response?.headers?.['retry-after']);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, MAX_RETRY_AFTER_SECONDS) * 1000 : 1000;
};

module.exports = {

    BASE_URL,

    /**
     * The HTTP status of a failed Graph request. `graphError` returns a new Error and keeps the
     * original one on `cause`, so the status is looked for in both places.
     * @param {Error} error
     * @return {number|undefined}
     */
    statusOf(error) {

        return error?.response?.status ?? error?.cause?.response?.status;
    },

    /**
     * Call Microsoft Graph v1.0 with the account's token.
     * @param {object} context
     * @param {object} options
     * @param {string} [options.path] - path relative to the v1.0 base, every ID segment already encoded
     * @param {string} [options.url] - absolute URL (an `@odata.nextLink`), used instead of `path`
     * @param {string} [options.method]
     * @param {object} [options.params]
     * @param {object} [options.data]
     * @return {Promise<object>} the axios-like response
     */
    async makeRequest(context, options) {

        for (let attempt = 0; ; attempt++) {
            try {
                return await context.httpRequest({
                    url: options.url || `${BASE_URL}${options.path}`,
                    method: options.method || 'GET',
                    data: options.data,
                    params: options.params,
                    headers: {
                        Authorization: `Bearer ${context.auth?.accessToken || context.accessToken}`,
                        accept: 'application/json'
                    }
                });
            } catch (error) {
                if (error.response?.status === 429 && attempt < MAX_RETRIES) {
                    await new Promise((resolve) => setTimeout(resolve, retryAfterMs(error)));
                    continue;
                }
                throw commons.graphError(error);
            }
        }
    }
};
