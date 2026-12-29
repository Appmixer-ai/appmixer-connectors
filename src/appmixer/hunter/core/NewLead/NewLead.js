'use strict';

const lib = require('../../lib');

// The newest leads read on every poll.
const PAGE_SIZE = 100;

function leadsParams(context, limit) {

    return lib.compact({ leads_list_id: context.properties.leadsListId, sort: 'newest', limit });
}

module.exports = {

    async tick(context) {

        const { leads, count } = await lib.requestLeads(context, leadsParams(context, PAGE_SIZE));

        const known = Array.isArray(context.state.known) ? new Set(context.state.known) : null;
        // A suspicious empty answer must not become the state: the next poll would fire the page again.
        if (known && known.size && !leads.length) {
            return;
        }

        if (known) {
            // An unseen lead no newer than the floor was pulled onto a truncated page (a newer lead
            // was deleted or left the list): it is not new.
            const { floor } = context.state;
            const newLeads = leads
                .filter(lead => !known.has(lead.id) && (!floor || lead.created_at > floor))
                .reverse();
            for (const lead of newLeads) {
                await context.sendJson(lead, 'out');
            }
        }

        // The first poll only records what exists. The floor is kept only when not every
        // matching lead fitted on the page.
        const oldest = leads[leads.length - 1];
        return context.saveState({
            known: leads.map(lead => lead.id),
            floor: oldest && count > leads.length ? oldest.created_at : null
        });
    },

    // Flow Test Mode: the newest matching lead, read-only, no state writes.
    async test(context) {

        const { leads } = await lib.requestLeads(context, leadsParams(context, 1));
        if (!leads.length) {
            throw new context.CancelError('No lead to use as test data. Save a lead in Hunter first.');
        }
        return context.sendJson(leads[0], 'out');
    }
};
