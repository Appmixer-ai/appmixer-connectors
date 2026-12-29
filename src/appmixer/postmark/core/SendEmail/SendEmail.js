'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const content = context.messages.in.content;
        const { from, to, subject, htmlBody, textBody } = content;

        if (!from) {
            throw new context.CancelError('From is required!');
        }
        if (!to) {
            throw new context.CancelError('To is required!');
        }
        if (!htmlBody && !textBody) {
            throw new context.CancelError('Set HTML Body, Text Body or both.');
        }

        const data = await lib.request(context, {
            method: 'POST',
            path: '/email',
            data: {
                ...lib.emailFields(content),
                ...lib.compact({ Subject: subject, HtmlBody: htmlBody, TextBody: textBody })
            }
        });

        return context.sendJson(data, 'out');
    }
};
