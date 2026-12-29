'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { userId, content, embeds: embedsInput } = context.messages.in.content;

        if (!userId) {
            throw new context.CancelError('User ID is required!');
        }
        const embeds = lib.parseEmbeds(context, embedsInput);
        if (!content && !embeds) {
            throw new context.CancelError('Content or Embeds is required!');
        }

        // https://discord.com/developers/docs/resources/user#create-dm
        // Returns the existing DM channel when there already is one.
        const { data: channel } = await lib.apiRequest(context, {
            method: 'POST',
            path: '/users/@me/channels',
            data: { recipient_id: userId }
        });

        const message = await lib.createMessage(context, channel.id, { content, embeds });
        return context.sendJson(message, 'out');
    }
};
