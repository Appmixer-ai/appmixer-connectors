'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { paymentLinkId } = context.messages.in.content;

        if (!paymentLinkId) {
            throw new context.CancelError('Payment Link ID is required!');
        }

        try {
            await lib.apiRequest(context, {
                method: 'POST',
                path: `/paymentlinks/${encodeURIComponent(paymentLinkId)}/cancel`
            });
        } catch (error) {
            if (error.status === 409) {
                throw new context.CancelError(
                    'The payment link cannot be cancelled: it is no longer active (already paid, cancelled or expired).'
                );
            }
            throw error;
        }

        return context.sendJson({}, 'out');
    }
};
