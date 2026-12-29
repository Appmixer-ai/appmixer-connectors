'use strict';

const lib = require('../../lib');

// POST /v3/{domain_name}/messages with a stored template: `template`, `t:version`, `t:text` and
// `t:variables` (a JSON dictionary). From and Subject may come from the template's own headers.
module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        const { domain, to, template, templateVersion, templateVariables, generateText } = input;

        if (lib.isEmpty(domain)) {
            throw new context.CancelError('Domain is required!');
        }
        if (lib.isEmpty(to)) {
            throw new context.CancelError('To is required!');
        }
        if (lib.isEmpty(template)) {
            throw new context.CancelError('Template is required!');
        }

        const variables = lib.parseJsonObject(context, templateVariables, 'Template Variables');
        const fields = {
            ...lib.messageFields(context, input),
            template,
            't:version': templateVersion,
            't:variables': variables ? JSON.stringify(variables) : undefined
        };
        if (generateText === true || generateText === 'true') {
            fields['t:text'] = 'yes';
        }
        const result = await lib.sendMessage(context, domain, fields);
        return context.sendJson(result, 'out');
    }
};
