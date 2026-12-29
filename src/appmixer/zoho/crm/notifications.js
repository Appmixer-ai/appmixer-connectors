'use strict';

const crypto = require('crypto');
const records = require('./records');

// CRM instant notifications: https://www.zoho.com/crm/developer/docs/api/v8/notifications/enable.html
// The channel is asked for 23 hours and replaced by a new one two hours before it expires (tick()).
const CHANNEL_LIFETIME_MS = 23 * 60 * 60 * 1000;
const RENEW_BEFORE_MS = 2 * 60 * 60 * 1000;

// Operation Zoho sends in the notification body for each event type.
const OPERATIONS = { create: 'insert', edit: 'update', delete: 'delete' };

/**
 * ISO 8601 with an offset, the format Zoho expects for channel_expiry.
 * @param {Date} date
 * @returns {string}
 */
const formatExpiry = date => date.toISOString().replace(/\.\d{3}Z$/, '+00:00');

/**
 * Enables a notification channel for one event of the module.
 * @param {Object} context
 * @param {string} event e.g. 'Leads.create'
 * @param {string} token Sent back in every notification, checked in verify().
 * @returns {Promise<{ channelId: string, channelExpiry: string }>}
 */
const subscribe = async (context, event, token) => {

    const channelId = `${Date.now()}${crypto.randomInt(1000, 10000)}`;
    const channelExpiry = formatExpiry(new Date(Date.now() + CHANNEL_LIFETIME_MS));
    const client = records.makeClient(context);
    let result;
    try {
        result = await client.executeBulkRequest('POST', client.path('/actions/watch'), 'watch', {
            data: {
                watch: [{
                    /* eslint-disable camelcase */
                    channel_id: channelId,
                    events: [event],
                    channel_expiry: channelExpiry,
                    notify_url: context.getWebhookUrl(),
                    /* eslint-enable camelcase */
                    token
                }]
            }
        });
    } catch (err) {
        throw records.explainError(err);
    }
    return { channelId, channelExpiry: result?.details?.events?.[0]?.channel_expiry || channelExpiry };
};

/**
 * Disables a notification channel.
 * @param {Object} context
 * @param {string} channelId
 */
const unsubscribe = async (context, channelId) => records.makeClient(context).unsubscribe(channelId);

const eventName = (context, eventType) => {

    return `${records.assertModule(context, context.properties.module)}.${eventType}`;
};

module.exports = {

    /**
     * start(): enables the channel and keeps its id, expiry and verification token in the state.
     * @param {Object} context
     * @param {'create'|'edit'|'delete'} eventType
     */
    async start(context, eventType) {

        const token = crypto.randomBytes(16).toString('hex');
        const { channelId, channelExpiry } = await subscribe(context, eventName(context, eventType), token);
        return context.saveState({ channelId, channelExpiry, token });
    },

    /**
     * stop(): disables the channel.
     * @param {Object} context
     */
    async stop(context) {

        const { channelId } = await context.loadState();
        if (channelId) {
            await unsubscribe(context, channelId);
        }
    },

    /**
     * tick(): replaces the channel with a new one before it expires.
     * @param {Object} context
     * @param {'create'|'edit'|'delete'} eventType
     */
    async renew(context, eventType) {

        let lock;
        try {
            lock = await context.lock(context.componentId, { ttl: 60 * 1000, maxRetryCount: 0 });
        } catch (err) {
            // Another tick is renewing the channel.
            return;
        }
        try {
            const state = await context.loadState();
            if (!state.channelId || Date.parse(state.channelExpiry) - Date.now() > RENEW_BEFORE_MS) {
                return;
            }
            // The new channel first, then the old one off: no notification is lost in between.
            const { channelId, channelExpiry } = await subscribe(context, eventName(context, eventType), state.token);
            await context.saveState({ ...state, channelId, channelExpiry, previousChannelId: state.channelId });
            try {
                await unsubscribe(context, state.channelId);
            } catch (err) {
                // The old channel expires on its own within two hours.
                await context.log({ step: 'Could not disable the previous notification channel', error: err.message });
            }
        } finally {
            await lock.unlock();
        }
    },

    /**
     * receive(): checks the notification came from this trigger's channel (token + channel id)
     * and returns the ids of the records it is about, or null when it is not ours.
     * @param {Object} context
     * @param {'create'|'edit'|'delete'} eventType
     * @returns {Promise<Array<string>|null>} Record ids, [] for a notification of another event.
     */
    async verify(context, eventType) {

        const payload = context.messages.webhook.content.data || {};
        const state = await context.loadState();
        const knownChannel = [state.channelId, state.previousChannelId].includes(String(payload.channel_id));
        if (!state.token || payload.token !== state.token || !knownChannel) {
            return null;
        }
        if (payload.operation !== OPERATIONS[eventType]) {
            return [];
        }
        return Array.isArray(payload.ids) ? payload.ids.map(String) : [];
    },

    /**
     * Sends the current version of each record. All of them are read first: when a request fails,
     * the engine repeats the whole notification and no record is sent twice.
     * @param {Object} context
     * @param {Array<string>} ids
     */
    async sendRecords(context, ids) {

        const moduleName = context.properties.module;
        const found = [];
        for (const id of ids) {
            const record = await records.getRecord(context, moduleName, id);
            if (record) {
                found.push(record);
            } else {
                await context.log({ step: 'The record does not exist any more, skipped', id });
            }
        }
        for (const record of found) {
            await context.sendJson(record, 'out');
        }
    },

    /**
     * Flow Test Mode: the newest record of the module by the given time field (read only).
     * @param {Object} context
     * @param {'Created_Time'|'Modified_Time'} sortBy
     * @returns {Promise<Object|null|undefined>}
     */
    async latestRecord(context, sortBy) {

        const moduleName = records.assertModule(context, context.properties.module);
        const [latest] = await records.listRecords(context, moduleName, { fields: [sortBy], sortBy, perPage: 1 });
        // The listing returns the asked fields only, the trigger sends whole records.
        return latest && records.getRecord(context, moduleName, latest.id);
    }
};
