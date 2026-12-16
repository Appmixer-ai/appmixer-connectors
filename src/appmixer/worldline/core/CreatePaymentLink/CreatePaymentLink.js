'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            amount,
            currencyCode,
            merchantReference,
            description,
            recipientName,
            expirationDate,
            authorizationMode,
            isReusableLink,
            displayQRCode
        } = context.messages.in.content;

        if (amount === undefined || amount === null || amount === '') {
            throw new context.CancelError('Amount is required!');
        }
        if (!currencyCode) {
            throw new context.CancelError('Currency is required!');
        }

        let expiration;
        if (expirationDate) {
            const date = new Date(expirationDate);
            if (Number.isNaN(date.getTime())) {
                throw new context.CancelError('Expiration Date is not a valid date.');
            }
            // Worldline requires the UTC offset; an ISO string in UTC always carries it.
            expiration = date.toISOString();
        }

        // No idempotence key: Worldline does not support it on this operation.
        // feedbacks.webhooksUrls is not exposed: it would replace the PSPID's webhook endpoints.
        const body = lib.compact({
            order: {
                amountOfMoney: lib.amountOfMoney(context, amount, currencyCode),
                references: { merchantReference }
            },
            paymentLinkSpecificInput: {
                description,
                recipientName,
                expirationDate: expiration
            },
            cardPaymentMethodSpecificInput: { authorizationMode },
            isReusableLink: isReusableLink === true,
            displayQRCode: displayQRCode === true
        });

        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/paymentlinks', data: body });

        return context.sendJson(lib.mapPaymentLink(data), 'out');
    }
};
