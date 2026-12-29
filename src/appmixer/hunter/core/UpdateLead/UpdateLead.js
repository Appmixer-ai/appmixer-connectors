'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { leadId, ...input } = context.messages.in.content;
        if (!leadId) {
            throw new context.CancelError('Lead ID is required!');
        }

        const attributes = lib.leadAttributes(input);
        if (!Object.keys(attributes).length) {
            throw new context.CancelError('Set at least one field to update.');
        }

        // Hunter updates only the attributes sent and answers 204.
        await lib.request(context, {
            method: 'PUT',
            path: '/leads/' + encodeURIComponent(leadId),
            data: attributes
        });
        return context.sendJson({}, 'out');
    }
};
