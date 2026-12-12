'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { lead, campaignId } = context.messages.in.content;

        if (!lead) {
            throw new context.CancelError('Lead ID or Email is required!');
        }

        // With a campaign only the lead in that campaign is marked, otherwise the lead in every campaign.
        const path = campaignId
            ? '/campaigns/' + lib.segment(campaignId) + '/leads/' + lib.segment(lead) + '/interested'
            : '/leads/interested/' + lib.segment(lead);
        const { data } = await lib.apiRequest(context, { method: 'POST', path });
        return context.sendJson(lib.leadsResult(data), 'out');
    }
};
