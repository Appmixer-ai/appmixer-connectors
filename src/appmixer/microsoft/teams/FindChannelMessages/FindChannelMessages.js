'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = require('../item-schemas.json').chatMessage;

// The maximum page size Graph allows for channel messages.
const PAGE_SIZE = 50;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { teamId, channelId, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Messages', value: 'result' });
        }

        if (!teamId) {
            throw new context.CancelError('Team is required!');
        }
        if (!channelId) {
            throw new context.CancelError('Channel is required!');
        }

        const messages = await lib.getPage(
            context,
            `/teams/${lib.segment(teamId)}/channels/${lib.segment(channelId)}/messages`,
            { $top: PAGE_SIZE }
        );

        if (!messages.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: messages });
    }
};
