'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { messageStream, emailAddress } = context.messages.in.content;

        if (!messageStream) {
            throw new context.CancelError('Message Stream is required!');
        }
        if (!emailAddress) {
            throw new context.CancelError('Email Address is required!');
        }

        const data = await lib.request(context, {
            method: 'POST',
            path: `/message-streams/${encodeURIComponent(String(messageStream).trim())}/suppressions`,
            data: { Suppressions: [{ EmailAddress: emailAddress }] }
        });
        const result = (data.Suppressions || [])[0] || {};

        // 200 with Status "Failed" when Postmark refuses the address (e.g. an invalid one).
        if (result.Status === 'Failed') {
            throw new context.CancelError(`Postmark could not suppress ${emailAddress}: ${result.Message || 'no reason given'}`);
        }

        return context.sendJson(result, 'out');
    }
};
