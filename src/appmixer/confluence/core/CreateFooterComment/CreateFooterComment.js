'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { pageId, blogPostId, body, bodyFormat = 'storage' } = context.messages.in.content;

        if (!body) {
            throw new context.CancelError('Comment is required!');
        }
        if (!pageId && !blogPostId) {
            throw new context.CancelError('Page ID or Blog Post ID is required!');
        }
        if (pageId && blogPostId) {
            throw new context.CancelError('Provide either a Page ID or a Blog Post ID, not both.');
        }

        const payload = { body: lib.toBody(context, body, bodyFormat) };
        if (pageId) {
            payload.pageId = String(pageId);
        } else {
            payload.blogPostId = String(blogPostId);
        }

        // https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-comment/#api-footer-comments-post
        const { data } = await lib.request(context, {
            method: 'POST',
            url: lib.v2Url(context, '/footer-comments'),
            data: payload
        });

        return context.sendJson(lib.mapComment(data, lib.links(data).base), 'out');
    }
};
