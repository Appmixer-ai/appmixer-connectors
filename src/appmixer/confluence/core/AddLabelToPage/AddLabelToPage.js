'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { pageId, label } = context.messages.in.content;

        if (!pageId) {
            throw new context.CancelError('Page ID is required!');
        }
        if (!label || !String(label).trim()) {
            throw new context.CancelError('Label is required!');
        }

        const name = String(label).trim();

        // Labels are only writable through the v1 API.
        // https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-content-labels/#api-wiki-rest-api-content-id-label-post
        const { data } = await lib.request(context, {
            method: 'POST',
            url: lib.v1Url(context, `/content/${encodeURIComponent(pageId)}/label`),
            data: [{ prefix: 'global', name }]
        });

        // The response lists every label of the content; return the one just added.
        const labels = (data && data.results) || [];
        const added = labels.find(item => String(item.name).toLowerCase() === name.toLowerCase())
            || labels[labels.length - 1]
            || {};

        return context.sendJson({
            pageId: String(pageId),
            id: added.id,
            name: added.name,
            prefix: added.prefix,
            label: added.label
        }, 'out');
    }
};
