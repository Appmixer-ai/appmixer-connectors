'use strict';

const { makeRequest } = require('../../commons');
const lib = require('../../lib');

/**
 * Create a sales receipt.
 * @see https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/salesreceipt
 */
module.exports = {

    async receive(context) {

        const {
            customerId,
            lineItems,
            lineItemsJSON,
            txnDate,
            paymentMethodId,
            paymentRefNum,
            depositToAccountId,
            docNumber,
            billEmail,
            currency,
            customerMemo,
            privateNote
        } = context.messages.in.content;

        const body = {
            Line: lib.buildSalesLines(context, lineItems, lineItemsJSON)
        };
        lib.setRef(body, 'CustomerRef', customerId);

        const date = lib.toQueryDate(context, txnDate, 'Sale Date');
        if (date) body.TxnDate = date;
        lib.setRef(body, 'PaymentMethodRef', paymentMethodId);
        if (lib.isSet(paymentRefNum)) body.PaymentRefNum = String(paymentRefNum);
        lib.setRef(body, 'DepositToAccountRef', depositToAccountId);
        if (lib.isSet(docNumber)) body.DocNumber = String(docNumber);
        if (lib.isSet(billEmail)) body.BillEmail = { Address: billEmail };
        lib.setRef(body, 'CurrencyRef', currency);
        if (lib.isSet(customerMemo)) body.CustomerMemo = { value: customerMemo };
        if (lib.isSet(privateNote)) body.PrivateNote = privateNote;

        const { data } = await makeRequest({
            context,
            options: {
                path: `v3/company/${context.profileInfo.companyId}/salesreceipt?minorversion=${lib.MINOR_VERSION}`,
                method: 'POST',
                data: body
            }
        });

        return context.sendJson(data?.SalesReceipt, 'out');
    }
};
