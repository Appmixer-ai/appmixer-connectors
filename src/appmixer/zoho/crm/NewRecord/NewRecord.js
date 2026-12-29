'use strict';

const records = require('../records');
const notifications = require('../notifications');

const EVENT_TYPE = 'create';

// Fields every record carries; GenerateRecordOutput adds the fields of the selected module.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id'],
    properties: records.COMMON_FIELDS
};

/**
 * Fires when a record is created in the selected module. The notification channel is enabled in
 * start(), renewed in tick() before it expires and disabled in stop().
 */
module.exports = {

    ITEM_SCHEMA,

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
        await notifications.sendRecords(context, ids);
        return context.response();
    },

    async test(context) {

        const record = await notifications.latestRecord(context, 'Created_Time');
        if (!record) {
            throw new context.CancelError(
                `No records of the module ${context.properties.module} found to use as test data.`
            );
        }
        return context.sendJson(record, 'out');
    }
};
