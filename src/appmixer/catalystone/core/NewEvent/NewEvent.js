'use strict';

const crypto = require('crypto');
const lib = require('../../lib');

/**
 * The Event Type property as a list of event type names (comma-separated).
 */
const parseEventTypes = (context) => {

    const eventTypes = String(context.properties.eventTypes || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
    if (!eventTypes.length) {
        throw new context.CancelError('Event Type is required!');
    }
    return Array.from(new Set(eventTypes));
};

/**
 * The Alert Emails property as a list (comma- or space-separated, at most 10).
 */
const parseAlertEmails = (context) => {

    const emails = String(context.properties.alertEmails || '')
        .split(/[\s,;]+/)
        .map(value => value.trim())
        .filter(Boolean);
    if (emails.length > 10) {
        throw new context.CancelError('Alert Emails takes at most 10 email addresses.');
    }
    return emails;
};

/**
 * Body of a webhook call, parsed when it arrives as a string.
 */
const webhookBody = (context) => {

    const content = context.messages.webhook.content || {};
    let data = content.data;
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch (err) {
            data = { raw: data };
        }
    }
    return data && typeof data === 'object' ? data : {};
};

// Webhook trigger on a CatalystOne webhook subscription (POST /webhooks/subscriptions).
// CatalystOne signs nothing; the only authentication it offers is static headers on the
// subscription, so each subscription carries a random secret header that receive() checks.
module.exports = {

    async start(context) {

        const eventTypes = parseEventTypes(context);
        const alertEmails = parseAlertEmails(context);
        const secret = crypto.randomBytes(32).toString('hex');

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/webhooks/subscriptions',
            data: lib.compact({
                eventTypes,
                url: context.getWebhookUrl(),
                httpHeaders: { [lib.WEBHOOK_SECRET_HEADER]: secret },
                alertEmails: alertEmails.length ? alertEmails : undefined
            })
        });
        if (!data || !data.id) {
            throw new Error('CatalystOne did not return the ID of the webhook subscription.');
        }

        return context.saveState({ subscriptionId: data.id, secret, eventTypes });
    },

    async stop(context) {

        const { subscriptionId } = await context.loadState() || {};
        if (!subscriptionId) {
            return;
        }
        try {
            await lib.request(context, {
                method: 'DELETE',
                path: '/webhooks/subscriptions/' + encodeURIComponent(subscriptionId)
            });
        } catch (err) {
            const status = err.response && err.response.status;
            // Already removed in CatalystOne.
            if (status !== 404) {
                throw err;
            }
        }
    },

    async receive(context) {

        if (context.messages.webhook) {
            if (!lib.isAuthenticWebhook(context)) {
                await context.log({ step: 'Ignored a webhook call without the webhook secret.' });
                // Any status below 500 counts as delivered, so CatalystOne does not retry it.
                return context.response({ error: 'Forbidden' }, 403);
            }
            const payload = webhookBody(context);
            // Delivery is at-least-once: the same event can arrive more than once.
            const key = typeof payload.id === 'string' && payload.id ? payload.id : lib.hash(payload);
            if (await lib.onceByKey(context, key)) {
                await context.sendJson({
                    payload,
                    eventTypes: (context.state && context.state.eventTypes) || parseEventTypes(context),
                    receivedAt: new Date().toISOString()
                }, 'out');
            }
            return context.response();
        }
    },

    // Flow Test Mode. CatalystOne has no API that returns a past webhook event, so there is no
    // real example to emit and none is made up.
    async test(context) {

        throw new context.CancelError(
            'CatalystOne has no API to fetch a past event. Start the flow and cause the event in CatalystOne '
            + '(for example update an employee profile) to receive a real one.'
        );
    }
};
