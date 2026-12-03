'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { paymentId, amount, currencyCode } = context.messages.in.content;

        if (!paymentId) {
            throw new context.CancelError('Payment ID is required!');
        }
        if (amount === undefined || amount === null || amount === '') {
            throw new context.CancelError('Amount is required!');
        }
        if (!currencyCode) {
            throw new context.CancelError('Currency is required!');
        }

        // Worldline does not list this operation among the idempotent ones, so no idempotence key.
        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: `/payments/${encodeURIComponent(paymentId)}/increment-authorization`,
            data: { amountOfMoney: lib.amountOfMoney(context, amount, currencyCode) }
        });

        return context.sendJson(lib.mapPayment(data.payment), 'out');
    }
};
