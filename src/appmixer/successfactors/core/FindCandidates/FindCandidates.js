'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// GET /odata/v2/Candidate - Recruiting (key candidateId, limit 50 requests/minute).
// One page of 200, newest first: candidates carry every field of their profile template.
const PAGE_SIZE = 200;

const ITEM_SCHEMA = schemas.candidate;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { email, firstName, lastName, modifiedSince, filter, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Candidates', value: 'result' });
        }

        const conditions = [
            email ? `primaryEmail eq ${lib.quote(email)}` : null,
            firstName ? `firstName eq ${lib.quote(firstName)}` : null,
            lastName ? `lastName eq ${lib.quote(lastName)}` : null,
            // Recruiting date fields are Edm.DateTime (no time zone).
            modifiedSince
                ? `lastModifiedDateTime ge ${lib.dateTimeLiteral(lib.toDate(context, modifiedSince, 'Modified Since'))}`
                : null,
            filter
        ];

        const records = await lib.queryEntity(context, 'Candidate', {
            filter: lib.andFilters(...conditions),
            orderby: 'candidateId desc',
            top: PAGE_SIZE
        });

        if (!records.length) {
            return context.sendJson({ filter: lib.andFilters(...conditions) || '' }, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: records.map(lib.cleanRecord) });
    }
};
