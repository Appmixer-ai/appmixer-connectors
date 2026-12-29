'use strict';

const lib = require('../lib');

// Private dynamic source for the Team inputs. One request: GET /me/joinedTeams is not paged.
module.exports = {

    async receive(context) {

        try {
            const items = context.properties.isSource
                ? await lib.callCached(context, { path: '/me/joinedTeams' }, () => lib.getPage(context, '/me/joinedTeams'))
                : await lib.getPage(context, '/me/joinedTeams');
            return context.sendJson({ items }, 'out');
        } catch (error) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw error;
        }
    },

    toSelectArray(message) {

        return lib.toSelectArray(message, team => team.displayName);
    },

    // The 1.x name of the transform, kept for flows saved with it.
    teamsToSelectArray(message) {

        return lib.toSelectArray(message, team => team.displayName);
    }
};
