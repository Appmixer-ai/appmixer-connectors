'use strict';

const lib = require('../../lib');

const EVENTS = ['DatasourceCreated'];

// The webhook payload carries IDs only, so the item is read from the API.
async function toOutput(context, item, event) {

    return { ...lib.mapDataSource(item), eventType: event.eventType, eventCreatedAt: event.createdAt };
}

module.exports = {

    async start(context) {

        return lib.registerWebhooks(context, EVENTS);
    },

    async stop(context) {

        const { webhookIds } = (await context.loadState()) || {};
        return lib.unregisterWebhooks(context, webhookIds);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.handleWebhook(context, EVENTS, async event => {
                const { data } = await lib.apiRequest(context, { path: '/datasources/' + lib.encodeId(event.resourceId) });
                await context.sendJson(await toOutput(context, data.datasource, event), 'out');
            });
        }
    },

    async test(context) {

        const { data } = await lib.apiRequest(context, { path: '/datasources', params: { pageSize: 1, sort: 'createdAt:desc' } });
        const item = lib.toList(data.datasources, 'datasource')[0];
        if (!item) {
            throw new context.CancelError('There is no data source on the site yet. Publish one to Tableau to see the output of this trigger.');
        }
        return context.sendJson(await toOutput(context, item, { eventType: 'DatasourceCreated', createdAt: item.createdAt }), 'out');
    }
};
