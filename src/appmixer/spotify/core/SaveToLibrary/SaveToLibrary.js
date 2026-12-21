'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { uris } = context.messages.in.content || {};
        const items = [...new Set(lib.parseLibraryUris(context, uris))];

        if (!items.length) {
            throw new context.CancelError('Spotify URIs are required!');
        }

        // `PUT /v1/me/library` replaced `PUT /v1/me/tracks` (and the album, episode, show
        // and playlist-follow variants) in the February 2026 migration. It takes the URIs as
        // a comma-separated `uris` query parameter, at most 40 per call.
        for (const chunk of lib.chunk(items, lib.MAX_LIBRARY_URIS)) {
            await lib.apiRequest(context, {
                method: 'PUT',
                path: '/me/library',
                params: { uris: chunk.join(',') }
            });
        }

        return context.sendJson({ saved: items.length, uris: items }, 'out');
    }
};
