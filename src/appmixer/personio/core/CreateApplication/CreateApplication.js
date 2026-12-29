'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        lib.requireId(context, input.jobId, 'Job');
        for (const [key, label] of [['firstName', 'First Name'], ['lastName', 'Last Name'], ['email', 'Email']]) {
            if (lib.isEmpty(input[key])) {
                throw new context.CancelError(label + ' is required!');
            }
        }
        const jobPositionId = Number(String(input.jobId).trim());
        if (!Number.isInteger(jobPositionId)) {
            throw new context.CancelError('Job must be a numeric job ID, got: ' + input.jobId);
        }
        let recruitingChannelId;
        if (!lib.isEmpty(input.recruitingChannelId)) {
            recruitingChannelId = Number(String(input.recruitingChannelId).trim());
            if (!Number.isInteger(recruitingChannelId)) {
                throw new context.CancelError('Channel ID must be a number.');
            }
        }
        const attributes = lib.parseJsonInput(context, input.attributes, 'Attributes');
        if (attributes !== undefined && !Array.isArray(attributes)) {
            throw new context.CancelError('Attributes must be a JSON array of { "id", "value" }.');
        }
        const tags = lib.isEmpty(input.tags) ? [] : String(input.tags).split(',').map(tag => tag.trim()).filter(Boolean);

        const body = lib.compact({
            job_position_id: jobPositionId,
            first_name: String(input.firstName),
            last_name: String(input.lastName),
            email: String(input.email).trim(),
            message: input.message,
            tags: tags.length ? tags : undefined,
            application_date: lib.toDate(context, input.applicationDate, 'Application Date'),
            recruiting_channel_id: recruitingChannelId,
            external_posting_id: input.externalPostingId,
            attributes: attributes && attributes.length ? attributes : undefined
        });

        // 201 without a body: the output echoes what was submitted.
        await lib.request(context, {
            method: 'POST',
            path: '/v2/recruiting/applications',
            params: input.dryRun ? { dryRun: true } : undefined,
            data: body
        });
        return context.sendJson({
            jobId: String(jobPositionId),
            email: body.email,
            firstName: body.first_name,
            lastName: body.last_name,
            dryRun: !!input.dryRun
        }, 'out');
    }
};
