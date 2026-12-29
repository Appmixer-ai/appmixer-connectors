'use strict';

const lib = require('../../lib');

const EVENT = 'submission_created';

module.exports = {

    async start(context) {

        const { siteId, formId } = context.properties;
        const { hookId, token } = await lib.registerHook(context, { event: EVENT, siteId, formId });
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

    // Flow Test Mode: the newest verified submission of the form (or of the site), read with the
    // same request Find Form Submissions uses. The webhook posts the same submission object.
    async test(context) {

        const { siteId, formId } = context.properties;
        if (!siteId && !formId) {
            throw new context.CancelError('Site is required!');
        }
        const [submission] = await lib.listSubmissions(context, { formId, siteId, perPage: 1 });
        if (!submission) {
            throw new context.CancelError('This form has no submissions yet. Submit the form on your site once and test again.');
        }
        return context.sendJson(submission, 'out');
    }
};
