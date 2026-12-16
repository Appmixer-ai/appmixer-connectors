'use strict';

const lib = require('../../lib');

// POST /api/v1/time-off/requests/{id}/approvals - a request in another state answers 409.
module.exports = {

    async receive(context) {

        const { requestId, managerNote, bypass } = context.messages.in.content;
        if (requestId === undefined || requestId === null || requestId === '') {
            throw new context.CancelError('Time Off Request ID is required!');
        }
        const id = lib.requireId(context, requestId, 'Time Off Request ID');

        const { data } = await lib.request(context, {
            method: 'POST',
            path: `/api/v1/time-off/requests/${id}/approvals`,
            data: lib.compact({ managerNote, bypass: bypass === true || bypass === 'true' ? true : undefined })
        });
        return context.sendJson(lib.withoutNulls(data), 'out');
    }
};
