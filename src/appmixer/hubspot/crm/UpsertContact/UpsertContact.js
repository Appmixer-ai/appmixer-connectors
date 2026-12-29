'use strict';
const Hubspot = require('../../Hubspot');

// Standard contact fields of the inspector. An empty field is left out of the request,
// so an update keeps the value the existing contact already has.
const STANDARD_FIELDS = ['firstname', 'lastname', 'phone', 'website', 'company', 'address', 'city', 'state', 'zip'];

const isSet = value => value !== undefined && value !== null && value !== '';

module.exports = {

    async receive(context) {

        const content = context.messages.in.content;
        const { email } = content;

        if (!email) {
            throw new context.CancelError('Email is required!');
        }

        const properties = {};
        for (const field of STANDARD_FIELDS) {
            if (isSet(content[field])) {
                properties[field] = content[field];
            }
        }

        const additionalProperties = content.additionalProperties?.AND || [];
        for (const { name, value } of additionalProperties) {
            if (name && isSet(value)) {
                properties[name] = value;
            }
        }

        const { auth } = context;
        const hs = new Hubspot(auth.accessToken, context.config, context.httpRequest);

        // The batch upsert endpoint creates the contact when no contact has this email
        // and updates it otherwise; `new` in the result tells which of the two happened.
        const { data } = await hs.call('post', 'crm/v3/objects/contacts/batch/upsert', {
            inputs: [{ id: email, idProperty: 'email', properties }]
        });

        const contact = data?.results?.[0];
        if (!contact) {
            const message = data?.errors?.[0]?.message || 'HubSpot did not return the upserted contact.';
            throw new context.CancelError(`Upsert of contact ${email} failed: ${message}`);
        }

        return context.sendJson({
            id: contact.id,
            created: contact.new === true,
            properties: contact.properties || {},
            createdAt: contact.createdAt,
            updatedAt: contact.updatedAt,
            archived: contact.archived
        }, 'out');
    }
};
