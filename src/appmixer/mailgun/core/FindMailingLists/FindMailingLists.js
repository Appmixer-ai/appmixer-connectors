'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['address'],
    properties: {
        address: { type: 'string', title: 'Address', example: 'newsletter@mg.example.com' },
        name: { type: 'string', title: 'Name', example: 'Newsletter' },
        description: { type: 'string', title: 'Description', example: 'Monthly product news' },
        access_level: { type: 'string', title: 'Access Level', example: 'readonly' },
        reply_preference: { type: 'string', title: 'Reply Preference', example: 'list' },
        created_at: { type: 'string', title: 'Created At', example: 'Fri, 11 Dec 2026 10:00:00 -0000' },
        members_count: { type: 'integer', title: 'Members Count', example: 42 }
    }
};

// GET /v3/lists returns 100 lists per page by default.
const PAGE_SIZE = 100;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { address, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Mailing Lists', value: 'result' });
        }

        const { data } = await lib.request(context, {
            path: '/v3/lists',
            params: lib.compact({ address, limit: PAGE_SIZE })
        });
        const records = data && Array.isArray(data.items) ? data.items : [];
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
