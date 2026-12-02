'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            title, currency, propertyType, timezone, email, phone, country, state, city, address, zipCode
        } = context.messages.in.content;
        if (!title) {
            throw new context.CancelError('Title is required!');
        }
        if (!currency) {
            throw new context.CancelError('Currency is required!');
        }
        const property = { title, currency };
        const optional = {
            property_type: propertyType, timezone, email, phone, country, state, city, address, zip_code: zipCode
        };
        for (const [key, value] of Object.entries(optional)) {
            if (value !== undefined && value !== null && value !== '') {
                property[key] = value;
            }
        }
        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/properties', data: { property } });
        return context.sendJson(lib.flatten(data.data), 'out');
    }
};
