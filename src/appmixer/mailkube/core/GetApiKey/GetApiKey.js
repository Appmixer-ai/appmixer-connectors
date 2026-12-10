'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { data } = await lib.request(context, { path: '/api-keys/me' });

        return context.sendJson(data, 'out');
    }
};
