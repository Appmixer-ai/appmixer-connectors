'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { leadId } = context.messages.in.content;

        if (!leadId) {
            throw new context.CancelError('Lead is required!');
        }

        // lemlist does not resume a lead whose campaign reached its end date: it stays isPaused: true.
        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/leads/start/' + lib.segment(leadId) });
        return context.sendJson(lib.leadsResult(data), 'out');
    }
};
