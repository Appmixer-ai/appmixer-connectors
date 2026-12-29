'use strict';

const lib = require('../../lib');

// Declared above module.exports (naming it in the exports while the const sits below throws):
// the output contract of one submission (the out port is dynamic). "required" lists only what Netlify always returns.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'created_at'],
    properties: {
        id: { type: 'string', title: 'Submission ID', example: '5231110b5803540aeb000019' },
        number: { type: 'integer', title: 'Number', example: 13 },
        email: { type: 'string', title: 'Email', example: 'test@example.com' },
        name: { type: 'string', title: 'Name', example: 'Jane Doe' },
        first_name: { type: 'string', title: 'First Name', example: 'Jane' },
        last_name: { type: 'string', title: 'Last Name', example: 'Doe' },
        company: { type: 'string', title: 'Company', example: 'Acme' },
        summary: { type: 'string', title: 'Summary', example: 'Hello, World' },
        body: { type: 'string', title: 'Body', example: 'Hello, World' },
        data: {
            type: 'object',
            title: 'Data',
            properties: {
                ip: { type: 'string', title: 'Data.IP', example: '127.0.0.1' }
            }
        },
        site_url: { type: 'string', title: 'Site URL', example: 'https://synergy.netlify.app' },
        created_at: { type: 'string', format: 'date-time', title: 'Created At', example: '2026-09-12T00:55:39.000Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { formId, state, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Submissions', value: 'result' });
        }

        if (!formId) {
            throw new context.CancelError('Form is required!');
        }

        const records = await lib.listSubmissions(context, { formId, state: state === 'spam' ? 'spam' : undefined });

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
