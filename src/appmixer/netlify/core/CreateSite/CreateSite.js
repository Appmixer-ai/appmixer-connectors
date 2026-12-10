'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { name, accountSlug, customDomain, forceSsl } = context.messages.in.content;

        const data = {};
        if (name) {
            data.name = name;
        }
        if (customDomain) {
            data.custom_domain = customDomain;
        }
        if (lib.toBoolean(forceSsl)) {
            data.force_ssl = true;
        }

        // POST /sites creates the site in the personal team, POST /{account_slug}/sites in a given team.
        const path = accountSlug ? '/' + lib.encodeId(accountSlug) + '/sites' : '/sites';
        const site = await lib.request(context, { method: 'POST', path, data });
        return context.sendJson(site, 'out');
    }
};
