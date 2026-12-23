'use strict';

const crypto = require('crypto');
const pathModule = require('path');
const { makeRequest, BASE_URL } = require('./commons');

const DEFAULT_PREFIX = 'microsoft-teams-export';

// Channel and chat IDs look like `19:xxx@thread.tacv2`, so every ID that goes into a path is encoded.
const segment = (value) => encodeURIComponent(String(value));

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value holding a comma,
// a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {
    // An empty result set is ordinary (a quiet channel): an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with a different
    // key order or a missing key stays under the right header.
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

module.exports = {

    segment,

    async sendArrayOutput({
        context,
        outputPortName = 'out',
        outputType = 'array',
        records = []
    }) {
        if (outputType === 'first') {
            if (records.length === 0) {
                throw new context.CancelError('No records available for first output type');
            }
            await context.sendJson(
                { ...records[0], index: 0, count: records.length },
                outputPortName
            );
        } else if (outputType === 'object') {
            for (let index = 0; index < records.length; index++) {
                await context.sendJson(
                    { ...records[index], index, count: records.length },
                    outputPortName
                );
            }
        } else if (outputType === 'array') {
            await context.sendJson({ result: records, count: records.length }, outputPortName);
        } else if (outputType === 'file') {
            const csvString = toCsv(records);
            let buffer = Buffer.from(csvString, 'utf8');
            const componentName = context.flowDescriptor[context.componentId].label || context.componentId;
            const fileName = `${context.config.outputFilePrefix || DEFAULT_PREFIX}-${componentName}.csv`;
            const savedFile = await context.saveFileStream(pathModule.normalize(fileName), buffer);
            await context.log({ step: 'File was saved', fileName, fileId: savedFile.fileId });
            await context.sendJson({ fileId: savedFile.fileId }, outputPortName);
        } else {
            throw new context.CancelError('Unsupported outputType ' + outputType);
        }
    },

    getOutputPortOptions(context, outputType, itemSchema, { label, value }) {
        if (outputType === 'object' || outputType === 'first') {
            const options = Object.keys(itemSchema)
                .reduce((res, field) => {
                    const schema = itemSchema[field];
                    const { title: label, ...schemaWithoutTitle } = schema;
                    res.push({ label, value: field, schema: schemaWithoutTitle });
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
    },

    /**
     * One page of a Graph collection. Find components and dropdown sources read one page at the
     * endpoint's maximum page size and never follow `@odata.nextLink`.
     * @param {object} context
     * @param {string} path - path relative to the v1.0 base, ID segments already encoded
     * @param {object} [params]
     * @return {Promise<object[]>}
     */
    async getPage(context, path, params) {

        const { data } = await makeRequest(context, { method: 'GET', path, params });
        return data?.value || [];
    },

    /**
     * Cache the result of `fn` for a dynamic inspector source. The designer fires source calls in
     * concurrent bursts, so the lock makes a burst hit Graph once.
     * @param {object} context
     * @param {object} key - everything that shapes the result (endpoint and inputs)
     * @param {function(): Promise<*>} fn
     * @return {Promise<*>}
     */
    async callCached(context, key, fn) {

        const cacheKey = 'microsoft-teams-' + crypto.createHash('sha256')
            .update(JSON.stringify({ key, token: context.auth?.accessToken }))
            .digest('hex');
        let lock;

        try {
            lock = await context.lock(cacheKey);

            const cached = await context.staticCache.get(cacheKey);
            if (cached) {
                return cached;
            }

            const result = await fn();
            await context.staticCache.set(cacheKey, result, context.config.listCacheTTL || (2 * 60 * 1000));
            return result;
        } finally {
            lock?.unlock();
        }
    },

    /**
     * The signed-in user (`GET /me`, covered by the User.Read scope every connection has).
     * @param {object} context
     * @return {Promise<object>}
     */
    async getMe(context) {

        const { data } = await makeRequest(context, { method: 'GET', path: '/me' });
        return data;
    },

    /**
     * The Graph path of one message in a channel (a root message or a reply) or in a chat.
     * @param {object} target
     * @param {string} [target.location] - 'chat', or 'channel' (default)
     * @param {string} [target.parentMessageId] - the root message when the message is a channel reply
     * @param {string} [target.chatPrefix] - prefix of the chat path, `/users/{id}` for softDelete
     * @return {string}
     */
    messagePath({ location, teamId, channelId, chatId, messageId, parentMessageId, chatPrefix = '' }) {

        if (location === 'chat') {
            return `${chatPrefix}/chats/${segment(chatId)}/messages/${segment(messageId)}`;
        }

        const messages = `/teams/${segment(teamId)}/channels/${segment(channelId)}/messages`;
        return parentMessageId
            ? `${messages}/${segment(parentMessageId)}/replies/${segment(messageId)}`
            : `${messages}/${segment(messageId)}`;
    },

    /**
     * Throw a CancelError when the inputs do not name one message: a chat and a message ID, or a
     * team, a channel and a message ID.
     * @param {object} context
     * @param {object} target - the location, team, channel, chat and message inputs
     */
    assertMessageTarget(context, { location, teamId, channelId, chatId, messageId }) {

        if (location !== 'chat' && location !== 'channel') {
            throw new context.CancelError('Location is required!');
        }
        if (location === 'chat' && !chatId) {
            throw new context.CancelError('Chat is required!');
        }
        if (location === 'channel' && !teamId) {
            throw new context.CancelError('Team is required!');
        }
        if (location === 'channel' && !channelId) {
            throw new context.CancelError('Channel is required!');
        }
        if (!messageId) {
            throw new context.CancelError('Message ID is required!');
        }
    },

    /**
     * Whether a message trigger emits the message.
     * @param {object} message - a chatMessage
     * @param {boolean} ignoreOwnMessages
     * @param {string} [meId] - ID of the signed-in user
     * @return {boolean}
     */
    shouldEmitMessage(message, ignoreOwnMessages, meId) {

        // Joins, renames and other system events are delivered as messages too.
        if (message?.messageType !== 'message') {
            return false;
        }

        // Without this a flow that also posts to the same chat or channel would trigger itself.
        return !(ignoreOwnMessages && meId && message.from?.user?.id === meId);
    },

    /**
     * Compare two secrets in constant time.
     * @param {string} expected
     * @param {string} received
     * @return {boolean}
     */
    isAuthenticSecret(expected, received) {

        if (typeof expected !== 'string' || typeof received !== 'string' || !expected) {
            return false;
        }
        const a = Buffer.from(expected);
        const b = Buffer.from(received);
        return a.length === b.length && crypto.timingSafeEqual(a, b);
    },

    /**
     * Resolve the MakeApiCall endpoint against the Graph base and refuse any other origin: the
     * account's token is attached to the request.
     * @param {object} context
     * @param {string} url - a path relative to the v1.0 base, or a full URL on graph.microsoft.com
     * @return {string}
     */
    resolveApiUrl(context, url) {

        const origin = new URL(BASE_URL).origin;
        let candidate;
        if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) {
            candidate = url;
        } else {
            candidate = `${BASE_URL}${url.startsWith('/') ? '' : '/'}${url}`;
        }

        let parsed;
        try {
            parsed = new URL(candidate);
        } catch (error) {
            throw new context.CancelError(`API Endpoint URL is not a valid URL: ${url}`);
        }

        if (parsed.username || parsed.password) {
            throw new context.CancelError('API Endpoint URL must not contain credentials.');
        }

        if (parsed.origin !== origin) {
            throw new context.CancelError(`API Endpoint URL must target ${origin}, got ${parsed.origin}.`);
        }

        return parsed.toString();
    },

    /**
     * Turn a key-value inspector input into a plain object. The Designer stores the rows as the
     * JSON string of an object ('{"Accept":"application/json"}'); a plain object and an array of
     * {key, value} rows are accepted too.
     * @param {string|object|Array} value
     * @return {object}
     */
    kvToObject(value) {

        let input = value;
        if (typeof input === 'string') {
            if (!input.trim()) return {};
            try {
                input = JSON.parse(input);
            } catch (error) {
                throw new Error('Request Headers and Query Parameters must be a JSON object of key-value pairs.');
            }
        }
        if (!input || typeof input !== 'object') return {};
        const entries = Array.isArray(input)
            ? input.filter(row => row && typeof row === 'object').map(row => [row.key, row.value])
            : Object.entries(input);
        const result = {};
        for (const [key, val] of entries) {
            if (typeof key !== 'string' || !key) continue;
            result[key] = val;
        }
        return result;
    },

    /**
     * Dropdown options from a source's `{ items }` (or a bare array, as the 1.x sources sent).
     * @param {object|Array} message
     * @param {function(object): string} label
     * @return {Array<{label: string, value: string}>}
     */
    toSelectArray(message, label) {

        const items = Array.isArray(message) ? message : (message?.items || []);
        return items
            .filter(item => item && item.id)
            .map(item => ({ label: label(item) || item.id, value: item.id }));
    }
};
