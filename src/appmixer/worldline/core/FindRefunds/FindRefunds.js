'use strict';

const lib = require('../../lib');

// The output contract of ONE item (dynamic output port).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'status'],
    properties: {
        id: { type: 'string', title: 'ID', example: '3254564310_1' },
        status: { type: 'string', title: 'Status', example: 'REFUND_REQUESTED' },
        statusCategory: { type: 'string', title: 'Status Category', example: 'PENDING_CONNECT_OR_3RD_PARTY' },
        statusCode: { type: 'integer', title: 'Status Code', example: 81 },
        amount: { type: 'integer', title: 'Amount', example: 5000 },
        currencyCode: { type: 'string', title: 'Currency', example: 'EUR' },
        merchantReference: { type: 'string', title: 'Merchant Reference', example: 'RES-2026-000123-R1' },
        paymentMethod: { type: 'string', title: 'Payment Method', example: 'card' },
        transactionDate: { type: 'string', format: 'date-time', title: 'Transaction Date', example: '2026-11-30T10:15:00Z' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { paymentId, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Refunds', value: 'result' });
        }

        if (!paymentId) {
            throw new context.CancelError('Payment ID is required!');
        }

        const { data } = await lib.apiRequest(context, {
            method: 'GET',
            path: `/payments/${encodeURIComponent(paymentId)}/refunds`
        });

        const records = (data.refunds || []).map(item => lib.mapOperation(item, item.refundOutput));

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
