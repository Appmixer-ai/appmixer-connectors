'use strict';

const lib = require('../../lib');

// Hunter works on a verification for up to 20 seconds per request and answers 202 while it is
// still running; the same request then returns the result and is counted once.
const QUICK_POLLS = 2;
const QUICK_POLL_DELAY_MS = 5000;
// Appmixer does not schedule a continuation sooner than one minute, so that is the interval.
const CONTINUATION_INTERVAL_MS = 60 * 1000;
const DEADLINE_MS = 10 * 60 * 1000;

async function verify(context, email) {

    const response = await lib.requestRaw(context, { path: '/email-verifier', params: { email } });
    if (response.status === 222) {
        // The remote mail server answered unexpectedly; Hunter recommends trying again later.
        // A plain error lets the engine retry it.
        throw new Error('Hunter could not verify ' + email + ' because of an unexpected answer of its mail server.');
    }
    return response;
}

async function finish(context, { email, response, deadline }) {

    if (response.status !== 202) {
        return context.sendJson(response.data.data, 'out');
    }
    if (Date.now() > deadline) {
        throw new context.CancelError('Hunter is still verifying ' + email + ' after 10 minutes.');
    }
    return context.setTimeout({ email, deadline }, CONTINUATION_INTERVAL_MS);
}

module.exports = {

    async receive(context) {

        if (context.messages.timeout) {
            const { email, deadline } = context.messages.timeout.content;
            const response = await verify(context, email);
            return finish(context, { email, response, deadline });
        }

        const { email } = context.messages.in.content;
        if (!email) {
            throw new context.CancelError('Email is required!');
        }

        let response = await verify(context, email);
        for (let i = 0; i < QUICK_POLLS && response.status === 202; i++) {
            await lib.sleep(QUICK_POLL_DELAY_MS);
            response = await verify(context, email);
        }
        return finish(context, { email, response, deadline: Date.now() + DEADLINE_MS });
    }
};
