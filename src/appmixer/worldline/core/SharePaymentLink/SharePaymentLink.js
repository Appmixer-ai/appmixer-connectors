'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { paymentLinkId, recipient, locale } = context.messages.in.content;

        if (!paymentLinkId) {
            throw new context.CancelError('Payment Link ID is required!');
        }
        if (!recipient) {
            throw new context.CancelError('Recipient Email is required!');
        }
        if (!locale) {
            throw new context.CancelError('Locale is required!');
        }

        await lib.apiRequest(context, {
            method: 'POST',
            path: `/paymentlinks/${encodeURIComponent(paymentLinkId)}/share`,
            data: { recipient, channel: 'email', locale }
        });

        return context.sendJson({}, 'out');
    }
};
