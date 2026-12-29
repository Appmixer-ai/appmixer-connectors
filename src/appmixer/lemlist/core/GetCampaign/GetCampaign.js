'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { campaignId } = context.messages.in.content;

        if (!campaignId) {
            throw new context.CancelError('Campaign is required!');
        }

        const { data } = await lib.apiRequest(context, { path: '/campaigns/' + lib.segment(campaignId) });
        return context.sendJson(data, 'out');
    }
};
