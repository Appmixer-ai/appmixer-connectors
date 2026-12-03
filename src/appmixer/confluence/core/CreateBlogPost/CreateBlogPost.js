'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { spaceId, title, body, bodyFormat = 'storage', status = 'current' } = context.messages.in.content;

        if (!spaceId) {
            throw new context.CancelError('Space ID is required!');
        }
        if (!title) {
            throw new context.CancelError('Title is required!');
        }

        const payload = { spaceId: String(spaceId), status, title };
        if (body) {
            payload.body = lib.toBody(context, body, bodyFormat);
        }

        // https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-blog-post/#api-blogposts-post
        const { data } = await lib.request(context, {
            method: 'POST',
            url: lib.v2Url(context, '/blogposts'),
            data: payload
        });

        return context.sendJson(lib.mapBlogPost(data, lib.links(data).base), 'out');
    }
};
