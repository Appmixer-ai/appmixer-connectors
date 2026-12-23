'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one requisition in the list. Exported because the out port is dynamic.
const ITEM_SCHEMA = SCHEMAS.requisitionSummary;

// The API caps the page size at 500.
const PAGE_SIZE = 500;

const STATUSES = ['DRAFT', 'AWAITING', 'DECLINED', 'APPROVED', 'RESERVED', 'HIRED', 'WITHDRAW', 'REQUESTED_AMENDMENT'];

/**
 * The Status input as a list of statuses: an array from the multiselect, or a comma-separated
 * string mapped from a variable.
 */
const toStatuses = (context, status) => {

    const values = (Array.isArray(status) ? status : String(status || '').split(','))
        .map(value => String(value).trim().toUpperCase())
        .filter(Boolean);
    const unknown = values.filter(value => !STATUSES.includes(value));
    if (unknown.length) {
        throw new context.CancelError(`Unknown requisition status: ${unknown.join(', ')}. Use ${STATUSES.join(', ')}.`);
    }
    return values;
};

// GET /job-requisition/requisitions?status=..&page=1&size=500&orderBy=MODIFIED_AT&sortOrder=DESC
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { status, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Requisitions', value: 'result' });
        }

        const { data } = await lib.request(context, {
            path: '/job-requisition/requisitions',
            params: {
                status: toStatuses(context, status),
                page: 1,
                size: PAGE_SIZE,
                orderBy: 'MODIFIED_AT',
                sortOrder: 'DESC'
            }
        });

        const requisitions = data && Array.isArray(data.requisitions) ? data.requisitions : [];

        if (!requisitions.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: requisitions });
    }
};
