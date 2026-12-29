'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            campaignId, leadId, firstName, lastName, companyName, jobTitle, preferredContactMethod, updateStrategy
        } = context.messages.in.content;

        if (!campaignId) {
            throw new context.CancelError('Campaign is required!');
        }
        if (!leadId) {
            throw new context.CancelError('Lead ID is required!');
        }

        const body = lib.compact({ firstName, lastName, companyName, jobTitle, preferredContactMethod });
        if (!Object.keys(body).length) {
            throw new context.CancelError('Set at least one field to update.');
        }

        await lib.apiRequest(context, {
            method: 'PATCH',
            path: '/campaigns/' + lib.segment(campaignId) + '/leads/' + lib.segment(leadId),
            params: { updateStrategy },
            data: body
        });

        return context.sendJson({}, 'out');
    }
};
