'use strict';

const lib = require('../../lib');

// POST /v3/{domain_name}/messages: Mailgun builds the MIME message from the parts.
module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        const { domain, from, to, subject, text, html } = input;

        if (lib.isEmpty(domain)) {
            throw new context.CancelError('Domain is required!');
        }
        if (lib.isEmpty(from)) {
            throw new context.CancelError('From is required!');
        }
        if (lib.isEmpty(to)) {
            throw new context.CancelError('To is required!');
        }
        if (lib.isEmpty(subject)) {
            throw new context.CancelError('Subject is required!');
        }
        if (lib.isEmpty(text) && lib.isEmpty(html)) {
            throw new context.CancelError('Text or HTML is required!');
        }

        const fields = { ...lib.messageFields(context, input), text, html };
        const result = await lib.sendMessage(context, domain, fields);
        return context.sendJson(result, 'out');
    }
};
