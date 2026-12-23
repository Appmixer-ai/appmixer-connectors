'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = require('../item-schemas.json').channel;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { teamId, displayName, membershipType, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Channels', value: 'result' });
        }

        if (!teamId) {
            throw new context.CancelError('Team is required!');
        }

        const params = {};
        if (membershipType && !['standard', 'private', 'shared'].includes(membershipType)) {
            throw new context.CancelError('Membership Type must be standard, private or shared.');
        }
        if (membershipType) {
            params.$filter = `membershipType eq '${membershipType}'`;
        }

        const name = (displayName || '').trim().toLowerCase();
        const channels = (await lib.getPage(context, `/teams/${lib.segment(teamId)}/channels`, params))
            .filter(channel => !name || (channel.displayName || '').toLowerCase().includes(name));

        if (!channels.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: channels });
    }
};
