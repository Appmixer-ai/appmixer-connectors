'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { paymentId } = context.messages.in.content;

        if (!paymentId) {
            throw new context.CancelError('Payment ID is required!');
        }

        // /details rather than /payments/{id}: it returns the operations and the current state
        // even for the ID of an earlier operation.
        const { data } = await lib.apiRequest(context, {
            method: 'GET',
            path: `/payments/${encodeURIComponent(paymentId)}/details`
        });

        // The OpenAPI spec names the list "Operations"; the guides use "operations".
        const operations = data.operations || data.Operations || [];

        return context.sendJson({
            ...lib.mapPayment(data),
            operations: operations.map(operation => lib.mapOperation(operation, operation))
        }, 'out');
    }
};
