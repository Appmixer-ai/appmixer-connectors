'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { absencePeriodId } = context.messages.in.content;
        if (lib.isEmpty(absencePeriodId)) {
            throw new context.CancelError('Absence Period ID is required!');
        }
        const id = lib.requireId(context, absencePeriodId, 'Absence Period ID');

        // DELETE /v2/absence-periods/{id} answers 204 or an application/problem+json error and
        // rejects a request that accepts application/json only (400 validation.request.accept.notAllowed).
        await lib.request(context, {
            method: 'DELETE',
            path: '/v2/absence-periods/' + id,
            headers: { 'Accept': 'application/json, application/problem+json' }
        });
        return context.sendJson({}, 'out');
    }
};
