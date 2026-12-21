'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { lead, campaignId } = context.messages.in.content;

        if (!lead) {
            throw new context.CancelError('Lead ID or Email is required!');
        }

        const value = String(lead).trim();
        const params = { version: 'v2' };
        if (value.includes('@')) {
            params.email = value;
        } else {
            params.id = value;
        }
        // version=v2 answers one lead per campaign the contact is in.
        const { data } = await lib.apiRequest(context, { path: '/leads', params });
        const leads = Array.isArray(data) ? data : (data ? [data] : []);
        const found = campaignId
            ? leads.find(item => item.campaign && item.campaign.id === campaignId)
            : leads[0];

        if (!found) {
            throw new context.CancelError('Lead not found' + (campaignId ? ' in this campaign.' : '.'));
        }
        return context.sendJson(found, 'out');
    }
};
