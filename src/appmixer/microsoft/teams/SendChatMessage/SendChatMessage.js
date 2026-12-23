'use strict';

const lib = require('../lib');
const { makeRequest } = require('../commons');

const userBind = (idOrUpn) => {

    // OData string literal: a single quote is doubled.
    return `https://graph.microsoft.com/v1.0/users('${String(idOrUpn).replace(/'/g, '\'\'')}')`;
};

/**
 * Create a chat between the signed-in user and the recipients. For one recipient Graph returns
 * the existing one-on-one chat; a group chat is new every time.
 * https://learn.microsoft.com/en-us/graph/api/chat-post
 * @param {object} context
 * @param {string[]} recipients - user IDs or user principal names
 * @param {string} [topic]
 * @return {Promise<string>} the chat ID
 */
const createChat = async (context, recipients, topic) => {

    const me = await lib.getMe(context);
    const members = [me.id, ...recipients].map(user => ({
        '@odata.type': '#microsoft.graph.aadUserConversationMember',
        roles: ['owner'],
        'user@odata.bind': userBind(user)
    }));
    const chatType = recipients.length === 1 ? 'oneOnOne' : 'group';
    const body = { chatType, members };
    if (chatType === 'group' && topic) {
        body.topic = topic;
    }

    const { data } = await makeRequest(context, { method: 'POST', path: '/chats', data: body });
    return data.id;
};

module.exports = {

    async receive(context) {

        const {
            chatId,
            recipients,
            topic,
            content,
            contentType = 'text',
            importance
        } = context.messages.in.content;

        if (!content) {
            throw new context.CancelError('Content is required!');
        }

        // A text input: user IDs or emails separated by commas or semicolons.
        const recipientList = String(recipients || '')
            .split(/[,;]/)
            .map(recipient => recipient.trim())
            .filter(Boolean);

        if (!chatId && !recipientList.length) {
            throw new context.CancelError('Chat or Recipients is required!');
        }

        const targetChatId = chatId || await createChat(context, recipientList, topic);

        const body = { body: { contentType, content } };
        if (importance) {
            body.importance = importance;
        }

        const { data } = await makeRequest(context, {
            method: 'POST',
            path: `/chats/${lib.segment(targetChatId)}/messages`,
            data: body
        });

        return context.sendJson({ ...data, chatId: data.chatId || targetChatId }, 'out');
    }
};
