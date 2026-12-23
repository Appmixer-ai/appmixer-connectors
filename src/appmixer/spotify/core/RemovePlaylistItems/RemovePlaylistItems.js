'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { playlistId, uris, snapshotId } = context.messages.in.content || {};

        if (!playlistId) {
            throw new context.CancelError('Playlist ID is required!');
        }

        const id = lib.extractPlaylistId(context, playlistId);
        // Removing a URI removes every occurrence of it, so a repeated URI adds nothing.
        const items = [...new Set(lib.parseUris(context, uris))];

        // Unlike ReplacePlaylistItems, an empty list here is a mistake, never a request.
        if (!items.length) {
            throw new context.CancelError('Track URIs are required!');
        }

        let currentSnapshot = null;

        // `DELETE /v1/playlists/{id}/items` takes at most 100 items per call. The removed
        // `/tracks` variant took a `tracks` array; the `/items` endpoint takes `items`.
        for (const chunk of lib.chunk(items, lib.MAX_ITEMS_PER_REQUEST)) {
            const data = { items: chunk.map((uri) => ({ uri })) };
            if (snapshotId) {
                // Every chunk targets the version the user named: Spotify resolves the
                // items against that snapshot even after the previous chunk changed it.
                data.snapshot_id = snapshotId;
            }

            const response = await lib.apiRequest(context, {
                method: 'DELETE',
                path: `/playlists/${id}/items`,
                data
            });

            currentSnapshot = (response.data || {}).snapshot_id || currentSnapshot;
        }

        return context.sendJson({ snapshotId: currentSnapshot, removed: items.length }, 'out');
    }
};
