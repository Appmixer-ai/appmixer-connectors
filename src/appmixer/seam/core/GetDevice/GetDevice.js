'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { deviceId } = context.messages.in.content;

        if (!deviceId) {
            throw new context.CancelError('Device is required!');
        }

        const body = await lib.request(context, '/devices/get', lib.compact({
            device_id: deviceId
        }));

        return context.sendJson(body.device, 'out');
    }
};
