'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { personId } = context.messages.in.content;
        if (lib.isEmpty(personId)) {
            throw new context.CancelError('Person ID is required!');
        }
        const id = lib.requireId(context, personId, 'Person ID');

        await lib.request(context, { method: 'DELETE', path: '/v2/persons/' + id });
        return context.sendJson({}, 'out');
    }
};
