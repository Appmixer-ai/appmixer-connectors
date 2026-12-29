'use strict';

const lib = require('../../lib');

// Declared above module.exports (naming it in the exports while the const sits below throws):
// the output contract of one site (the out port is dynamic). "required" lists only what Netlify always returns.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'name'],
    properties: {
        id: { type: 'string', title: 'Site ID', example: '3970e0fe-8564-4903-9a55-c5f8de49fb8b' },
        name: { type: 'string', title: 'Name', example: 'synergy' },
        url: { type: 'string', title: 'URL', example: 'http://synergy.netlify.app' },
        ssl_url: { type: 'string', title: 'SSL URL', example: 'https://synergy.netlify.app' },
        admin_url: { type: 'string', title: 'Admin URL', example: 'https://app.netlify.com/projects/synergy' },
        state: { type: 'string', title: 'State', example: 'current' },
        plan: { type: 'string', title: 'Plan', example: 'nf_team_dev' },
        custom_domain: { type: 'string', title: 'Custom Domain', example: 'www.example.com' },
        domain_aliases: {
            type: 'array',
            title: 'Domain Aliases',
            items: { type: 'string' },
            example: ['example.com']
        },
        notification_email: { type: 'string', title: 'Notification Email', example: 'me@example.com' },
        account_id: { type: 'string', title: 'Team ID', example: '5a1b2c3d4e5f6a7b8c9d0e1f' },
        account_name: { type: 'string', title: 'Team Name', example: 'Acme' },
        account_slug: { type: 'string', title: 'Team Slug', example: 'acme' },
        user_id: { type: 'string', title: 'User ID', example: '51f60d2d5803545326000005' },
        ssl: { type: 'boolean', title: 'SSL', example: true },
        force_ssl: { type: 'boolean', title: 'Force SSL', example: true },
        managed_dns: { type: 'boolean', title: 'Managed DNS', example: false },
        deploy_url: { type: 'string', title: 'Deploy URL', example: 'http://main--synergy.netlify.app' },
        screenshot_url: {
            type: 'string',
            title: 'Screenshot URL',
            example: 'https://d33wubrfki0l68.cloudfront.net/5a1b2c3d/screenshot.png'
        },
        created_at: { type: 'string', format: 'date-time', title: 'Created At', example: '2026-09-17T05:13:08.000Z' },
        updated_at: { type: 'string', format: 'date-time', title: 'Updated At', example: '2026-09-17T05:13:19.000Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { name, filter, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Sites', value: 'result' });
        }

        const params = { per_page: lib.PAGE_SIZE };
        if (name) {
            params.name = name;
        }
        if (filter) {
            params.filter = filter;
        }

        const sites = await lib.request(context, { path: '/sites', params });
        const records = Array.isArray(sites) ? sites : [];

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
