
'use strict';

const lib = require('../../lib');

module.exports = {
    async receive(context) {

        const { email, name, fields, status, groups } = context.messages.in.content;

        if (!email) {
            throw new context.CancelError('Email is required!');
        }

        const customFields = lib.parseKeyValue(fields);
        if (customFields === null) {
            throw new context.CancelError('Custom Fields must be key-value pairs (a JSON object).');
        }
        if (name) {
            customFields.name = name;
        }

        const requestData = {
            email: email
        };

        // Add optional fields
        if (Object.keys(customFields).length > 0) {
            requestData.fields = customFields;
        }

        if (status) {
            requestData.status = status;
        }

        const groupIds = lib.groupIds(groups);
        if (groupIds.length > 0) {
            requestData.groups = groupIds;
        }

        // https://developers.mailerlite.com/api/subscribers#create-upsert-subscriber
        const { data } = await context.httpRequest({
            method: 'POST',
            url: 'https://connect.mailerlite.com/api/subscribers',
            headers: {
                'Authorization': `Bearer ${context.auth.apiKey}`
            },
            data: requestData
        });

        return context.sendJson(data.data, 'out');
    }
};
