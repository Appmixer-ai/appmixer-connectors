'use strict';

const crypto = require('crypto');
const lib = require('./lib');
const { makeRequest, statusOf } = require('./commons');

// Graph allows 4320 minutes (just under 3 days) for chat message, channel message and team member
// subscriptions when a lifecycle notification URL is set, and only 60 minutes without one.
// https://learn.microsoft.com/en-us/graph/api/resources/subscription#subscription-lifetime
const LIFETIME_MS = 4230 * 60 * 1000;

// Renew early so a slow or throttled request cannot miss the expiry.
const RENEW_BEFORE_MS = 5 * 60 * 1000;

// The engine rounds any delay below a minute up to a minute; say so instead of relying on it.
const MIN_TIMEOUT_MS = 60 * 1000;

// Graph retries a notification it did not get a 2xx for within a few seconds, so the same change
// can arrive twice. Remember handled notifications for a while.
const DEDUPE_TTL_MS = 10 * 60 * 1000;

const expiresAt = () => new Date(Date.now() + LIFETIME_MS);

const scheduleRenewal = (context, expiration) => {

    return context.setTimeout({ renew: true }, Math.max(expiration - Date.now() - RENEW_BEFORE_MS, MIN_TIMEOUT_MS));
};

/**
 * Create the subscription and remember what it takes to renew or rebuild it. It does not schedule
 * a renewal: the caller decides, so a rebuild does not start a second timer chain.
 * @param {object} context
 * @param {string} resource - the Graph resource to watch, e.g. `/chats/{id}/messages`
 * @param {string} changeType
 * @return {Promise<Date>} the expiration
 */
const createSubscription = async (context, resource, changeType) => {

    const expiration = expiresAt();
    // A random secret per subscription. Graph sends it back with every notification and
    // lifecycle event, so a call that does not carry it did not come from this subscription.
    const clientState = crypto.randomBytes(32).toString('hex');
    const webhookUrl = context.getWebhookUrl();

    // Saved before the request: Graph validates the URL and may deliver the first notification
    // before the POST returns.
    await context.stateSet('clientState', clientState);
    await context.stateSet('resource', resource);
    await context.stateSet('changeType', changeType);

    const { data } = await makeRequest(context, {
        method: 'POST',
        path: '/subscriptions',
        data: {
            changeType,
            resource,
            notificationUrl: webhookUrl,
            // Lifecycle events arrive on the same URL; `lifecycleEvent` tells them apart.
            lifecycleNotificationUrl: webhookUrl,
            expirationDateTime: expiration.toISOString(),
            clientState
        }
    });

    await context.stateSet('subscriptionId', data.id);
    return expiration;
};

/**
 * Push the expiry out. Resolves to null when Graph no longer knows the subscription.
 * @param {object} context
 * @param {string} subscriptionId
 * @return {Promise<Date|null>}
 */
const patchExpiration = async (context, subscriptionId) => {

    const expiration = expiresAt();

    try {
        await makeRequest(context, {
            method: 'PATCH',
            path: `/subscriptions/${lib.segment(subscriptionId)}`,
            data: { expirationDateTime: expiration.toISOString() }
        });
    } catch (error) {
        if (statusOf(error) === 404) {
            return null;
        }
        throw error;
    }

    return expiration;
};

const rebuild = async (context) => {

    return createSubscription(
        context,
        await context.stateGet('resource'),
        await context.stateGet('changeType') || 'created'
    );
};

/**
 * Keep the subscription alive across the events Graph raises on its own.
 * https://learn.microsoft.com/en-us/graph/change-notifications-lifecycle-events
 * @param {object} context
 * @param {object} notification
 * @return {Promise<void>}
 */
const handleLifecycle = async (context, notification) => {

    const event = notification.lifecycleEvent;
    const subscriptionId = await context.stateGet('subscriptionId');

    if (event === 'reauthorizationRequired') {
        // Reauthorizing keeps the subscription ID, so the pending renewal stays valid.
        try {
            await makeRequest(context, {
                method: 'POST',
                path: `/subscriptions/${lib.segment(subscriptionId)}/reauthorize`
            });
            return;
        } catch (error) {
            if (statusOf(error) !== 404) {
                throw error;
            }
        }
        // Graph no longer knows it: rebuild on the renewal path, after this call is answered.
        await context.setTimeout({ rebuild: true }, MIN_TIMEOUT_MS);
    } else if (event === 'subscriptionRemoved') {
        // Creating a subscription makes Graph validate this webhook URL, so it is not done while
        // Graph waits for the answer to this call.
        await context.setTimeout({ rebuild: true }, MIN_TIMEOUT_MS);
    } else {
        // 'missed': some notifications could not be delivered. The event names none of them.
        await context.log({ step: 'Microsoft Graph reports missed change notifications', event, subscriptionId });
    }
};

