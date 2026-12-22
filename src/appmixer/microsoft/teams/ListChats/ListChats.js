'use strict';

const lib = require('../lib');
const { makeRequest } = require('../commons');

const PATH = '/me/chats';
// One page of the most recently active chats (Graph allows at most 50).
const PARAMS = { $top: 50, $expand: 'members' };

/**
 * The chats, with members when Graph lets the account expand them. Under the Chat.ReadBasic scope
 * the expansion is not documented, so a refused expansion falls back to the plain listing.
 * @param {object} context
 * @return {Promise<object[]>}
 */
const fetchChats = async (context) => {

    try {
        return await lib.getPage(context, PATH, PARAMS);
    } catch (error) {
        const { data } = await makeRequest(context, { method: 'GET', path: PATH, params: { $top: 50 } });
        return data?.value || [];
    }
};

// Only what the dropdown shows, to keep the cache small.
const toOption = (chat) => ({ id: chat.id, label: chatLabel(chat) });

const chatLabel = (chat) => {

    if (chat.topic) {
        return chat.topic;
    }
    const names = (chat.members || []).map(member => member.displayName).filter(Boolean);
    if (names.length) {
        return names.join(', ');
    }
    return `${chat.chatType || 'chat'} ${String(chat.id || '').slice(0, 12)}…`;
};

// Private dynamic source for the Chat inputs.
module.exports = {

    async receive(context) {

        try {
            const items = context.properties.isSource
                ? await lib.callCached(context, { path: PATH, params: PARAMS }, async () => {
                    return (await fetchChats(context)).map(toOption);
                })
                : (await fetchChats(context)).map(toOption);
            return context.sendJson({ items }, 'out');
        } catch (error) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw error;
        }
    },

    toSelectArray(message) {

        return lib.toSelectArray(message, chat => chat.label);
    }
};
