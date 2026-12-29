'use strict';

const lib = require('../../lib');

/**
 * Lead events are not activities, so there is nothing to read back from GET /activities. The newest
 * lead of the selected campaign is reshaped into the body of a leadAdded delivery instead.
 */
async function test(context) {

    const { campaignId } = context.properties;
    if (!campaignId) {
        throw new context.CancelError('Select a campaign to test this trigger: lemlist keeps no history of lead events.');
    }
    const { data: leads } = await lib.apiRequest(context, {
        path: '/campaigns/' + lib.segment(campaignId) + '/leads/',
        params: { limit: 1 }
    });
    const newest = Array.isArray(leads) ? leads[0] : null;
    if (!newest) {
        throw new context.CancelError('The campaign has no lead yet. Add one, then test again.');
    }
    const { data } = await lib.apiRequest(context, { path: '/leads', params: { version: 'v2', id: newest['_id'] } });
    const lead = (Array.isArray(data) ? data : []).find(item => item.campaign && item.campaign.id === campaignId) || {};
    const variables = lead.variables || {};
    return context.sendJson(lib.compact({
        type: 'leadAdded',
        campaignId,
        campaignName: lead.campaign && lead.campaign.name,
        leadId: newest['_id'],
        contactId: newest.contactId || lead.contactId,
        leadEmail: variables.email,
        leadFirstName: variables.firstName,
        leadLastName: variables.lastName,
        createdAt: newest.createdAt || lead.createdAt
    }), 'out');
}

const trigger = lib.webhookTrigger({ types: ['leadAdded'] });

module.exports = {

    start: trigger.start,

    stop: trigger.stop,

    receive: trigger.receive,

    test
};
