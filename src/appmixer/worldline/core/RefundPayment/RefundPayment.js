'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { paymentId, amount, currencyCode, reason, isFinal, refundReference } = context.messages.in.content;

        if (!paymentId) {
            throw new context.CancelError('Payment ID is required!');
        }
        if (amount === undefined || amount === null || amount === '') {
            throw new context.CancelError('Amount is required!');
        }
        if (!currencyCode) {
            throw new context.CancelError('Currency is required!');
        }

        const body = lib.compact({
            amountOfMoney: lib.amountOfMoney(context, amount, currencyCode),
            reason,
            isFinal: isFinal === true,
            operationReferences: { merchantReference: refundReference }
        });

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: `/payments/${encodeURIComponent(paymentId)}/refund`,
            data: body,
            idempotent: true
        });

        return context.sendJson(lib.mapOperation(data, data.refundOutput), 'out');
    }
};
