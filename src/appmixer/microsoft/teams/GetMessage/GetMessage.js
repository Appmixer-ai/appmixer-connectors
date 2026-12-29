'use strict';

const lib = require('../lib');
const { makeRequest } = require('../commons');

module.exports = {

    async receive(context) {

        const {
            location = 'channel', teamId, channelId, chatId, messageId, parentMessageId
        } = context.messages.in.content;

        if (!messageId) {
            throw new context.CancelError('Message ID is required!');
        }
        lib.assertMessageTarget(context, { location, teamId, channelId, chatId, messageId });

        const { data } = await makeRequest(context, {
            method: 'GET',
            path: lib.messagePath({ location, teamId, channelId, chatId, messageId, parentMessageId })
        });

        return context.sendJson(data, 'out');
    }
};
