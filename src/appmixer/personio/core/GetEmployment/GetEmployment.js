'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { personId, employmentId } = context.messages.in.content;
        if (lib.isEmpty(personId)) {
            throw new context.CancelError('Person ID is required!');
        }
        if (lib.isEmpty(employmentId)) {
            throw new context.CancelError('Employment ID is required!');
        }
        const person = lib.requireId(context, personId, 'Person ID');
        const employment = lib.requireId(context, employmentId, 'Employment ID');

        const { data } = await lib.request(context, { path: '/v2/persons/' + person + '/employments/' + employment });
        return context.sendJson(lib.withoutMeta(data), 'out');
    }
};
