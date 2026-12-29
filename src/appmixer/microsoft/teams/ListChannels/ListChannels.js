'use strict';

const lib = require('../lib');

// Private dynamic source for the Channel inputs. One page; `email` is left out on purpose:
// Graph documents populating it as slow.
const SELECT = 'id,displayName,membershipType';

module.exports = {

    async receive(context) {

        const { teamId } = context.messages.in.content;

        try {
            // The Team input the dropdown depends on may still be empty.
            if (!teamId) {
                return context.sendJson({ items: [] }, 'out');
            }
            const path = `/teams/${lib.segment(teamId)}/channels`;
            const params = { $select: SELECT };
            const items = context.properties.isSource
                ? await lib.callCached(context, { path, params }, () => lib.getPage(context, path, params))
                : await lib.getPage(context, path, params);
            return context.sendJson({ items }, 'out');
        } catch (error) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw error;
        }
    },

    toSelectArray(message) {

        return lib.toSelectArray(message, channel => channel.displayName);
    },

    // The 1.x name of the transform, kept for flows saved with it.
    channelsToSelectArray(message) {

        return lib.toSelectArray(message, channel => channel.displayName);
    }
};
