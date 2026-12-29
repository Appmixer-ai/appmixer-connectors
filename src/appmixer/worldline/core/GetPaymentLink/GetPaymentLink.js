'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { paymentLinkId } = context.messages.in.content;

        if (!paymentLinkId) {
            throw new context.CancelError('Payment Link ID is required!');
        }

        const { data } = await lib.apiRequest(context, {
            method: 'GET',
            path: `/paymentlinks/${encodeURIComponent(paymentLinkId)}`
        });

        return context.sendJson(lib.mapPaymentLink(data), 'out');
    }
};
