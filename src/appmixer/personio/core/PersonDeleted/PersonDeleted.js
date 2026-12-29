'use strict';

const lib = require('../../lib');

// person.deleted: only the person ID is left to emit.
const EVENTS = ['person.deleted'];

module.exports = {

    async start(context) {

        return lib.startWebhookTrigger(context, EVENTS);
    },

    async stop(context) {

        return lib.stopWebhookTrigger(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveWebhook(context, EVENTS, async (ctx, { ids, fields }) => lib.compact({
                id: ids.personId,
                ...fields
            }));
        }
    },

    async test(context) {

        // Deleted persons cannot be read back from Personio, so there is no example to show.
        throw new context.CancelError('Deleted persons cannot be read back from Personio, so there is no example to show.');
    }
};
