'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = lib.SITE_SCHEMA;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { siteUrlContains, permissionLevel, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Sites',
                value: 'result'
            });
        }

        const needle = siteUrlContains ? String(siteUrlContains).toLowerCase() : '';
        const sites = (await lib.listSites(context))
            .filter(site => !needle || (site.siteUrl || '').toLowerCase().includes(needle))
            .filter(site => !permissionLevel || site.permissionLevel === permissionLevel);

        if (sites.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: sites });
    }
};
