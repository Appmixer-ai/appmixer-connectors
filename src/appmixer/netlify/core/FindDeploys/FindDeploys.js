'use strict';

const lib = require('../../lib');

// Declared above module.exports (naming it in the exports while the const sits below throws):
// the output contract of one deploy (the out port is dynamic). "required" lists only what Netlify always returns.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'site_id', 'state'],
    properties: {
        id: { type: 'string', title: 'Deploy ID', example: '6752a1b2c3d4e5f6a7b8c9d0' },
        site_id: { type: 'string', title: 'Site ID', example: '3970e0fe-8564-4903-9a55-c5f8de49fb8b' },
        build_id: { type: 'string', title: 'Build ID', example: '6752a1b2c3d4e5f6a7b8c9cf' },
        state: { type: 'string', title: 'State', example: 'ready' },
        name: { type: 'string', title: 'Site Name', example: 'synergy' },
        title: { type: 'string', title: 'Title', example: 'Update the pricing page' },
        context: { type: 'string', title: 'Context', example: 'production' },
        branch: { type: 'string', title: 'Branch', example: 'main' },
        commit_ref: { type: 'string', title: 'Commit Ref', example: '1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e' },
        commit_url: {
            type: 'string',
            title: 'Commit URL',
            example: 'https://github.com/acme/synergy/commit/1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e'
        },
        url: { type: 'string', title: 'Site URL', example: 'http://synergy.netlify.app' },
        ssl_url: { type: 'string', title: 'Site SSL URL', example: 'https://synergy.netlify.app' },
        admin_url: { type: 'string', title: 'Admin URL', example: 'https://app.netlify.com/projects/synergy' },
        deploy_url: { type: 'string', title: 'Deploy URL', example: 'http://6752a1b2c3d4e5f6a7b8c9d0--synergy.netlify.app' },
        deploy_ssl_url: { type: 'string', title: 'Deploy SSL URL', example: 'https://6752a1b2c3d4e5f6a7b8c9d0--synergy.netlify.app' },
        error_message: { type: 'string', title: 'Error Message', example: 'Build script returned non-zero exit code: 2' },
        draft: { type: 'boolean', title: 'Draft', example: false },
        locked: { type: 'boolean', title: 'Locked', example: false },
        skipped: { type: 'boolean', title: 'Skipped', example: false },
        framework: { type: 'string', title: 'Framework', example: 'astro' },
        created_at: { type: 'string', format: 'date-time', title: 'Created At', example: '2026-12-01T09:00:00.000Z' },
        updated_at: { type: 'string', format: 'date-time', title: 'Updated At', example: '2026-12-01T09:01:30.000Z' },
        published_at: { type: 'string', format: 'date-time', title: 'Published At', example: '2026-12-01T09:01:30.000Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { siteId, state, branch, deployContext, latestPublished, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Deploys', value: 'result' });
        }

        if (!siteId) {
            throw new context.CancelError('Site is required!');
        }

        const params = {};
        if (state) {
            params.state = state;
        }
        if (branch) {
            params.branch = branch;
        }
        if (deployContext === 'production') {
            params.production = true;
        } else if (deployContext === 'deploy-preview') {
            params['deploy-previews'] = true;
        }
        if (lib.toBoolean(latestPublished)) {
            params['latest-published'] = true;
        }

        const records = await lib.listDeploys(context, siteId, params);

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
