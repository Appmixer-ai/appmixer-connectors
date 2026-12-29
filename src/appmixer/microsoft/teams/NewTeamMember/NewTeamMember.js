'use strict';

const lib = require('../lib');
const subscriptions = require('../subscriptions');
const { makeRequest, statusOf } = require('../commons');

const assertTeamId = (context, teamId) => {

    if (!teamId) {
        throw new context.CancelError('Team is required!');
    }
    // The team ID becomes part of the subscription's resource string.
    if (/[/?#]/.test(teamId)) {
        throw new context.CancelError('Team is not a valid team ID.');
    }
};

module.exports = {

    async start(context) {

        const { teamId } = context.properties;
        assertTeamId(context, teamId);

        // https://learn.microsoft.com/en-us/graph/teams-changenotifications-teammembership
        return subscriptions.start(context, { resource: `/teams/${teamId}/members`, changeType: 'created' });
    },

    async stop(context) {

        return subscriptions.stop(context);
    },

    async receive(context) {

        if (context.messages.timeout) {
            return subscriptions.onTimeout(context);
        }

        if (!context.messages.webhook) {
            return;
        }

        return subscriptions.handleWebhook(context, async (notification) => {

            const [teamId, membershipId] = subscriptions.parseResource(notification.resource, ['teams', 'members']) || [];
            if (!teamId || !membershipId) {
                await context.log({ step: 'Skipped a notification with an unknown resource', resource: notification.resource });
                return;
            }

            let member;
            try {
                const { data } = await makeRequest(context, {
                    method: 'GET',
                    path: `/teams/${lib.segment(teamId)}/members/${lib.segment(membershipId)}`
                });
                member = data;
            } catch (error) {
                // The member may have left before the notification arrived.
                if (statusOf(error) === 404) return;
                throw error;
            }

            await context.sendJson(member, 'out');
        });
    },

    async test(context) {

        const { teamId } = context.properties;
        assertTeamId(context, teamId);

        const members = await lib.getPage(context, `/teams/${lib.segment(teamId)}/members`, { $top: 1 });
        if (!members.length) {
            throw new context.CancelError('The team has no members to use as test data.');
        }

        return context.sendJson(members[0], 'out');
    }
};
