'use strict';

const lib = require('../../lib');

// Activities created up to this long before the newest one already read are asked for again, so one
// that lemlist records late is not missed; the IDs read in that window are skipped.
const OVERLAP_MS = 5 * 60 * 1000;
// The most pages one tick reads (1,000 activities).
const MAX_PAGES = 10;

/**
 * Activities created since the given time, all pages up to MAX_PAGES.
 */
async function activitiesSince(context, since) {

    const { type, campaignId } = context.properties;
    const items = [];
    for (let page = 0; page < MAX_PAGES; page++) {
        const batch = await lib.fetchActivities(context, {
            type,
            campaignId,
            minDate: since,
            limit: lib.ACTIVITIES_PAGE_SIZE,
            offset: page * lib.ACTIVITIES_PAGE_SIZE
        });
        items.push(...batch);
        if (batch.length < lib.ACTIVITIES_PAGE_SIZE) {
            return { items, truncated: false };
        }
    }
    return { items, truncated: true };
}

const byCreatedAt = (a, b) => String(a.createdAt).localeCompare(String(b.createdAt));

module.exports = {

    async tick(context) {

        const state = context.state || {};
        if (!state.since) {
            // First tick: start from now, older activities are not new.
            return context.saveState({ since: new Date().toISOString(), known: [] });
        }

        const from = new Date(new Date(state.since).getTime() - OVERLAP_MS).toISOString();
        const { items, truncated } = await activitiesSince(context, from);
        if (truncated) {
            await context.log({
                step: 'More than ' + (MAX_PAGES * lib.ACTIVITIES_PAGE_SIZE)
                    + ' activities since the last check; the rest is read on the next tick.'
            });
        }
        if (!items.length) {
            return;
        }

        const known = new Set(state.known || []);
        const fresh = items.filter(activity => activity['_id'] && !known.has(activity['_id'])).sort(byCreatedAt);
        for (const activity of fresh) {
            await context.sendJson(activity, 'out');
        }

        const newest = items.reduce(
            (max, activity) => (String(activity.createdAt) > max ? String(activity.createdAt) : max),
            state.since
        );
        const windowStart = new Date(new Date(newest).getTime() - OVERLAP_MS).toISOString();
        const keep = items
            .filter(activity => String(activity.createdAt) >= windowStart)
            .map(activity => activity['_id'])
            .concat((state.known || []).filter(id => !items.some(activity => activity['_id'] === id)));
        await context.saveState({ since: newest, known: Array.from(new Set(keep)).slice(-2000) });
    },

    async test(context) {

        const { type, campaignId } = context.properties;
        const [activity] = await lib.fetchActivities(context, { type, campaignId, limit: 1 });
        if (!activity) {
            throw new context.CancelError('No matching activity in lemlist yet.');
        }
        return context.sendJson(activity, 'out');
    }
};
