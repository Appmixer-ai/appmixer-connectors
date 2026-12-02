'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one position. Exported because the out port is dynamic.
const ITEM_SCHEMA = SCHEMAS.position;

// The API returns every active position in one response; the output is capped at this many.
const MAX_ITEMS = 1000;

// GET /job-requisition/positions: a flat list of all active positions (no paging, no filters).
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { search, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Positions', value: 'result' });
        }

        const { data } = await lib.request(context, { path: '/job-requisition/positions' });

        const positions = (data && Array.isArray(data.positions) ? data.positions : [])
            .filter(position => !search || lib.matchesText(search, [position.name, position.code, position.externalId]))
            .slice(0, MAX_ITEMS);

        if (!positions.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: positions });
    }
};
