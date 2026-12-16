'use strict';

const lib = require('../../lib');

// attendance-period.deleted: only the IDs are left to emit.
const EVENTS = ['attendance-period.deleted'];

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
                id: ids.attendancePeriodId,
                personId: ids.personId,
                ...fields
            }));
        }
    },

    async test(context) {

        // Deleted attendance periods cannot be read back from Personio, so there is no example to show.
        throw new context.CancelError('Deleted attendance periods cannot be read back from Personio, so there is no example to show.');
    }
};
