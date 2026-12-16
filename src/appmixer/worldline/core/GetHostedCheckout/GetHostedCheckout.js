'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { hostedCheckoutId } = context.messages.in.content;

        if (!hostedCheckoutId) {
            throw new context.CancelError('Hosted Checkout ID is required!');
        }

        const { data } = await lib.apiRequest(context, {
            method: 'GET',
            path: `/hostedcheckouts/${encodeURIComponent(hostedCheckoutId)}`
        });

        const created = data.createdPaymentOutput || {};
        const output = {
            hostedCheckoutId: String(hostedCheckoutId),
            status: data.status
        };
        if (created.paymentStatusCategory) {
            output.paymentStatusCategory = created.paymentStatusCategory;
        }
        if (created.payment) {
            output.payment = lib.mapPayment(created.payment);
        }

        return context.sendJson(output, 'out');
    }
};
