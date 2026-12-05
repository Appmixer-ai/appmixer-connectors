'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { template, name, alias, subject, htmlBody, textBody, layoutTemplate } = context.messages.in.content;

        if (!template) {
            throw new context.CancelError('Template is required!');
        }
        const changes = lib.compact({
            Name: name,
            Alias: alias,
            Subject: subject,
            HtmlBody: htmlBody,
            TextBody: textBody,
            LayoutTemplate: layoutTemplate
        });
        if (!Object.keys(changes).length) {
            throw new context.CancelError('Fill in at least one field to change.');
        }

        const path = `/templates/${encodeURIComponent(String(template).trim())}`;
        // Postmark's edit call lists Name, Subject and the bodies as required, so the current
        // values are read first and sent back with the changes on top.
        const current = await lib.request(context, { path });
        const isLayout = current.TemplateType === 'Layout';
        if (isLayout && (changes.Subject || changes.LayoutTemplate)) {
            throw new context.CancelError('A Layout template has no Subject and no Layout Template.');
        }

        await lib.request(context, {
            method: 'PUT',
            path,
            data: {
                ...lib.compact({
                    Name: current.Name,
                    Subject: isLayout ? undefined : current.Subject,
                    HtmlBody: current.HtmlBody,
                    TextBody: current.TextBody
                }),
                ...changes
            }
        });

        return context.sendJson({}, 'out');
    }
};
