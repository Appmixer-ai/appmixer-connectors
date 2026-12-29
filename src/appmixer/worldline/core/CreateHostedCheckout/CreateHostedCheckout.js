'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            amount,
            currencyCode,
            merchantReference,
            returnUrl,
            locale,
            authorizationMode,
            sessionTimeout,
            allowedNumberOfPaymentAttempts,
            showResultPage
        } = context.messages.in.content;

        if (amount === undefined || amount === null || amount === '') {
            throw new context.CancelError('Amount is required!');
        }
        if (!currencyCode) {
            throw new context.CancelError('Currency is required!');
        }
        if (!returnUrl) {
            throw new context.CancelError('Return URL is required!');
        }
        let parsedReturnUrl;
        try {
            parsedReturnUrl = new URL(returnUrl);
        } catch (error) {
            throw new context.CancelError('Return URL must be a full URL with protocol, e.g. https://example.com/done.');
        }
        if (!['http:', 'https:'].includes(parsedReturnUrl.protocol)) {
            throw new context.CancelError('Return URL must start with http:// or https://.');
        }

        // No idempotence key: Worldline does not support it on this operation.
        const body = lib.compact({
            order: {
                amountOfMoney: lib.amountOfMoney(context, amount, currencyCode),
                references: { merchantReference }
            },
            hostedCheckoutSpecificInput: {
                returnUrl,
                locale,
                sessionTimeout: toInteger(context, sessionTimeout, 'Session Timeout', 1, 1440),
                allowedNumberOfPaymentAttempts: toInteger(
                    context, allowedNumberOfPaymentAttempts, 'Allowed Payment Attempts', 1, 10
                ),
                showResultPage: typeof showResultPage === 'boolean' ? showResultPage : undefined
            },
            cardPaymentMethodSpecificInput: { authorizationMode }
        });

        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/hostedcheckouts', data: body });

        // redirectUrl is used exactly as returned; it is never built from partialRedirectUrl.
        return context.sendJson({
            hostedCheckoutId: data.hostedCheckoutId,
            redirectUrl: data.redirectUrl,
            RETURNMAC: data.RETURNMAC,
            merchantReference: data.merchantReference
        }, 'out');
    }
};

function toInteger(context, value, label, min, max) {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) {
        throw new context.CancelError(`${label} must be a whole number from ${min} to ${max}.`);
    }
    return number;
}
