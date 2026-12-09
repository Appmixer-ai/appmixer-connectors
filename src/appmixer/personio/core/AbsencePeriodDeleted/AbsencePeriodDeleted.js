'use strict';

const lib = require('../../lib');

// absence-period.deleted: only the IDs are left to emit.
const EVENTS = ['absence-period.deleted'];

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
                id: ids.absencePeriodId,
                personId: ids.personId,
                ...fields
            }));
        }
    },

    async test(context) {

        // Deleted absence periods cannot be read back from Personio, so there is no example to show.
        throw new context.CancelError('Deleted absence periods cannot be read back from Personio, so there is no example to show.');
    }
};
