'use strict';

const { webhookHandler, fetchLatestExample, getListenerParams } = require('../../commons');
const ENTITY_NAME = 'Payment';

/**
 * Fires on QuickBooks "Payment.Create" webhook events. Events arrive through the connector's
 * plugin endpoint (../../routes.js), which verifies the Intuit signature and routes them to
 * listeners of the event's realm. The payment is then read back by ID (webhookHandler).
 */
module.exports = {

    async start(context) {

        const eventName = `${ENTITY_NAME}.Create`;
        await context.log({ step: 'Registering listener', eventName, realmId: context.profileInfo?.companyId });
        return context.addListener(eventName, getListenerParams(context));
    },

    async stop(context) {

        const eventName = `${ENTITY_NAME}.Create`;
        await context.log({ step: 'Unregistering listener', eventName });
        return context.removeListener(eventName);
    },

    receive(context) {

        return webhookHandler(context, ENTITY_NAME);
    },

    async test(context) {

        // fetchLatestExample throws when the company has no payment yet, so the engine
        // falls back to the schema example.
        const record = await fetchLatestExample(context, ENTITY_NAME, 'MetaData.CreateTime');
        if (!record) {
            throw new context.CancelError('No Payment records found to use as test data.');
        }
        return context.sendJson(record, 'out');
    }
};
