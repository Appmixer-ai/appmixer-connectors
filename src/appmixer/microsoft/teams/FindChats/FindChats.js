'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = require('../item-schemas.json').chat;

// The maximum page size Graph allows for chats, newest activity first.
const PARAMS = {
    $top: 50,
    $expand: 'lastMessagePreview',
    $orderby: 'lastMessagePreview/createdDateTime desc'
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { topic, chatType, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Chats', value: 'result' });
        }

        const text = (topic || '').trim().toLowerCase();
        const chats = (await lib.getPage(context, '/me/chats', PARAMS))
            .filter(chat => !chatType || chat.chatType === chatType)
            .filter(chat => !text || (chat.topic || '').toLowerCase().includes(text));

        if (!chats.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: chats });
    }
};
