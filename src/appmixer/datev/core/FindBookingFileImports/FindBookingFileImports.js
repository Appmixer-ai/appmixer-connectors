'use strict';

const lib = require('../../lib');

// The largest page DATEV lists (GET /clients/{client-id}/extf-files/jobs, "top" up to 100).
const PAGE_SIZE = 100;

const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'result'],
    properties: {
        id: { type: 'string', title: 'Job ID', example: '8a772151-6c21-40fe-96ae-4d42cbeeda5a' },
        filename: { type: 'string', title: 'File Name', example: 'EXTF_Buchungsstapel_20261101_20261130.csv' },
        result: { type: 'string', title: 'Result', example: 'succeeded' },
        number_of_accounting_records: { type: 'integer', title: 'Number of Accounting Records', example: 42 },
        date_from: { type: 'string', title: 'Date From', example: '2026-11-01' },
        date_to: { type: 'string', title: 'Date To', example: '2026-11-30' },
        fiscal_year_begin: { type: 'string', title: 'Fiscal Year Begin', example: '2026-01-01' },
        label: { type: 'string', title: 'Label', example: 'Buchungsstapel' },
        reference_id: { type: 'string', title: 'Reference ID', example: 'night-audit-2026-11-30' },
        timestamp: { type: 'string', title: 'Timestamp', example: '2026-11-30T17:55:42Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { referenceId, fileName, result, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Jobs', value: 'result' });
        }

        const { clientId } = lib.clientIdentity(context);
        const { data } = await lib.apiRequest(context, {
            api: 'extf',
            path: '/clients/' + clientId + '/extf-files/jobs',
            params: { top: PAGE_SIZE }
        });

        // The endpoint has no filters: filter here.
        const needle = fileName ? String(fileName).toLowerCase() : null;
        const jobs = (Array.isArray(data) ? data : [])
            .filter(job => !referenceId || job.reference_id === String(referenceId))
            .filter(job => !needle || String(job.filename || '').toLowerCase().includes(needle))
            .filter(job => !result || String(job.result || '').toLowerCase() === result
                || (result === 'succeeded' && String(job.result || '').toLowerCase() === 'success'));

        if (jobs.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: jobs });
    }
};
