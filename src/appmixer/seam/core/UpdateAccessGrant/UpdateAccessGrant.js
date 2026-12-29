'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { accessGrantId, startsAt, endsAt, name } = context.messages.in.content;

        if (!accessGrantId) {
            throw new context.CancelError('Access Grant ID is required!');
        }

        const changes = lib.compact({ starts_at: startsAt, ends_at: endsAt, name });
        if (!Object.keys(changes).length) {
            throw new context.CancelError('Set at least one of Starts At, Ends At or Name.');
        }

        await lib.request(context, '/access_grants/update', { access_grant_id: accessGrantId, ...changes });

        return context.sendJson({}, 'out');
    }
};
