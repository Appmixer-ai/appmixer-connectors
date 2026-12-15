'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one review. Exported because the out port is dynamic.
const ITEM_SCHEMA = SCHEMAS.review;

// Maximum page size of GET /performance/reviews.
const PAGE_SIZE = 100;

// GET /performance/reviews?employeeId=&from=&to=&page=1&size=100[&embed=employee,reviewCycle]
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { employeeId, from, to, includeDetails, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Reviews', value: 'result' });
        }

        const { data } = await lib.request(context, {
            path: '/performance/reviews',
            params: {
                employeeId: employeeId ? String(employeeId).trim() : undefined,
                from: lib.toDateString(context, from, 'Started On or After'),
                to: lib.toDateString(context, to, 'Started On or Before'),
                page: 1,
                size: PAGE_SIZE,
                embed: includeDetails ? 'employee,reviewCycle' : undefined
            }
        });

        const reviews = data && Array.isArray(data.reviews) ? data.reviews : [];

        if (!reviews.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: reviews });
    }
};
