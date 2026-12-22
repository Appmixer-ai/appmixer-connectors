'use strict';

const lib = require('../lib');
const subscriptions = require('../subscriptions');
const { makeRequest, statusOf } = require('../commons');

// How many of the newest messages test() looks through for one the trigger would emit.
const TEST_PAGE_SIZE = 20;

const assertChatId = (context, chatId) => {

    // The chat ID becomes part of the subscription's resource string.
    if (/[/?#]/.test(chatId)) {
        throw new context.CancelError('Chat is not a valid chat ID.');
    }
};

const fetchMessage = async (context, chatId, messageId) => {

    const { data } = await makeRequest(context, {
        method: 'GET',
        path: `/chats/${lib.segment(chatId)}/messages/${lib.segment(messageId)}`
    });
    return data;
};

module.exports = {

    async start(context) {

        const { chatId } = context.properties;
        const me = await lib.getMe(context);
        await context.stateSet('meId', me.id);

        let resource;
        if (chatId) {
            assertChatId(context, chatId);
            resource = `/chats/${chatId}/messages`;
        } else {
            // Every chat of the signed-in user.
            // https://learn.microsoft.com/en-us/graph/teams-changenotifications-chatmessage
            resource = `/users/${me.id}/chats/getAllMessages`;
        }

        return subscriptions.start(context, { resource, changeType: 'created' });
    },

    async stop(context) {

        return subscriptions.stop(context);
    },

    async receive(context) {

        if (context.messages.timeout) {
            return subscriptions.onTimeout(context);
        }

        if (!context.messages.webhook) {
            return;
        }

        const { ignoreOwnMessages = true } = context.properties;
        const meId = await context.stateGet('meId');

        return subscriptions.handleWebhook(context, async (notification) => {

            const [chatId, messageId] = subscriptions.parseResource(notification.resource, ['chats', 'messages']) || [];
            if (!chatId || !messageId) {
                await context.log({ step: 'Skipped a notification with an unknown resource', resource: notification.resource });
                return;
            }

            let message;
            try {
                message = await fetchMessage(context, chatId, messageId);
            } catch (error) {
                // The message may have been deleted before the notification arrived.
                if (statusOf(error) === 404) return;
                throw error;
            }

            if (lib.shouldEmitMessage(message, ignoreOwnMessages, meId)) {
                await context.sendJson(message, 'out');
            }
        });
    },

    async test(context) {

        const { chatId, ignoreOwnMessages = true } = context.properties;
        const me = await lib.getMe(context);

        let targetChatId = chatId;
        if (!targetChatId) {
            const chats = await lib.getPage(context, '/me/chats', {
                $top: 1,
                $expand: 'lastMessagePreview',
                $orderby: 'lastMessagePreview/createdDateTime desc'
            });
            targetChatId = chats[0]?.id;
        }
        if (!targetChatId) {
            throw new context.CancelError('There is no chat to take a test message from. Send a chat message first.');
        }

        const messages = await lib.getPage(context, `/chats/${lib.segment(targetChatId)}/messages`, {
            $top: TEST_PAGE_SIZE,
            $orderby: 'createdDateTime desc'
        });
        const message = messages.find(item => lib.shouldEmitMessage(item, ignoreOwnMessages, me.id));
        if (!message) {
            throw new context.CancelError('No recent chat message matches the trigger settings. Send a chat message first.');
        }

        return context.sendJson(message, 'out');
    }
};
