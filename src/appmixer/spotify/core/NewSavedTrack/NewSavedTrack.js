'use strict';

const lib = require('../../lib');

module.exports = {

    async tick(context) {

        const state = context.state || {};
        const mark = state.highWater ? Date.parse(state.highWater) : null;
        const entries = [];
        let next = null;
        let pages = 0;

        // Newest first: walk back until the page reaches the previous high-water mark, so
        // a burst of saves between two ticks is not cut at one page. The first tick reads
        // one page, only to record the baseline.
        do {
            const page = await lib.fetchSavedTracksPage(context, next ? { url: next } : {});
            entries.push(...page.entries);
            next = page.next;
            pages++;

            const oldest = page.entries[page.entries.length - 1];
            const reachedMark = !state.initialized || mark === null || !oldest
                || Date.parse(oldest.added_at) <= mark;
            if (reachedMark) {
                break;
            }
        } while (next && pages < lib.MAX_SAVED_TRACK_PAGES);

        const { fresh, initialized, highWater, atHighWater } = lib.selectNewEntries(entries, state);

        for (const entry of fresh) {
            await context.sendJson(lib.mapSavedTrack(entry), 'out');
        }

        await context.saveState({ initialized, highWater, atHighWater });
    },

    // Flow Test Mode: the most recently saved track, through the same request and
    // mapping tick() uses. Read-only, no state.
    async test(context) {

        const { entries } = await lib.fetchSavedTracksPage(context, { limit: 1 });

        if (!entries.length) {
            throw new context.CancelError('The library has no saved tracks to use as test data. Like a track in Spotify and test again.');
        }

        return context.sendJson(lib.mapSavedTrack(entries[0]), 'out');
    }
};
