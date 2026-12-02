'use strict';

const { makeRequest } = require('../../commons');
const lib = require('../../lib');

/**
 * Create an estimate (quote).
 * @see https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/estimate
 */
module.exports = {

    async receive(context) {

        const {
            customerId,
            lineItems,
            lineItemsJSON,
            txnDate,
            expirationDate,
            txnStatus,
            docNumber,
            billEmail,
            currency,
            customerMemo,
            privateNote
        } = context.messages.in.content;

        if (!customerId) {
            throw new context.CancelError('Customer ID is required!');
        }

        const body = {
            Line: lib.buildSalesLines(context, lineItems, lineItemsJSON)
        };
        lib.setRef(body, 'CustomerRef', customerId);

        const date = lib.toQueryDate(context, txnDate, 'Estimate Date');
        if (date) body.TxnDate = date;
        const expiration = lib.toQueryDate(context, expirationDate, 'Expiration Date');
        if (expiration) body.ExpirationDate = expiration;
        if (lib.isSet(txnStatus)) body.TxnStatus = txnStatus;
        if (lib.isSet(docNumber)) body.DocNumber = String(docNumber);
        if (lib.isSet(billEmail)) body.BillEmail = { Address: billEmail };
        lib.setRef(body, 'CurrencyRef', currency);
        if (lib.isSet(customerMemo)) body.CustomerMemo = { value: customerMemo };
        if (lib.isSet(privateNote)) body.PrivateNote = privateNote;

        const { data } = await makeRequest({
            context,
            options: {
                path: `v3/company/${context.profileInfo.companyId}/estimate?minorversion=${lib.MINOR_VERSION}`,
                method: 'POST',
                data: body
            }
        });

        return context.sendJson(data?.Estimate, 'out');
    }
};
