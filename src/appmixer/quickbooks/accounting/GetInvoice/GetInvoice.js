'use strict';

const { makeRequest } = require('../../commons');
const { MINOR_VERSION } = require('../../lib');

module.exports = {

    async receive(context) {

        const { invoiceId } = context.messages.in.content;

        if (!invoiceId) {
            throw new context.CancelError('Invoice ID is required!');
        }

        const { data } = await makeRequest({
            context,
            options: {
                path: `v3/company/${context.profileInfo.companyId}/invoice/${encodeURIComponent(invoiceId)}?minorversion=${MINOR_VERSION}`,
                method: 'GET'
            }
        });

        if (!data?.Invoice) {
            throw new context.CancelError(`Invoice ${invoiceId} not found.`);
        }

        return context.sendJson(data.Invoice, 'out');
    }
};
