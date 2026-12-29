'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { personId } = context.messages.in.content;
        if (lib.isEmpty(personId)) {
            throw new context.CancelError('Person ID is required!');
        }
        const id = lib.requireId(context, personId, 'Person ID');

        const { data } = await lib.request(context, { path: '/v2/persons/' + id });
        return context.sendJson(lib.withoutMeta(data), 'out');
    }
};
