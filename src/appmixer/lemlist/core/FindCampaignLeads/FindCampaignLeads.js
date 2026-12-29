'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['_id', 'state'],
    properties: {
        _id: { type: 'string', title: 'Lead ID', example: 'lea_A1B2C3D4E5F6G7H8I9' },
        contactId: { type: 'string', title: 'Contact ID', example: 'ctc_Z9Y8X7W6V5U4T3S2R1' },
        state: { type: 'string', title: 'State', example: 'scanned' },
        createdAt: { type: 'string', format: 'date-time', title: 'Added At', example: '2026-03-02T08:15:00.000Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { campaignId, state, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Leads', value: 'result' });
        }

        if (!campaignId) {
            throw new context.CancelError('Campaign is required!');
        }

        // One page with the API's maximum page size (500, newest first); Find components do not paginate.
        const { data } = await lib.apiRequest(context, {
            path: '/campaigns/' + lib.segment(campaignId) + '/leads/',
            params: { state, limit: lib.CAMPAIGN_LEADS_PAGE_SIZE }
        });
        const records = Array.isArray(data) ? data : [];

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
