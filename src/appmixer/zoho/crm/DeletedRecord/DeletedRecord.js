'use strict';

const records = require('../records');
const notifications = require('../notifications');

const EVENT_TYPE = 'delete';

/**
 * Fires when a record is deleted in the selected module. The record is gone by then, so the output
 * is its ID and module. The notification channel is enabled in start(), renewed in tick() before
 * it expires and disabled in stop().
 */
module.exports = {

    async start(context) {

        return notifications.start(context, EVENT_TYPE);
    },

    async stop(context) {

        return notifications.stop(context);
    },

    async tick(context) {

        return notifications.renew(context, EVENT_TYPE);
    },

    async receive(context) {

        if (!context.messages.webhook) {
            return;
        }
        const ids = await notifications.verify(context, EVENT_TYPE);
        if (ids === null) {
            return context.response({ message: 'Unknown notification channel.' }, 403);
        }
        const { server_time: serverTime } = context.messages.webhook.content.data;
        const deletedTime = (serverTime ? new Date(Number(serverTime)) : new Date()).toISOString();
        for (const id of ids) {
            await context.sendJson({ id, module: context.properties.module, deletedTime }, 'out');
        }
        return context.response();
    },

    async test(context) {

        const moduleName = records.assertModule(context, context.properties.module);
        const client = records.makeClient(context);
        const response = await client.request('GET', client.path(`/${moduleName}/deleted`), {
            // eslint-disable-next-line camelcase
            params: { type: 'all', per_page: 1 }
        });
        const latest = response?.data?.[0];
        if (!latest) {
            throw new context.CancelError(`No deleted records of the module ${moduleName} found to use as test data.`);
        }
        return context.sendJson({
            id: latest.id,
            module: moduleName,
            deletedTime: new Date(latest.deleted_time).toISOString()
        }, 'out');
    }
};
