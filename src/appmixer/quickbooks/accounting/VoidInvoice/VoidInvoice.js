'use strict';

const { makeRequest } = require('../../commons');
const { MINOR_VERSION } = require('../../lib');

/** QuickBooks error code for a write with an outdated SyncToken. */
const STALE_OBJECT_ERROR = '5010';

/**
 * Void an invoice: read its current SyncToken, then POST /invoice?operation=void with Id and
 * SyncToken. If the invoice changed between the read and the void (error 5010), read it again
 * and retry once.
 * @see https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/invoice#void-an-invoice
 */
module.exports = {

    async receive(context) {

        const { invoiceId } = context.messages.in.content;

        if (!invoiceId) {
            throw new context.CancelError('Invoice ID is required!');
        }

        const basePath = `v3/company/${context.profileInfo.companyId}/invoice`;

        const attempt = async () => {
            const { data: current } = await makeRequest({
                context,
                options: { path: `${basePath}/${encodeURIComponent(invoiceId)}?minorversion=${MINOR_VERSION}`, method: 'GET' }
            });
            if (!current?.Invoice) {
                throw new context.CancelError(`Invoice ${invoiceId} not found.`);
            }
            const { data } = await makeRequest({
                context,
                options: {
                    path: `${basePath}?operation=void&minorversion=${MINOR_VERSION}`,
                    method: 'POST',
                    data: { Id: current.Invoice.Id, SyncToken: current.Invoice.SyncToken }
                }
            });
            return data?.Invoice;
        };

        let invoice;
        try {
            invoice = await attempt();
        } catch (err) {
            if (err?.Fault?.Error?.[0]?.code !== STALE_OBJECT_ERROR) {
                throw err;
            }
            await context.log({ step: 'Stale SyncToken, retrying with a fresh one', invoiceId });
            invoice = await attempt();
        }

        return context.sendJson(invoice, 'out');
    }
};
