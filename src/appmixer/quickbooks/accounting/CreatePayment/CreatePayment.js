'use strict';

const { makeRequest } = require('../../commons');
const lib = require('../../lib');

/**
 * Create a Payment, applied to invoices through Line[].LinkedTxn (TxnType Invoice).
 * @see https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
 */
module.exports = {

    async receive(context) {

        const {
            customerId,
            totalAmount,
            invoices,
            txnDate,
            paymentRefNum,
            paymentMethodId,
            depositToAccountId,
            currency,
            privateNote
        } = context.messages.in.content;

        if (!customerId) {
            throw new context.CancelError('Customer ID is required!');
        }
        if (!lib.isSet(totalAmount)) {
            throw new context.CancelError('Total Amount is required!');
        }

        const payment = {
            CustomerRef: { value: String(customerId) },
            TotalAmt: lib.toNumber(context, totalAmount, 'Total Amount')
        };

        const rows = (invoices?.AND || []).filter(row => row && (lib.isSet(row.invoiceId) || lib.isSet(row.amount)));
        if (rows.length) {
            payment.Line = rows.map((row, index) => {
                if (!lib.isSet(row.invoiceId)) {
                    throw new context.CancelError(`Apply To Invoices, row ${index + 1}: Invoice ID is required!`);
                }
                const amount = lib.toNumber(context, row.amount, `Apply To Invoices, row ${index + 1}: Amount`);
                if (amount === undefined) {
                    throw new context.CancelError(`Apply To Invoices, row ${index + 1}: Amount is required!`);
                }
                return {
                    Amount: amount,
                    LinkedTxn: [{ TxnId: String(row.invoiceId), TxnType: 'Invoice' }]
                };
            });
        }

        const date = lib.toQueryDate(context, txnDate, 'Payment Date');
        if (date) payment.TxnDate = date;
        if (lib.isSet(paymentRefNum)) payment.PaymentRefNum = String(paymentRefNum);
        lib.setRef(payment, 'PaymentMethodRef', paymentMethodId);
        lib.setRef(payment, 'DepositToAccountRef', depositToAccountId);
        lib.setRef(payment, 'CurrencyRef', currency);
        if (lib.isSet(privateNote)) payment.PrivateNote = privateNote;

        const { data } = await makeRequest({
            context,
            options: {
                path: `v3/company/${context.profileInfo.companyId}/payment?minorversion=${lib.MINOR_VERSION}`,
                method: 'POST',
                data: payment
            }
        });

        return context.sendJson(data?.Payment, 'out');
    }
};
