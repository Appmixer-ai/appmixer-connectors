/* eslint-disable camelcase */
'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { orderId, orderStateId, sendEmail } = context.messages.in.content;

        if (!orderId) {
            throw new context.CancelError('Order ID is required!');
        }
        if (!orderStateId) {
            throw new context.CancelError('Order Status is required!');
        }

        // A new order_histories record moves the order to the given state
        // (OrderHistory::addWs also updates the order's current_state).
        const xml = lib.buildResourceXml('order_history', {
            id_order: orderId,
            id_order_state: orderStateId
        });

        const params = sendEmail ? { sendemail: 1 } : {};

        let data;
        try {
            data = await lib.psRequest(context, {
                method: 'POST',
                path: '/order_histories',
                params,
                data: xml,
                headers: { 'Content-Type': 'text/xml' }
            });
        } catch (err) {
            // PrestaShop answers an unknown order with 403 "No permission for this key on this shop"
            // and an unknown status with an empty 500. Find out which input is wrong.
            await assertExists(context, `/orders/${orderId}`, `Order ${orderId} not found.`);
            await assertExists(context, `/order_states/${orderStateId}`, `Order status ${orderStateId} not found.`);
            throw err;
        }

        return context.sendJson(data.order_history || data, 'out');
    }
};

async function assertExists(context, path, message) {

    try {
        await lib.psRequest(context, { path, params: { display: '[id]' } });
    } catch (err) {
        if (err.response?.status === 404) {
            throw new context.CancelError(message);
        }
        // Anything else (network, auth) says nothing about the input; let the original error surface.
    }
}
