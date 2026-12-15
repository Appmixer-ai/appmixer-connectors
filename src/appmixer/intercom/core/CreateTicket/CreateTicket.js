'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            ticketTypeId,
            contactId,
            contactEmail,
            contactExternalId,
            title,
            description,
            ticketAttributes,
            companyId,
            adminAssigneeId,
            teamAssigneeId
        } = context.messages.in.content;

        if (!ticketTypeId) {
            throw new context.CancelError('Ticket Type ID is required!');
        }

        // The API takes one contact, identified by its Intercom ID, external ID or email.
        let contact;
        if (contactId) {
            contact = { id: String(contactId) };
        } else if (contactExternalId) {
            contact = { external_id: String(contactExternalId) };
        } else if (contactEmail) {
            contact = { email: contactEmail };
        } else {
            throw new context.CancelError('Contact ID, Contact External ID or Contact Email is required!');
        }

        const attributes = {
            ...(lib.parseJsonObject(context, ticketAttributes, 'Ticket Attributes') || {})
        };
        if (title) {
            attributes['_default_title_'] = title;
        }
        if (description) {
            attributes['_default_description_'] = description;
        }

        const requestBody = {
            ticket_type_id: String(ticketTypeId),
            contacts: [contact]
        };
        if (Object.keys(attributes).length) {
            requestBody.ticket_attributes = attributes;
        }
        if (companyId) {
            requestBody.company_id = companyId;
        }
        if (adminAssigneeId || teamAssigneeId) {
            requestBody.assignment = {};
            if (adminAssigneeId) {
                requestBody.assignment.admin_assignee_id = String(adminAssigneeId);
            }
            if (teamAssigneeId) {
                requestBody.assignment.team_assignee_id = String(teamAssigneeId);
            }
        }

        // https://developers.intercom.com/docs/references/rest-api/api.intercom.io/tickets/createticket
        const data = await lib.apiRequest(context, {
            method: 'POST',
            path: '/tickets',
            data: requestBody
        });

        return context.sendJson(data, 'out');
    }
};
