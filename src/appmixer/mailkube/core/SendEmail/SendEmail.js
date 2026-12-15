'use strict';

const lib = require('../../lib');

// Template variables and header values are strings in the API.
const stringValues = obj => Object.fromEntries(Object.entries(obj)
    .map(([key, value]) => [key, typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)]));

module.exports = {

    async receive(context) {

        const {
            from, to, subject, html, text, templateId, templateVersion, variables,
            cc, bcc, replyTo, headers, tags, topic, attachments, scheduledAt, batchId, idempotencyKey
        } = context.messages.in.content;

        if (!from) {
            throw new context.CancelError('From is required!');
        }
        const recipients = lib.addressList(to);
        if (!recipients.length) {
            throw new context.CancelError('To is required!');
        }
        if (!subject) {
            throw new context.CancelError('Subject is required!');
        }
        // The API checks the rest: a template excludes html and text, a batch needs a schedule.
        if (!html && !text && !templateId) {
            throw new context.CancelError('HTML Body, Text Body or Template ID is required!');
        }

        const data = lib.compact({
            from,
            to: recipients,
            subject,
            html,
            text,
            cc: lib.addressList(cc),
            bcc: lib.addressList(bcc),
            reply_to: lib.addressList(replyTo),
            headers: stringValues(lib.kvToObject(context, headers, 'Custom Headers')),
            tags: Object.entries(lib.kvToObject(context, tags, 'Tags'))
                .map(([name, value]) => ({ name, value: String(value) })),
            template_id: templateId,
            template_version: [undefined, null].includes(templateVersion) ? undefined : String(templateVersion),
            variables: stringValues(lib.kvToObject(context, variables, 'Template Variables')),
            topic,
            scheduled_at: scheduledAt ? lib.isoInstant(context, scheduledAt, 'Schedule At') : undefined,
            batch_id: batchId,
            attachments: await lib.attachmentList(context, attachments)
        });

        const { data: sent } = await lib.request(context, {
            method: 'POST',
            path: '/emails',
            data,
            headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
        });

        return context.sendJson(sent, 'out');
    }
};
