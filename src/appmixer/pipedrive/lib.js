'use strict';

const API_ORIGIN = 'https://api.pipedrive.com';
const API_BASE_URL = `${API_ORIGIN}/v1`;

module.exports = {

    /**
     * Resolve the MakeApiCall URL input against the Pipedrive API. The request carries the
     * connection's API token, so the target is pinned to the API origin: an absolute URL on
     * another host (or http://, or with credentials, or protocol-relative) is rejected.
     * @param {object} context Appmixer component context (for CancelError)
     * @param {string} url path relative to https://api.pipedrive.com/v1 (e.g. '/deals') or an absolute URL on api.pipedrive.com
     * @returns {string} absolute URL on the Pipedrive API host
     */
    resolveApiUrl(context, url) {

        const isAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//');
        const candidate = isAbsolute
            ? url
            : `${API_BASE_URL}${url.startsWith('/') ? '' : '/'}${url}`;

        let parsed;
        try {
            parsed = new URL(candidate);
        } catch (error) {
            throw new context.CancelError(`API Endpoint Path is not a valid URL: ${url}`);
        }

        if (parsed.username || parsed.password) {
            throw new context.CancelError('API Endpoint Path must not contain credentials.');
        }

        if (parsed.origin !== API_ORIGIN) {
            throw new context.CancelError(`API Endpoint Path must target ${API_ORIGIN}, got ${parsed.origin}.`);
        }

        return parsed.toString();
    },


    /**
     * Normalize multiselect input (array or string) to array format.
     * Strings are treated as single values or comma-separated lists.
     * @param {string|string[]} input
     * @param {object} context
     * @param {string} fieldName
     * @returns {string[]}
     */
    normalizeMultiselectInput(input, context, fieldName) {

        if (Array.isArray(input)) {
            return input;
        } else if (typeof input === 'string') {
            // Handle single string value or comma-separated string
            return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
        } else {
            throw new context.CancelError(`${fieldName} must be a string or an array`);
        }
    }
};
