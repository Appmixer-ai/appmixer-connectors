'use strict';
const Hubspot = require('../../Hubspot');

const CHANNEL_TYPES = ['WHATS_APP', 'LINKEDIN_MESSAGE', 'SMS'];

// https://developers.hubspot.com/docs/api/crm/communications
module.exports = {
    async receive(context) {

        const {
            channelType,
            body,
            associationTypeId = 81,
            objectId,
            hsTimestamp,
            hubspotOwnerId
        } = context.messages.in.content;

        if (!channelType) {
            throw new context.CancelError('Channel is required!');
        }
        if (!CHANNEL_TYPES.includes(channelType)) {
            throw new context.CancelError(`Channel must be one of ${CHANNEL_TYPES.join(', ')}.`);
        }

        const properties = {
            hs_communication_channel_type: channelType,
            // The API requires CRM here for messages logged through the API.
            hs_communication_logged_from: 'CRM',
            hs_timestamp: hsTimestamp || new Date().toISOString()
        };
        if (body) properties.hs_communication_body = body;
        if (hubspotOwnerId) properties.hubspot_owner_id = hubspotOwnerId;

        const payload = { properties };
        if (objectId) {
            payload.associations = [{
                to: { id: objectId },
                types: [{
                    associationCategory: 'HUBSPOT_DEFINED',
                    // Communication to contact 81, company 87, deal 85, ticket 83:
                    // https://developers.hubspot.com/docs/guides/api/crm/associations/associations-v4#association-type-id-values
                    associationTypeId: Number(associationTypeId)
                }]
            }];
        }

        const hs = new Hubspot(context.auth.accessToken, context.config, context.httpRequest);
        const { data } = await hs.call('post', 'crm/v3/objects/communications', payload);

        return context.sendJson(data, 'out');
    }
};
