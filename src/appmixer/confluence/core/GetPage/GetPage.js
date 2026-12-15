'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { pageId, bodyFormat = 'storage' } = context.messages.in.content;

        if (!pageId) {
            throw new context.CancelError('Page ID is required!');
        }

        // https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-id-get
        const { data } = await lib.request(context, {
            method: 'GET',
            url: lib.v2Url(context, `/pages/${encodeURIComponent(pageId)}`),
            params: { 'body-format': bodyFormat }
        });

        return context.sendJson(lib.mapPage(data, lib.links(data).base), 'out');
    }
};
