'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = require('../item-schemas.json').member;

// The maximum page size Graph allows for team members.
const PAGE_SIZE = 999;

const hasRole = (member, role) => {

    const roles = member.roles || [];
    // Graph lists no role for an ordinary member.
    return role === 'member' ? roles.length === 0 : roles.includes(role);
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { teamId, role, search, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Members', value: 'result' });
        }

        if (!teamId) {
            throw new context.CancelError('Team is required!');
        }

        const text = (search || '').trim().toLowerCase();
        const members = (await lib.getPage(context, `/teams/${lib.segment(teamId)}/members`, { $top: PAGE_SIZE }))
            .filter(member => !role || hasRole(member, role))
            .filter(member => !text
                || (member.displayName || '').toLowerCase().includes(text)
                || (member.email || '').toLowerCase().includes(text));

        if (!members.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: members });
    }
};
