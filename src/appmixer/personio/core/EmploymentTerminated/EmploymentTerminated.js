'use strict';

const lib = require('../../lib');

// employment.terminated: sent at 23:59 UTC on the termination date. Emits the person.
const EVENTS = ['employment.terminated'];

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

                // The record as it is now; a person deleted in the meantime yields the IDs only.
                try {
                    return { ...(await lib.getPerson(ctx, ids.personId)), ...fields };
                } catch (err) {
                    if (err.status !== 404) {
                        throw err;
                    }
                    return { id: ids.personId, ...fields };
                }
            });
        }
    },

    async test(context) {

        // A real person of the account; Personio cannot replay past events.
        const { items } = await lib.getPage(context, '/v2/persons', { limit: 1, status: 'INACTIVE' });
        if (!items.length) {
            throw new context.CancelError('No persons found in Personio to show as an example.');
        }
        const person = lib.withoutMeta(items[0]);
        return context.sendJson(lib.compact({ ...person, eventName: 'employment.terminated', occurredAt: person.updated_at }), 'out');
    }
};
