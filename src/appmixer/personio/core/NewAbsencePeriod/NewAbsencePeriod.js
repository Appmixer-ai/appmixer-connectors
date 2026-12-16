'use strict';

const lib = require('../../lib');

// absence-period.created: time off was requested or entered.
const EVENTS = ['absence-period.created'];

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
                    return { ...(await lib.getAbsencePeriod(ctx, ids.absencePeriodId)), ...fields };
                } catch (err) {
                    if (err.status !== 404) {
                        throw err;
                    }
                    return { id: ids.absencePeriodId, person: { id: ids.personId }, ...fields };
                }
            });
        }
    },

    async test(context) {

        // A real absence period of the account; Personio cannot replay past events.
        const { items } = await lib.getPage(context, '/v2/absence-periods', { limit: 1 });
        if (!items.length) {
            throw new context.CancelError('No absence periods found in Personio to show as an example.');
        }
        const period = lib.withoutMeta(items[0]);
        return context.sendJson(lib.compact({ ...period, eventName: 'absence-period.created', occurredAt: period.updated_at }), 'out');
    }
};
