'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = require('../item-schemas.json').chatMessage;

// The maximum page size Graph allows for replies; it supports no other query parameter.
const PAGE_SIZE = 50;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { teamId, channelId, messageId, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Replies', value: 'result' });
        }

        if (!teamId) {
            throw new context.CancelError('Team is required!');
        }
        if (!channelId) {
            throw new context.CancelError('Channel is required!');
        }
        if (!messageId) {
            throw new context.CancelError('Message ID is required!');
        }

        const path = `/teams/${lib.segment(teamId)}/channels/${lib.segment(channelId)}`
            + `/messages/${lib.segment(messageId)}/replies`;
        const replies = await lib.getPage(context, path, { $top: PAGE_SIZE });

        if (!replies.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: replies });
    }
};
