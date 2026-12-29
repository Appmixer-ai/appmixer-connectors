'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { domain, company, firstName, lastName, fullName, linkedinHandle } = context.messages.in.content;

        if (!domain && !company && !linkedinHandle) {
            throw new context.CancelError('Domain, Company or LinkedIn Handle is required!');
        }
        if (!linkedinHandle && !fullName && !(firstName && lastName)) {
            throw new context.CancelError('First Name and Last Name, or Full Name, is required!');
        }

        const params = lib.compact({
            domain,
            company,
            first_name: firstName,
            last_name: lastName,
            full_name: fullName,
            linkedin_handle: linkedinHandle
        });

        let body;
        try {
            body = await lib.request(context, { path: '/email-finder', params });
        } catch (error) {
            // 404: no profile matches the LinkedIn handle.
            if (error.status === 404) {
                return context.sendJson(params, 'notFound');
            }
            throw error;
        }

        const data = body.data || {};
        if (!data.email) {
            return context.sendJson(params, 'notFound');
        }
        return context.sendJson(data, 'out');
    }
};
