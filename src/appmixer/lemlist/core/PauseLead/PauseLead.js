'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { leadId, campaignId } = context.messages.in.content;

        if (!leadId) {
            throw new context.CancelError('Lead is required!');
        }

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: '/leads/pause/' + lib.segment(leadId),
            params: { campaignId }
        });
        return context.sendJson(lib.leadsResult(data), 'out');
    }
};
