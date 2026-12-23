'use strict';

const lib = require('../../lib');

/**
 * The select inputs carry booleans, but a mapped variable may arrive as "true"/"false".
 * An empty value means "leave as it is".
 * @param {*} value
 * @returns {boolean|undefined}
 */
const toFlag = (value) => {

    if (value === true || value === 'true') {
        return true;
    }
    if (value === false || value === 'false') {
        return false;
    }
    return undefined;
};

module.exports = {

    async receive(context) {

        const { playlistId, name, description } = context.messages.in.content || {};
        const isPublic = toFlag((context.messages.in.content || {}).public);
        const collaborative = toFlag((context.messages.in.content || {}).collaborative);

        if (!playlistId) {
            throw new context.CancelError('Playlist ID is required!');
        }

        const id = lib.extractPlaylistId(context, playlistId);
        const data = {};

        if (name) {
            data.name = name;
        }
        if (description) {
            data.description = description;
        }
        if (isPublic !== undefined) {
            data.public = isPublic;
        }
        if (collaborative !== undefined) {
            data.collaborative = collaborative;
        }

        if (collaborative === true) {
            // Spotify only allows a collaborative playlist that is private.
            if (isPublic === true) {
                throw new context.CancelError('A collaborative playlist cannot be public. Set Public to Private or leave it empty.');
            }
            data.public = false;
        }

        if (!Object.keys(data).length) {
            throw new context.CancelError('Nothing to update: set at least one of Playlist Name, Description, Public or Collaborative.');
        }

        // `PUT /v1/playlists/{id}` answers 200 with an empty body.
        await lib.apiRequest(context, {
            method: 'PUT',
            path: `/playlists/${id}`,
            data
        });

        return context.sendJson({}, 'out');
    }
};
