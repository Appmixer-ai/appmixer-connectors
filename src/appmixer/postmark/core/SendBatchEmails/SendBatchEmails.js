'use strict';

const lib = require('../../lib');

const MAX_MESSAGES = 500;

module.exports = {

    async receive(context) {

        const { messages } = context.messages.in.content;

        if (!messages) {
            throw new context.CancelError('Messages is required!');
        }

        const list = lib.parseJsonInput(context, messages, 'Messages');
        if (!Array.isArray(list) || list.length === 0) {
            throw new context.CancelError('Messages must be a JSON array with at least one message.');
        }
        if (list.length > MAX_MESSAGES) {
            throw new context.CancelError(`Postmark accepts at most ${MAX_MESSAGES} messages in one batch, got ${list.length}.`);
        }

        // 200 even when some messages were rejected: each result carries its own ErrorCode.
        const results = await lib.request(context, { method: 'POST', path: '/email/batch', data: list });
        const failedCount = results.filter(result => result.ErrorCode !== 0).length;

        return context.sendJson({
            results,
            count: results.length,
            sentCount: results.length - failedCount,
            failedCount
        }, 'out');
    }
};
