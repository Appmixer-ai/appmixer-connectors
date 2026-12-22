'use strict';

const lib = require('../lib');
const { makeRequest } = require('../commons');

module.exports = {

    async receive(context) {

        const { teamId, displayName, description, membershipType = 'standard' } = context.messages.in.content;

        if (!teamId) {
            throw new context.CancelError('Team is required!');
        }
        if (!displayName) {
            throw new context.CancelError('Name is required!');
        }
        if (!['standard', 'private'].includes(membershipType)) {
            throw new context.CancelError('Membership Type must be standard or private.');
        }

        const body = { displayName, membershipType };
        if (description) {
            body.description = description;
        }
        if (membershipType === 'private') {
            // A private channel needs an owner; the signed-in user becomes it.
            // https://learn.microsoft.com/en-us/graph/api/channel-post
            const me = await lib.getMe(context);
            body['@odata.type'] = '#Microsoft.Graph.channel';
            body.members = [{
                '@odata.type': '#microsoft.graph.aadUserConversationMember',
                'user@odata.bind': `https://graph.microsoft.com/v1.0/users('${me.id}')`,
                roles: ['owner']
            }];
        }

        const { data } = await makeRequest(context, {
            method: 'POST',
            path: `/teams/${lib.segment(teamId)}/channels`,
            data: body
        });

        return context.sendJson(data, 'out');
    }
};
