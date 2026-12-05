'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const content = context.messages.in.content;
        const { template, templateModel, from, to, inlineCss } = content;

        if (!template) {
            throw new context.CancelError('Template is required!');
        }
        if (templateModel === undefined || templateModel === null || templateModel === '') {
            throw new context.CancelError('Template Model is required!');
        }
        if (!from) {
            throw new context.CancelError('From is required!');
        }
        if (!to) {
            throw new context.CancelError('To is required!');
        }

        const model = lib.parseJsonInput(context, templateModel, 'Template Model');
        if (!model || typeof model !== 'object' || Array.isArray(model)) {
            throw new context.CancelError('Template Model must be a JSON object.');
        }

        const data = await lib.request(context, {
            method: 'POST',
            path: '/email/withTemplate',
            data: {
                ...lib.templateReference(template),
                TemplateModel: model,
                InlineCss: inlineCss !== false && inlineCss !== 'false',
                ...lib.emailFields(content)
            }
        });

        return context.sendJson(data, 'out');
    }
};
