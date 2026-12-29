'use strict';

const lib = require('../../lib');

module.exports = {

    async tick(context) {

        const id = lib.extractPlaylistId(context, context.properties.playlistId);
        const state = context.state || {};

        // `snapshot_id` changes with every edit of the playlist. Most ticks find it
        // unchanged and stop after this one small request instead of reading the whole
        // playlist (up to 10,000 items, 200 pages).
        const snapshotId = await lib.getPlaylistSnapshotId(context, id);
        if (state.initialized && snapshotId && snapshotId === state.snapshotId) {
            return;
        }

        // The whole playlist is read because Spotify returns it in playlist order, not
        // by `added_at`: an item may be inserted at any position, not only appended.
        const entries = await lib.fetchPlaylistEntries(context, id);
        const { fresh, initialized, highWater, atHighWater } = lib.selectNewEntries(entries, state);

        for (const entry of fresh) {
            await context.sendJson(lib.mapPlaylistItem(entry), 'out');
        }

        // The first tick only records the baseline: `selectNewEntries` emits nothing
        // until `initialized` is in the state.
        await context.saveState({ snapshotId, initialized, highWater, atHighWater });
    },

    // Flow Test Mode: the newest entry of the same playlist, read the same way tick()
    // reads it. Read-only, no state.
    async test(context) {

        const id = lib.extractPlaylistId(context, context.properties.playlistId);
        const entries = (await lib.fetchPlaylistEntries(context, id))
            .filter((entry) => entry && entry.added_at)
            .sort((a, b) => Date.parse(b.added_at) - Date.parse(a.added_at));

        if (!entries.length) {
            throw new context.CancelError('The playlist has no items to use as test data. Add a track to it and test again.');
        }

        return context.sendJson(lib.mapPlaylistItem(entries[0]), 'out');
    }
};
