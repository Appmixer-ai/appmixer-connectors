'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['address', 'subscribed'],
    properties: {
        address: { type: 'string', title: 'Address', example: 'alice@example.com' },
        name: { type: 'string', title: 'Name', example: 'Alice' },
        subscribed: { type: 'boolean', title: 'Subscribed', example: true },
        vars: { type: 'object', title: 'Variables', properties: {}, example: { plan: 'pro' } }
    }
};

// GET /v3/lists/{list_address}/members/pages returns 100 members per page by default.
const PAGE_SIZE = 100;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { listAddress, subscribed, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Members', value: 'result' });
        }

        if (lib.isEmpty(listAddress)) {
            throw new context.CancelError('Mailing List is required!');
        }

        const list = lib.requireSegment(context, listAddress, 'Mailing List');
        const { data } = await lib.request(context, {
            path: '/v3/lists/' + list + '/members/pages',
            params: lib.compact({ subscribed, limit: PAGE_SIZE })
        });
        const records = data && Array.isArray(data.items) ? data.items : [];
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
