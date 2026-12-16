'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { paymentId, amount, currencyCode, isFinal } = context.messages.in.content;

        if (!paymentId) {
            throw new context.CancelError('Payment ID is required!');
        }

        const hasAmount = !(amount === undefined || amount === null || amount === '');
        if (hasAmount && !currencyCode) {
            throw new context.CancelError('Currency is required when an amount is set.');
        }

        const body = lib.compact({
            amountOfMoney: hasAmount ? lib.amountOfMoney(context, amount, currencyCode) : undefined,
            isFinal: isFinal === true
        });

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: `/payments/${encodeURIComponent(paymentId)}/cancel`,
            data: body,
            idempotent: true
        });

        return context.sendJson(lib.mapPayment(data.payment), 'out');
    }
};
