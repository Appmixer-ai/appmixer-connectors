'use strict';

const lib = require('../../lib');

const EVENT = 'deploy_created';

module.exports = {

    async start(context) {

        const { siteId } = context.properties;
        const { hookId, token } = await lib.registerHook(context, { event: EVENT, siteId });
        return context.saveState({ hookId, token });
    },

    async stop(context) {

        const { hookId } = await context.loadState() || {};
        return lib.unregisterHook(context, hookId);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveHook(context);
        }
    },

    // Flow Test Mode: the newest ready deploy of the site, read with the same request Find Deploys
    // uses. The webhook posts the same deploy object.
    async test(context) {

        const { siteId } = context.properties;
        if (!siteId) {
            throw new context.CancelError('Site is required!');
        }
        const [deploy] = await lib.listDeploys(context, siteId, { state: 'ready', per_page: 1 });
        if (!deploy) {
            throw new context.CancelError('This site has no published deploy yet. Deploy the site once and test again.');
        }
        return context.sendJson(deploy, 'out');
    }
};
