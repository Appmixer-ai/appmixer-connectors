'use strict';

const lib = require('../../lib');

const ACTIONS = ['close', 'snoozed', 'open', 'assignment'];

module.exports = {

    async receive(context) {

        const {
            conversationId,
            action,
            adminId,
            assigneeType,
            assigneeId,
            snoozedUntil,
            body
        } = context.messages.in.content;

        if (!conversationId) {
            throw new context.CancelError('Conversation ID is required!');
        }
        if (!action) {
            throw new context.CancelError('Action is required!');
        }
        if (!ACTIONS.includes(action)) {
            throw new context.CancelError(`Action must be one of: ${ACTIONS.join(', ')}.`);
        }

        const requestBody = {
            message_type: action,
            admin_id: lib.resolveAdminId(context, adminId)
        };

        if (action === 'close') {
            requestBody.type = 'admin';
            if (body) {
                requestBody.body = body;
            }
        } else if (action === 'snoozed') {
            if (!snoozedUntil) {
                throw new context.CancelError('Snoozed Until is required to snooze a conversation!');
            }
            requestBody.snoozed_until = lib.toUnixSeconds(context, snoozedUntil, 'Snoozed Until');
        } else if (action === 'assignment') {
            if (assigneeId === undefined || assigneeId === null || assigneeId === '') {
                throw new context.CancelError('Assignee ID is required to assign a conversation!');
            }
            requestBody.type = assigneeType || 'admin';
            requestBody.assignee_id = String(assigneeId);
            if (body) {
                requestBody.body = body;
            }
        }

        // https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/manageconversation
        const data = await lib.apiRequest(context, {
            method: 'POST',
            path: `/conversations/${encodeURIComponent(conversationId)}/parts`,
            data: requestBody
        });

        return context.sendJson(data, 'out');
    }
};
