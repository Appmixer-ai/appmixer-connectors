'use strict';

const lib = require('../../lib');

function mapAri(delivery) {

    return {
        property_id: delivery.property_id || null,
        user_id: delivery.user_id === undefined ? null : delivery.user_id,
        timestamp: delivery.timestamp,
        event: delivery.event,
        changes: Array.isArray(delivery.payload) ? delivery.payload : []
    };
}

const trigger = lib.simpleWebhookTrigger(() => ['ari'], {

    // The user of the API key, to recognise changes the account's own flows made.
    async onStart(context) {

        const { data } = await lib.apiRequest(context, { path: '/whoami' });
        return { userId: data && data.data && data.data.attributes ? data.data.attributes.id : null };
    },

    accept(context, delivery) {

        const ignoreOwn = context.properties.ignoreOwnChanges !== false;
        return !(ignoreOwn && context.state.userId && delivery.user_id === context.state.userId);
    },

    map: mapAri
});

module.exports = {

    ...trigger,

    async test(context) {

        throw new context.CancelError('Channex has no API to read past ARI change notifications. Start the flow and change availability, a rate or a restriction in Channex (or run Update Availability with another account) to see a real event.');
    },

    mapAri
};
