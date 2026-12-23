'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        // ── the plugin reporting back ──────────────────────────────────
        if (context.messages.webhook) {
            return lib.handleCallback(context);
        }

        // ── the call ───────────────────────────────────────────────────
        const { task, parameters, correlationId, idempotencyKey } = context.messages.in.content;

        if (!task || !String(task).trim()) {
            throw new context.CancelError('Task is required!');
        }

        let params;
        try {
            params = lib.kvToObject(parameters, 'Parameters');
        } catch (error) {
            throw new context.CancelError(error.message);
        }
        // The plugin checks every value against the task's pattern as text
        const values = {};
        for (const [name, value] of Object.entries(params)) {
            values[name] = value === null || value === undefined ? '' : (typeof value === 'object' ? JSON.stringify(value) : String(value));
        }

        const request = { task: String(task).trim(), params: values };
        if (idempotencyKey) request.idempotencyKey = String(idempotencyKey);

        return lib.startJob(context, request, {
            task: request.task,
            correlationId: correlationId ? String(correlationId) : ''
        });
    }
};
