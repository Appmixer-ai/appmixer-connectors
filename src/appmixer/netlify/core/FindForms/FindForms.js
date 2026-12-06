'use strict';

const lib = require('../../lib');

// Declared above module.exports (naming it in the exports while the const sits below throws):
// the output contract of one form (the out port is dynamic). "required" lists only what Netlify always returns.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'site_id', 'name'],
    properties: {
        id: { type: 'string', title: 'Form ID', example: 'ac0865cc46440b1e64666f520e8d88d670c8a2f6' },
        site_id: { type: 'string', title: 'Site ID', example: '0d3a9d2f-ef94-4380-93df-27ee400e2048' },
        name: { type: 'string', title: 'Name', example: 'contact' },
        paths: {
            type: 'array',
            title: 'Paths',
            items: { type: 'string' },
            example: ['/index']
        },
        submission_count: { type: 'integer', title: 'Submission Count', example: 3 },
        fields: {
            type: 'array',
            title: 'Fields',
            items: {
                type: 'object',
                properties: {
                    name: { type: 'string', title: 'Name', example: 'email' },
                    type: { type: 'string', title: 'Type', example: 'email' }
                }
            },
            example: [
                { name: 'name', type: 'text' },
                { name: 'email', type: 'email' }
            ]
        },
        created_at: { type: 'string', format: 'date-time', title: 'Created At', example: '2026-09-18T20:26:19.000Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { siteId, name, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Forms', value: 'result' });
        }

        if (!siteId) {
            throw new context.CancelError('Site is required!');
        }

        let records = await lib.listForms(context, siteId);
        // The forms endpoint has no filters: the name filter applies to the page Netlify returns.
        if (name) {
            const wanted = String(name).trim().toLowerCase();
            records = records.filter(form => String(form.name || '').toLowerCase() === wanted);
        }

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
