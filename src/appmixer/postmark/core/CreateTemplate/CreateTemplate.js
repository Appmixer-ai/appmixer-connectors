'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { name, templateType, alias, subject, htmlBody, textBody, layoutTemplate } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Name is required!');
        }
        if (!htmlBody && !textBody) {
            throw new context.CancelError('Set HTML Body, Text Body or both.');
        }

        const data = await lib.request(context, {
            method: 'POST',
            path: '/templates',
            data: lib.compact({
                Name: name,
                TemplateType: templateType || 'Standard',
                Alias: alias,
                Subject: subject,
                HtmlBody: htmlBody,
                TextBody: textBody,
                LayoutTemplate: layoutTemplate
            })
        });

        return context.sendJson(data, 'out');
    }
};
