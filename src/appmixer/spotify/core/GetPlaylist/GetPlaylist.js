'use strict';

const lib = require('../../lib');

// Only the fields `mapPlaylist` reads. Without the filter the response embeds the first
// page of the playlist's items, which is the bulk of the payload and is not output here.
const FIELDS = [
    'id', 'uri', 'name', 'description', 'public', 'collaborative', 'snapshot_id',
    'owner(id,display_name)', 'items(total)', 'external_urls', 'images'
].join(',');

module.exports = {

    async receive(context) {

        const { playlistId } = context.messages.in.content || {};

        if (!playlistId) {
            throw new context.CancelError('Playlist ID is required!');
        }

        const id = lib.extractPlaylistId(context, playlistId);

        const { data } = await lib.apiRequest(context, {
            method: 'GET',
            path: `/playlists/${id}`,
            params: { fields: FIELDS }
        });

        return context.sendJson(lib.mapPlaylist(data), 'out');
    }
};
