'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { subscriberId, groupId } = context.messages.in.content;

        if (!subscriberId) {
            throw new context.CancelError('Subscriber ID is required!');
        }
        if (!groupId) {
            throw new context.CancelError('Group ID is required!');
        }

        // https://developers.mailerlite.com/api/groups#unassign-subscriber-from-a-group
        await lib.request(context, {
            method: 'DELETE',
            path: '/subscribers/' + encodeURIComponent(subscriberId) + '/groups/' + encodeURIComponent(groupId)
        });

        return context.sendJson({}, 'out');
    }
};
