'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { channelId, threadId, content, embeds: embedsInput } = context.messages.in.content;

        const targetId = channelId || threadId;
        if (!targetId) {
            throw new context.CancelError('Channel ID or Thread ID is required!');
        }
        const embeds = lib.parseEmbeds(context, embedsInput);
        if (!content && !embeds) {
            throw new context.CancelError('Content or Embeds is required!');
        }

        const message = await lib.createMessage(context, targetId, { content, embeds });
        return context.sendJson(message, 'out');
    }
};
