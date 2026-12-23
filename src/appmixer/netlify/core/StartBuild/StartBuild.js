'use strict';

const lib = require('../../lib');

// Starts a build of a site linked to a Git repository. Netlify answers as soon as the build is
// queued; the deploy it produces is reported by the New Deploy and Deploy Failed triggers, or
// read with Get Deploy using the returned Deploy ID.
module.exports = {

    async receive(context) {

        const { siteId, branch, clearCache, title } = context.messages.in.content;

        if (!siteId) {
            throw new context.CancelError('Site is required!');
        }

        const params = {};
        if (branch) {
            params.branch = branch;
        }
        if (lib.toBoolean(clearCache)) {
            params.clear_cache = true;
        }
        if (title) {
            params.title = title;
        }

        const build = await lib.request(context, {
            method: 'POST',
            path: '/sites/' + lib.encodeId(siteId) + '/builds',
            params
        });
        return context.sendJson(build, 'out');
    }
};
