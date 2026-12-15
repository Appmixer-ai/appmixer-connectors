'use strict';

const lib = require('../../lib');

// Creates the variable when the team (or the site) does not have it yet, otherwise sets its value
// for the chosen deploy context (PATCH keeps the values of the other contexts).
module.exports = {

    async receive(context) {

        const { accountId, siteId, key, value, deployContext = 'all', isSecret } = context.messages.in.content;

        if (!accountId) {
            throw new context.CancelError('Team is required!');
        }
        if (!key) {
            throw new context.CancelError('Key is required!');
        }
        if (value === undefined || value === null) {
            throw new context.CancelError('Value is required!');
        }

        const basePath = '/accounts/' + lib.encodeId(accountId) + '/env';
        const params = siteId ? { site_id: String(siteId).trim() } : {};
        const keyPath = basePath + '/' + lib.encodeId(key);

        let exists = true;
        try {
            await lib.request(context, { path: keyPath, params });
        } catch (err) {
            if (err.status !== 404) {
                throw err;
            }
            exists = false;
        }

        let envVar;
        if (exists) {
            await lib.request(context, {
                method: 'PATCH',
                path: keyPath,
                params,
                data: { context: deployContext, value: String(value) }
            });
            envVar = await lib.request(context, { path: keyPath, params });
        } else {
            const created = await lib.request(context, {
                method: 'POST',
                path: basePath,
                params,
                data: [{
                    key,
                    values: [{ context: deployContext, value: String(value) }],
                    is_secret: lib.toBoolean(isSecret)
                }]
            });
            envVar = Array.isArray(created) ? created[0] : created;
        }

        return context.sendJson(envVar, 'out');
    }
};
