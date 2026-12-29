'use strict';

const lib = require('../lib');
const { makeRequest } = require('../commons');

module.exports = {

    async receive(context) {

        const {
            location = 'channel', teamId, channelId, chatId, messageId, parentMessageId, reactionType
        } = context.messages.in.content;

        lib.assertMessageTarget(context, { location, teamId, channelId, chatId, messageId });
        if (!reactionType) {
            throw new context.CancelError('Reaction is required!');
        }

        const path = lib.messagePath({ location, teamId, channelId, chatId, messageId, parentMessageId });
        await makeRequest(context, { method: 'POST', path: `${path}/unsetReaction`, data: { reactionType } });

        return context.sendJson({}, 'out');
    }
};
