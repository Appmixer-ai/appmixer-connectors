'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = require('../item-schemas.json').team;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { displayName, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Teams', value: 'result' });
        }

        // GET /me/joinedTeams takes no query parameters, so the name is matched here.
        const name = (displayName || '').trim().toLowerCase();
        const teams = (await lib.getPage(context, '/me/joinedTeams'))
            .filter(team => !name || (team.displayName || '').toLowerCase().includes(name));

        if (!teams.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: teams });
    }
};
