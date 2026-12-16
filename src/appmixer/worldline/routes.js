'use strict';

// PSPIDs are short alphanumeric merchant identifiers; anything else is not a Worldline merchant.
const MERCHANT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/**
 * Worldline Direct cannot register webhooks through the API: the merchant pastes
 * <API_BASE>/plugins/appmixer/worldline/webhooks/<PSPID> into Merchant Portal > Developer > Webhooks.
 *
 * The webhook secret belongs to the merchant's account (auth), not to the plugin, so the route
 * cannot verify the signature itself. It forwards the raw body and the signature headers only to
 * the listeners of that PSPID (event name `worldline:<PSPID>`, the same name the triggers register
 * from their account's PSPID); every trigger verifies X-GCS-Signature with its account's secret
 * before it emits anything. The route answers 200 at once: Worldline retries any other answer.
 */
module.exports = async context => {

    context.http.router.register({
        method: 'POST',
        path: '/webhooks/{merchantId}',
        options: {
            auth: false,
            payload: {
                parse: false,
                output: 'data'
            },
            handler: async (req, h) => module.exports.webhookHandler(context, req, h)
        }
    });
};

/**
 * All values of a header, from the raw headers so a repeated header is not merged into one.
 * @param {object} req hapi request
 * @param {string} name lower-case header name
 * @returns {string[]}
 */
module.exports.headerValues = (req, name) => {

    const rawHeaders = req.raw?.req?.rawHeaders;
    if (Array.isArray(rawHeaders)) {
        const values = [];
        for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
            if (String(rawHeaders[i]).toLowerCase() === name) {
                values.push(String(rawHeaders[i + 1]));
            }
        }
        return values;
    }
    const value = req.headers?.[name];
    if (value === undefined) {
        return [];
    }
    return Array.isArray(value) ? value.map(String) : [String(value)];
};

module.exports.webhookHandler = async (context, req, h) => {

    const merchantId = req.params?.merchantId;
    if (typeof merchantId !== 'string' || !MERCHANT_ID_PATTERN.test(merchantId)) {
        context.log('error', 'worldline-plugin-webhook-invalid-merchant');
        return h.response(undefined).code(404);
    }

    const payload = req.payload;
    const rawBody = Buffer.isBuffer(payload) ? payload.toString('utf8') : (typeof payload === 'string' ? payload : null);
    if (!rawBody) {
        context.log('error', 'worldline-plugin-webhook-empty-body', { merchantId });
        return h.response(undefined).code(200);
    }

    const signatures = module.exports.headerValues(req, 'x-gcs-signature');
    const keyIds = module.exports.headerValues(req, 'x-gcs-keyid');
    if (!signatures.length || !keyIds.length) {
        // Not signed: not from Worldline. Deliver nothing.
        context.log('error', 'worldline-plugin-webhook-unsigned', { merchantId });
        return h.response(undefined).code(401);
    }

    // The body is never logged: payment events carry (masked) card and customer data.
    context.log('info', 'worldline-plugin-webhook-received', {
        merchantId,
        retryCount: module.exports.headerValues(req, 'retry-count')[0]
    });

    await context.triggerListeners({
        eventName: `worldline:${merchantId}`,
        payload: { rawBody, signatures, keyIds }
    });

    return h.response(undefined).code(200);
};
