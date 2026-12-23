'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            email, linkedinUrl, contactId, firstName, lastName, phone, jobTitle, companyDomain,
            industry, location, timezone, contactOwner, customFields, updateStrategy
        } = context.messages.in.content;

        if (!email && !linkedinUrl && !contactId) {
            throw new context.CancelError('Email, LinkedIn URL or Contact ID is required!');
        }

        const body = {
            ...lib.parseJsonObject(context, customFields, 'Custom Fields'),
            ...lib.compact({
                contactId, email, linkedinUrl, firstName, lastName, phone, jobTitle, companyDomain,
                industry, location, timezone, contactOwner
            })
        };

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: '/contacts',
            params: { updateStrategy },
            data: body
        });

        const contact = (data && data.data) || {};
        const emails = Array.isArray(contact.emails) ? contact.emails : [];
        return context.sendJson({
            ...contact,
            email: emails.length && emails[0] ? emails[0].value : undefined,
            warnings: (data && data.warnings) || []
        }, 'out');
    }
};
