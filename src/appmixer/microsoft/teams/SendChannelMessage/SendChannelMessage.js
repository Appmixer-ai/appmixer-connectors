'use strict';

const lib = require('../lib');
const { makeRequest } = require('../commons');

module.exports = {

    async receive(context) {

        const {
            teamId,
            channelId,
            content,
            contentType = 'text',
            replyToMessageId,
            subject,
            importance
        } = context.messages.in.content;

        if (!teamId) {
            throw new context.CancelError('Team is required!');
        }
        if (!channelId) {
            throw new context.CancelError('Channel is required!');
        }
        if (!content) {
            throw new context.CancelError('Content is required!');
        }

        const messages = `/teams/${lib.segment(teamId)}/channels/${lib.segment(channelId)}/messages`;
        const body = { body: { contentType, content } };
        if (importance) {
            body.importance = importance;
        }
        // A reply has no subject of its own: Teams shows the subject of the root message.
        if (subject && !replyToMessageId) {
            body.subject = subject;
        }

        const { data } = await makeRequest(context, {
            method: 'POST',
            path: replyToMessageId ? `${messages}/${lib.segment(replyToMessageId)}/replies` : messages,
            data: body
        });

        return context.sendJson(data, 'out');
    }
};
