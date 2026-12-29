'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { pageId } = context.messages.in.content;

        if (!pageId) {
            throw new context.CancelError('Page ID is required!');
        }

        // Moves the page to the trash.
        // https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-id-delete
        await lib.request(context, {
            method: 'DELETE',
            url: lib.v2Url(context, `/pages/${encodeURIComponent(pageId)}`)
        });

        return context.sendJson({}, 'out');
    }
};
