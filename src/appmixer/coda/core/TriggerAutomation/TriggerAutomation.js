'use strict';

const lib = require('../../lib');

// POST /docs/{docId}/hooks/automation/{ruleId} - https://coda.io/developers/apis/v1#operation/triggerWebhookAutomation
// Runs a rule whose trigger is "Webhook invoked". Answers 202 with a requestId.
module.exports = {

    async receive(context) {

        const { docId, ruleId, payload } = context.messages.in.content;

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }
        if (!ruleId) {
            throw new context.CancelError('Rule ID is required!');
        }

        const body = lib.parseJsonInput(context, payload, 'Payload');
        if (body !== undefined && (typeof body !== 'object' || body === null || Array.isArray(body))) {
            throw new context.CancelError('Payload must be a JSON object.');
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/docs/' + lib.segment(context, docId, 'Doc') + '/hooks/automation/' + lib.segment(context, ruleId, 'Rule ID'),
            data: body || {}
        });

        return context.sendJson({ requestId: data.requestId }, 'out');
    }
};
