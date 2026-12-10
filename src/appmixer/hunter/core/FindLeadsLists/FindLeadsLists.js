'use strict';

const lib = require('../../lib');

// The output contract of ONE leads list. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'name', 'leads_count', 'type', 'created_at'],
    properties: {
        id: {
            type: 'integer',
            title: 'List ID',
            example: 1
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'My leads list'
        },
        leads_count: {
            type: 'integer',
            title: 'Leads Count',
            example: 10
        },
        type: {
            type: 'string',
            title: 'Type',
            example: 'static'
        },
        leads_list_folder_id: {
            type: 'integer',
            title: 'Folder ID',
            example: 3
        },
        created_at: {
            type: 'string',
            title: 'Created At',
            example: '2026-11-01 12:00:00 UTC'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { name, type, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Leads Lists',
                value: 'result'
            });
        }

        // One page of 100 lists (Hunter's maximum), newest first.
        const body = await lib.request(context, { path: '/leads_lists', params: { limit: 100 } });
        // Hunter has no filters on this endpoint: the page is filtered here.
        const needle = name ? String(name).toLowerCase() : '';
        const records = ((body.data && body.data.leads_lists) || []).filter(list => {
            return (!needle || String(list.name || '').toLowerCase().includes(needle))
                && (!type || list.type === type);
        });

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
