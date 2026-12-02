'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// GET /odata/v2/JobApplication - Recruiting (key applicationId, limit 75 requests/minute).
// One page of 200, newest first: applications carry every field of their recruiting template.
const PAGE_SIZE = 200;

const ITEM_SCHEMA = schemas.jobApplication;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { jobReqId, candidateId, modifiedSince, filter, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Job Applications', value: 'result' });
        }

        const conditions = [
            jobReqId ? `jobReqId eq ${lib.numericOrQuoted(jobReqId)}` : null,
            candidateId ? `candidateId eq ${lib.numericOrQuoted(candidateId)}` : null,
            // Recruiting date fields are Edm.DateTime (no time zone).
            modifiedSince
                ? `lastModifiedDateTime ge ${lib.dateTimeLiteral(lib.toDate(context, modifiedSince, 'Modified Since'))}`
                : null,
            filter
        ];

        const records = await lib.queryEntity(context, 'JobApplication', {
            filter: lib.andFilters(...conditions),
            orderby: 'applicationId desc',
            top: PAGE_SIZE
        });

        if (!records.length) {
            return context.sendJson({ filter: lib.andFilters(...conditions) || '' }, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: records.map(lib.cleanRecord) });
    }
};
