'use strict';

const lib = require('../../lib');

// attendance-period.updated: times, project, comment or approval changed.
const EVENTS = ['attendance-period.updated'];

module.exports = {

    async start(context) {

        return lib.startWebhookTrigger(context, EVENTS);
    },

    async stop(context) {

        return lib.stopWebhookTrigger(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveWebhook(context, EVENTS, async (ctx, { ids, fields }) => {

                try {
                    return { ...(await lib.getAttendancePeriod(ctx, ids.attendancePeriodId)), ...fields };
                } catch (err) {
                    if (err.status !== 404) {
                        throw err;
                    }
                    return { id: ids.attendancePeriodId, person: { id: ids.personId }, ...fields };
                }
            });
        }
    },

    async test(context) {

        // A real attendance period of the account; Personio cannot replay past events.
        const { items } = await lib.getPage(context, '/v2/attendance-periods', { limit: 1, sort: '-updated_at' });
        if (!items.length) {
            throw new context.CancelError('No attendance periods found in Personio to show as an example.');
        }
        const period = lib.withoutMeta(items[0]);
        return context.sendJson(lib.compact({ ...period, eventName: 'attendance-period.updated', occurredAt: period.updated_at }), 'out');
    }
};
