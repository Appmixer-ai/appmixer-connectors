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

        // softDelete of a chat message is addressed through the user: /users/{id}/chats/...
        // https://learn.microsoft.com/en-us/graph/api/chatmessage-softdelete
        let chatPrefix = '';
        if (location === 'chat') {
            const me = await lib.getMe(context);
            chatPrefix = `/users/${lib.segment(me.id)}`;
        }

        const path = lib.messagePath({ location, teamId, channelId, chatId, messageId, parentMessageId, chatPrefix });
        await makeRequest(context, { method: 'POST', path: `${path}/softDelete` });

        return context.sendJson({}, 'out');
    }
};
