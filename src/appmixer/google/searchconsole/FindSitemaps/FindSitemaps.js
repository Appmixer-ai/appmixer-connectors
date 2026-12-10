'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = lib.SITEMAP_SCHEMA;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { siteUrl, sitemapIndex, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Sitemaps',
                value: 'result'
            });
        }

        if (!siteUrl) {
            throw new context.CancelError('Site URL is required!');
        }

        const sitemaps = await lib.listSitemaps(context, siteUrl, sitemapIndex);

        if (sitemaps.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: sitemaps });
    }
};
