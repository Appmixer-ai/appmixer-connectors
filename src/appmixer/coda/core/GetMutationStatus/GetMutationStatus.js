'use strict';

const lib = require('../../lib');

// GET /mutationStatus/{requestId} - https://coda.io/developers/apis/v1#operation/getMutationStatus
module.exports = {

    async receive(context) {

        const { requestId } = context.messages.in.content;

        if (!requestId) {
            throw new context.CancelError('Request ID is required!');
        }

        const { data } = await lib.request(context, {
            method: 'GET',
            path: '/mutationStatus/' + lib.segment(context, requestId, 'Request ID')
        });

        const output = { requestId: String(requestId).trim(), completed: !!data.completed };
        if (data.warning) {
            output.warning = data.warning;
        }
        return context.sendJson(output, 'out');
    }
};
