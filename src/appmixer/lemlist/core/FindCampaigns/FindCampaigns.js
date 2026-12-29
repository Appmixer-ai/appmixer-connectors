'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['_id', 'name', 'status'],
    properties: {
        _id: { type: 'string', title: 'Campaign ID', example: 'cam_4HrZbi8xsez4QlrnL' },
        name: { type: 'string', title: 'Name', example: 'Product Launch Campaign' },
        status: { type: 'string', title: 'Status', example: 'running' },
        createdAt: { type: 'string', format: 'date-time', title: 'Created At', example: '2025-02-20T14:45:54.230Z' },
        createdBy: { type: 'string', title: 'Created By', example: 'usr_zdTCrNFyXblc4mrYK' },
        emoji: { type: 'string', title: 'Emoji', example: '🚀' },
        labels: { type: 'array', title: 'Labels', items: { type: 'string' }, example: ['CRM'] },
        folderId: { type: 'string', title: 'Folder ID', example: 'root' },
        timezone: { type: 'string', title: 'Timezone', example: 'Europe/Paris' },
        hasError: { type: 'boolean', title: 'Has Error', example: false },
        errors: { type: 'array', title: 'Errors', items: { type: 'string' }, example: ['Your campaign does not have sender.'] }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { status, name, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Campaigns', value: 'result' });
        }

        // One page with the API's maximum page size, newest first; Find components do not paginate.
        const { data } = await lib.apiRequest(context, {
            path: '/campaigns',
            params: {
                version: 'v2',
                limit: lib.CAMPAIGNS_PAGE_SIZE,
                page: 1,
                sortBy: 'createdAt',
                sortOrder: 'desc',
                status
            }
        });
        let records = lib.campaignsFrom(data);
        // lemlist has no name filter: the name is matched within the page that was read.
        if (name) {
            const needle = String(name).toLowerCase();
            records = records.filter(campaign => String(campaign.name || '').toLowerCase().includes(needle));
        }

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
