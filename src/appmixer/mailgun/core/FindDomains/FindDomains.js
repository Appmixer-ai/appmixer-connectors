'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'name', 'state'],
    properties: {
        id: { type: 'string', title: 'Domain ID', example: '6762d7c1a1b2c3d4e5f60718' },
        name: { type: 'string', title: 'Name', example: 'mg.example.com' },
        state: { type: 'string', title: 'State', example: 'active' },
        type: { type: 'string', title: 'Type', example: 'custom' },
        created_at: { type: 'string', title: 'Created At', example: 'Fri, 11 Dec 2026 10:00:00 GMT' },
        web_prefix: { type: 'string', title: 'Web Prefix', example: 'email' },
        web_scheme: { type: 'string', title: 'Web Scheme', example: 'https' },
        spam_action: { type: 'string', title: 'Spam Action', example: 'disabled' },
        wildcard: { type: 'boolean', title: 'Wildcard', example: false },
        require_tls: { type: 'boolean', title: 'Require TLS', example: false },
        skip_verification: { type: 'boolean', title: 'Skip Verification', example: false },
        is_disabled: { type: 'boolean', title: 'Is Disabled', example: false },
        smtp_login: { type: 'string', title: 'SMTP Login', example: 'postmaster@mg.example.com' }
    }
};

// GET /v4/domains returns at most 1000 domains per page.
const PAGE_SIZE = 1000;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { state, search, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Domains', value: 'result' });
        }

        const { data } = await lib.request(context, {
            path: '/v4/domains',
            params: lib.compact({ state, search, sort: 'name', limit: PAGE_SIZE })
        });
        const records = data && Array.isArray(data.items) ? data.items : [];
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
