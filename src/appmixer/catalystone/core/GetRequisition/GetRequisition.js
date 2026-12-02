'use strict';

const lib = require('../../lib');

// GET /job-requisition/requisitions/{requisition-id}
module.exports = {

    async receive(context) {

        const { requisitionId } = context.messages.in.content;

        if (!requisitionId) {
            throw new context.CancelError('Requisition ID is required!');
        }

        const id = lib.requireId(context, requisitionId, 'Requisition ID');
        const { data } = await lib.request(context, { path: `/job-requisition/requisitions/${id}` });

        return context.sendJson(data, 'out');
    }
};
