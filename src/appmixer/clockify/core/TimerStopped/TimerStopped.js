'use strict';

const lib = require('../../lib');

const EVENT = 'TIMER_STOPPED';

// test(): the newest matching record read from the REST API, in the shape the webhook delivers.
async function fetchExample(context, workspaceId) {

    const user = await lib.resolveUserId(context);
    const { data } = await lib.apiRequest(context, {
        path: lib.workspacePath(workspaceId, 'user', user, 'time-entries'),
        params: { 'page-size': 5 }
    });
    const entries = Array.isArray(data) ? data : [];
    return entries.find(entry => entry.timeInterval && entry.timeInterval.end) || null;
}

// Webhook trigger for the Clockify event TIMER_STOPPED, registered on the whole workspace.
module.exports = {

    async start(context) {

        const workspaceId = await lib.resolveWorkspaceId(context, context.properties.workspaceId);
        const registration = await lib.registerWebhook(context, { workspaceId, event: EVENT });
        return context.saveState(registration);
    },

    async stop(context) {

        const state = (await context.loadState()) || {};
        return lib.unregisterWebhook(context, state);
    },

    async receive(context) {

        if (!context.messages.webhook) {
            return;
        }
        // Clockify sends the token of this registration (kept in state) in the Clockify-Signature header.
        if (!lib.isAuthenticWebhook(context)) {
            await context.log({ step: 'Ignored a webhook call without the Clockify token of this trigger.' });
            return context.response({ error: 'Forbidden' }, 403);
        }
        const payload = context.messages.webhook.content.data;
        if (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.id) {
            await context.sendJson(payload, 'out');
        }
        return context.response();
    },

    async test(context) {

        const workspaceId = await lib.resolveWorkspaceId(context, context.properties.workspaceId);
        const example = await fetchExample(context, workspaceId);
        if (!example) {
            throw new context.CancelError('There is no finished time entry of the connected user to use as test data. Stop a timer in Clockify, or start the flow and stop a timer.');
        }
        return context.sendJson(example, 'out');
    }
};
