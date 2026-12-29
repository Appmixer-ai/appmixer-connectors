'use strict';

const lib = require('../../lib');

// Encoding answers with an action attempt. lib.runEncodeAction re-reads it for a few seconds and,
// while the card has not been encoded yet, checks again once a minute for up to 5 minutes.
module.exports = {

    async receive(context) {

        if (!context.messages.timeout) {
            const { accessMethodId, encoderId } = context.messages.in.content;
            if (!accessMethodId) {
                throw new context.CancelError('Access Method is required!');
            }
            if (!encoderId) {
                throw new context.CancelError('Encoder is required!');
            }
        }

        return lib.runEncodeAction(context);
    }
};
