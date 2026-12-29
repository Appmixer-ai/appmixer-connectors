'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        // ── the plugin reporting back ──────────────────────────────────
        if (context.messages.webhook) {
            return lib.handleCallback(context);
        }

        // ── the call ───────────────────────────────────────────────────
        const {
            agent, message, sessionKey, model, timeoutSeconds, correlationId, idempotencyKey
        } = context.messages.in.content;

        if (!agent || !String(agent).trim()) {
            throw new context.CancelError('Agent is required!');
        }
        if (!message || !String(message).trim()) {
            throw new context.CancelError('Message is required!');
        }

        const request = { agent: String(agent).trim(), message: String(message) };
        if (sessionKey && String(sessionKey).trim()) request.sessionKey = String(sessionKey).trim();
        if (model && String(model).trim()) request.model = String(model).trim();
        const seconds = lib.seconds(context, timeoutSeconds, 'Timeout (seconds)');
        if (seconds) request.timeoutSeconds = seconds;
        if (idempotencyKey) request.idempotencyKey = String(idempotencyKey);

        return lib.startJob(context, request, {
            agent: request.agent,
            correlationId: correlationId ? String(correlationId) : ''
        });
    }
};