module.exports = {

    LIFETIME_MS,
    RENEW_BEFORE_MS,

    /**
     * Subscribe and schedule the first renewal.
     * @param {object} context
     * @param {object} options
     * @param {string} options.resource
     * @param {string} [options.changeType]
     * @return {Promise<*>}
     */
    async start(context, { resource, changeType = 'created' }) {

        const expiration = await createSubscription(context, resource, changeType);
        return scheduleRenewal(context, expiration);
    },

    /**
     * Answer a timeout message: renew the subscription (or rebuild it when Graph dropped it) and
     * re-arm the renewal. A `rebuild` timeout only rebuilds; the renewal chain keeps running.
     * @param {object} context
     * @return {Promise<*>}
     */
    async onTimeout(context) {

        const subscriptionId = await context.stateGet('subscriptionId');

        if (context.messages.timeout.content?.rebuild) {
            const expiration = subscriptionId ? await patchExpiration(context, subscriptionId) : null;
            if (!expiration) {
                await rebuild(context);
            }
            return;
        }

        const expiration = subscriptionId ? await patchExpiration(context, subscriptionId) : null;
        return scheduleRenewal(context, expiration || await rebuild(context));
    },

    /**
     * Handle a call to the webhook URL: the validation handshake, lifecycle events and change
     * notifications. Every notification must carry the subscription's secret (`clientState`);
     * a call with any other one is refused and nothing is emitted.
     * @param {object} context
     * @param {function(object): Promise<void>} onNotification - called for each change notification
     * @return {Promise<*>}
     */
    async handleWebhook(context, onNotification) {

        const { data, query } = context.messages.webhook.content;

        if (query?.validationToken) {
            // https://learn.microsoft.com/en-us/graph/change-notifications-delivery-webhooks#notificationurl-validation
            return context.response(query.validationToken, 200, { 'Content-Type': 'text/plain' });
        }

        const notifications = Array.isArray(data?.value) ? data.value : [];
        const secret = await context.stateGet('clientState');
        const authentic = notifications.length > 0
            && notifications.every(notification => lib.isAuthenticSecret(secret, notification?.clientState));

        if (!authentic) {
            await context.log({ step: 'Refused a webhook call without this subscription\'s clientState' });
            return context.response({ error: 'Forbidden' }, 403);
        }

        for (const notification of notifications) {
            if (notification.lifecycleEvent) {
                await handleLifecycle(context, notification);
                continue;
            }
            const key = `microsoft-teams-notification-${context.componentId}-${notification.resource}`;
            if (await context.staticCache.get(key)) {
                continue;
            }
            await context.staticCache.set(key, true, DEDUPE_TTL_MS);
            await onNotification(notification);
        }

        return context.response('', 202);
    },

    /**
     * Delete the subscription. One Graph already dropped is not an error.
     * @param {object} context
     * @return {Promise<void>}
     */
    async stop(context) {

        const subscriptionId = await context.stateGet('subscriptionId');
        if (!subscriptionId) {
            return;
        }

        try {
            await makeRequest(context, {
                method: 'DELETE',
                path: `/subscriptions/${lib.segment(subscriptionId)}`
            });
        } catch (error) {
            if (statusOf(error) !== 404) {
                throw error;
            }
        }

        await context.stateUnset('subscriptionId');
    },

    /**
     * IDs from a notification's `resource`, e.g. `chats('19:x@thread.v2')/messages('1616990032035')`.
     * The IDs are matched, not the path reused, so a notification cannot point the request elsewhere.
     * @param {string} resource
     * @param {string[]} collections - collection names in order, e.g. ['chats', 'messages']
     * @return {string[]|null} one ID per collection (missing trailing ones are undefined), or null
     */
    parseResource(resource, collections) {

        if (typeof resource !== 'string') {
            return null;
        }
        const ids = [];
        const pattern = /([A-Za-z]+)\('([^']*)'\)/g;
        let match;
        while ((match = pattern.exec(resource)) !== null) {
            ids.push([match[1].toLowerCase(), match[2]]);
        }
        if (ids.length < 2) {
            return null;
        }
        const result = [];
        for (let i = 0; i < collections.length; i++) {
            if (!ids[i]) {
                result.push(undefined);
                continue;
            }
            if (ids[i][0] !== collections[i].toLowerCase()) {
                return null;
            }
            result.push(ids[i][1]);
        }
        return result;
    }
};
