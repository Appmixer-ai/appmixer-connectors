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

        // https://developers.mailerlite.com/api/groups#assign-subscriber-to-a-group
        const body = await lib.request(context, {
            method: 'POST',
            path: '/subscribers/' + encodeURIComponent(subscriberId) + '/groups/' + encodeURIComponent(groupId)
        });

        return context.sendJson(body.data, 'out');
    }
};
