'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { absencePeriodId } = context.messages.in.content;
        if (lib.isEmpty(absencePeriodId)) {
            throw new context.CancelError('Absence Period ID is required!');
        }
        const id = lib.requireId(context, absencePeriodId, 'Absence Period ID');

        await lib.request(context, { method: 'DELETE', path: '/v2/absence-periods/' + id });
        return context.sendJson({}, 'out');
    }
};
