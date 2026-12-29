'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { campaignId, leadId, mode } = context.messages.in.content;

        if (!campaignId) {
            throw new context.CancelError('Campaign is required!');
        }
        if (!leadId) {
            throw new context.CancelError('Lead ID is required!');
        }

        // action=remove deletes the lead; without it lemlist only unsubscribes the lead from the campaign.
        await lib.apiRequest(context, {
            method: 'DELETE',
            path: '/campaigns/' + lib.segment(campaignId) + '/leads/' + lib.segment(leadId),
            params: { action: mode === 'unsubscribe' ? undefined : 'remove' }
        });

        return context.sendJson({}, 'out');
    }
};
