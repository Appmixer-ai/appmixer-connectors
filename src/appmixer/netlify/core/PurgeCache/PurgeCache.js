'use strict';

const lib = require('../../lib');

// Netlify queues the purge (202, no body) and offers no status to poll: the component reports
// what was requested.
module.exports = {

    async receive(context) {

        const { siteId, cacheTags } = context.messages.in.content;

        if (!siteId) {
            throw new context.CancelError('Site is required!');
        }

        const tags = lib.parseList(cacheTags);
        const data = { site_id: String(siteId).trim() };
        if (tags.length) {
            data.cache_tags = tags;
        }

        await lib.request(context, { method: 'POST', path: '/purge', data });
        return context.sendJson({ siteId: data.site_id, cacheTags: tags, queued: true }, 'out');
    }
};
