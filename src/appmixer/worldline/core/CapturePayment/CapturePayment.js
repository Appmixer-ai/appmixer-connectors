'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { paymentId, amount, isFinal, captureReference } = context.messages.in.content;

        if (!paymentId) {
            throw new context.CancelError('Payment ID is required!');
        }

        const body = lib.compact({
            amount: amount === undefined || amount === null || amount === ''
                ? undefined
                : lib.minorUnits(context, amount),
            isFinal: isFinal === true,
            operationReferences: { merchantReference: captureReference }
        });

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: `/payments/${encodeURIComponent(paymentId)}/capture`,
            data: body,
            idempotent: true
        });

        return context.sendJson(lib.mapOperation(data, data.captureOutput), 'out');
    }
};
