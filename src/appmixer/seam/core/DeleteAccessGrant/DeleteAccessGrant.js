'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { accessGrantId } = context.messages.in.content;

        if (!accessGrantId) {
            throw new context.CancelError('Access Grant ID is required!');
        }

        await lib.request(context, '/access_grants/delete', { access_grant_id: accessGrantId });

        return context.sendJson({}, 'out');
    }
};
