'use strict';

const lib = require('../lib');
const subscriptions = require('../subscriptions');
const { makeRequest, statusOf } = require('../commons');

// How many of the newest root messages test() looks through for one the trigger would emit.
const TEST_PAGE_SIZE = 20;

const assertIds = (context, teamId, channelId) => {

    if (!teamId) {
        throw new context.CancelError('Team is required!');
    }
    if (!channelId) {
        throw new context.CancelError('Channel is required!');
    }
    // Both IDs become part of the subscription's resource string.
    if (/[/?#]/.test(teamId) || /[/?#]/.test(channelId)) {
        throw new context.CancelError('Team or Channel is not a valid ID.');
    }
};

module.exports = {

    async start(context) {

        const { teamId, channelId } = context.properties;
        assertIds(context, teamId, channelId);

        const me = await lib.getMe(context);
        await context.stateSet('meId', me.id);

        // Covers root messages and replies: Graph names a reply
        // teams('…')/channels('…')/messages('{root}')/replies('{reply}').
        return subscriptions.start(context, {
            resource: `/teams/${teamId}/channels/${channelId}/messages`,
            changeType: 'created'
        });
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

        const { includeReplies = false, ignoreOwnMessages = true } = context.properties;
        const meId = await context.stateGet('meId');

        return subscriptions.handleWebhook(context, async (notification) => {

            const [teamId, channelId, messageId, replyId] = subscriptions.parseResource(
                notification.resource,
                ['teams', 'channels', 'messages', 'replies']
            ) || [];
            if (!teamId || !channelId || !messageId) {
                await context.log({ step: 'Skipped a notification with an unknown resource', resource: notification.resource });
                return;
            }
            if (replyId && !includeReplies) {
                return;
            }

            let message;
            try {
                const { data } = await makeRequest(context, {
                    method: 'GET',
                    path: lib.messagePath({
                        location: 'channel',
                        teamId,
                        channelId,
                        messageId: replyId || messageId,
                        parentMessageId: replyId ? messageId : undefined
                    })
                });
                message = data;
            } catch (error) {
                // The message may have been deleted before the notification arrived.
                if (statusOf(error) === 404) return;
                throw error;
            }

            if (lib.shouldEmitMessage(message, ignoreOwnMessages, meId)) {
                await context.sendJson(message, 'out');
            }
        });
    },

    async test(context) {

        const { teamId, channelId, ignoreOwnMessages = true } = context.properties;
        assertIds(context, teamId, channelId);
        const me = await lib.getMe(context);

        const messages = await lib.getPage(
            context,
            `/teams/${lib.segment(teamId)}/channels/${lib.segment(channelId)}/messages`,
            { $top: TEST_PAGE_SIZE }
        );
        // The listing holds root messages only, which every setting of the trigger emits.
        const message = messages.find(item => lib.shouldEmitMessage(item, ignoreOwnMessages, me.id));
        if (!message) {
            throw new context.CancelError('No recent message in the channel matches the trigger settings. Post one first.');
        }

        return context.sendJson(message, 'out');
    }
};
