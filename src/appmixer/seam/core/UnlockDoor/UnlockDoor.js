'use strict';

const lib = require('../../lib');

// The lock answers with an action attempt. lib.runLockAction re-reads it for a few seconds and,
// when the lock has not answered yet, checks again once a minute for up to 5 minutes.
module.exports = {

    async receive(context) {

        if (!context.messages.timeout && !context.messages.in.content.deviceId) {
            throw new context.CancelError('Device is required!');
        }

        return lib.runLockAction(context, { path: '/locks/unlock_door', label: 'Unlock' });
    }
};
