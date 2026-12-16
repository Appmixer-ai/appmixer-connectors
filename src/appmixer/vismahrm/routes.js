'use strict';

const lib = require('./lib');

// Payroll Webhooks, event EMPLOYEE_CHANGED (https://github.com/payroll-no/employee-public-api-docs#webhooks).
// The administrator subscribes the app on the Visma Developer Portal (Webhooks > My subscriptions >
// Payroll Webhooks > EMPLOYEE_CHANGED) with the callback URL
//   <Appmixer API URL>/plugins/appmixer/vismahrm/webhooks
// and puts the signature key the portal shows into the service configuration of appmixer:vismahrm
// (webhookSecret). Visma sends every authorised tenant's events to that one URL; each call carries an
// HMAC SHA-256 signature of the raw body (X-VWD-Signature-V1). A call without a valid signature is
// refused before its payload is read, and an event reaches only the listeners of its own tenant
// (lib.employeeChangedEvent), so the Employee Changed triggers of one tenant never see another's.
module.exports = context => {

    context.http.router.register({
        method: 'POST',
        path: '/webhooks',
        options: {
            auth: false,
            // The raw body: the signature is computed over the bytes Visma sent.
            payload: { parse: false },
            handler: async (req, h) => module.exports.webhookHandler(context, req, h)
        }
    });
};

const rawBody = (payload) => {

    if (Buffer.isBuffer(payload)) {
        return payload;
    }
    return Buffer.from(typeof payload === 'string' ? payload : '', 'utf8');
};

module.exports.webhookHandler = async (context, req, h) => {

    const secret = context.config && context.config.webhookSecret;
    if (lib.isEmpty(secret)) {
        context.log('error', 'vismahrm-webhook-not-configured');
        return h.response(undefined).code(401);
    }
    const body = rawBody(req.payload);
    const signature = lib.headerValue(req.headers, lib.WEBHOOK_SIGNATURE_HEADER);
    if (!lib.isValidWebhookSignature(secret, body, signature)) {
        context.log('error', 'vismahrm-webhook-invalid-signature');
        return h.response(undefined).code(401);
    }

    let payload;
    try {
        payload = JSON.parse(body.toString('utf8'));
    } catch (e) {
        context.log('error', 'vismahrm-webhook-invalid-payload');
        return h.response(undefined).code(400);
    }

    const tenantId = payload && payload.tenantId;
    if (lib.isEmpty(tenantId)) {
        // No tenant: deliver to nobody, never to everyone.
        context.log('error', 'vismahrm-webhook-without-tenant');
        return h.response(undefined).code(200);
    }
    const employees = (Array.isArray(payload.employees) ? payload.employees : [])
        .filter(item => item && !lib.isEmpty(item.id))
        .map(item => ({ id: String(item.id), isDeleted: item.isDeleted === true, actionDate: item.actionDate }));
    if (employees.length) {
        await context.triggerListeners({
            eventName: lib.employeeChangedEvent(tenantId),
            payload: { tenantId: String(tenantId), employees }
        });
    }
    context.log('info', 'vismahrm-webhook-delivered', { employees: employees.length });
    return h.response(undefined).code(200);
};
