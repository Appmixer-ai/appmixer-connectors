'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            subscriberId, email, name, fields, groups, status, subscribedAt, ipAddress, optedInAt, optinIp
        } = context.messages.in.content;

        if (!subscriberId) {
            throw new context.CancelError('Subscriber ID is required!');
        }

        const customFields = lib.parseKeyValue(fields);
        if (customFields === null) {
            throw new context.CancelError('Custom Fields must be key-value pairs (a JSON object).');
        }
        if (name) {
            customFields.name = name;
        }

        const data = {};
        if (email) {
            data.email = email;
        }
        if (Object.keys(customFields).length > 0) {
            data.fields = customFields;
        }
        const groupIds = lib.groupIds(groups);
        if (groupIds.length > 0) {
            // PUT treats groups as the complete list: the subscriber leaves every group not listed.
            data.groups = groupIds;
        }
        if (status) {
            data.status = status;
        }
        const dates = { subscribed_at: [subscribedAt, 'Subscribed At'], opted_in_at: [optedInAt, 'Opted In At'] };
        for (const [key, [value, label]] of Object.entries(dates)) {
            if (value) {
                const formatted = lib.toApiDateTime(value);
                if (!formatted) {
                    throw new context.CancelError(label + ' must be a valid date.');
                }
                data[key] = formatted;
            }
        }
        if (ipAddress) {
            data.ip_address = ipAddress;
        }
        if (optinIp) {
            data.optin_ip = optinIp;
        }

        if (Object.keys(data).length === 0) {
            throw new context.CancelError('Fill in at least one field to update.');
        }

        // https://developers.mailerlite.com/api/subscribers#update-a-subscriber
        await lib.request(context, {
            method: 'PUT',
            path: '/subscribers/' + encodeURIComponent(subscriberId),
            data
        });

        return context.sendJson({}, 'out');
    }
};
