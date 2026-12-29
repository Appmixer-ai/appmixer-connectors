'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { siteUrl, inspectionUrl, languageCode } = context.messages.in.content;

        if (!siteUrl) {
            throw new context.CancelError('Site URL is required!');
        }
        if (!inspectionUrl) {
            throw new context.CancelError('Inspection URL is required!');
        }

        const data = { inspectionUrl, siteUrl };
        if (languageCode) {
            data.languageCode = languageCode;
        }

        const response = await lib.request(context, {
            method: 'POST',
            path: '/v1/urlInspection/index:inspect',
            data
        });
        return context.sendJson(response?.inspectionResult || {}, 'out');
    }
};
