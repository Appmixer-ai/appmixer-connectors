'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { date } = context.messages.in.content;
        const day = lib.toDate(context, date, 'Date');

        // Admin API: GET /usage, optional date (yyyy-mm-dd, within the last 3 months).
        // https://cloudinary.com/documentation/admin_api_usage
        const { data } = await lib.apiRequest(context, { path: '/usage', params: day ? { date: day } : undefined });
        return context.sendJson(data, 'out');
    }
};
