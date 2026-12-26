'use strict';
const {
    mapTicket,
    normalizeMultiselectInput,
    requestTickets,
    walkTicketPages,
    withTickLock
} = require('../../lib');

function getNormalizedEmbed(context) {
    const { embed } = context.properties;
    return embed ? normalizeMultiselectInput(embed, context, 'Embed fields') : [];
}

module.exports = {

    async tick(context) {

        await withTickLock(context, async (lease) => {

            const normalizedEmbed = getNormalizedEmbed(context);

            // Loaded under the lock: context.state may predate the save of a tick that just ended.
            const state = await context.loadState() || {};
            const lookbackMs = 2 * 60 * 1000;

            // First run: baseline only. The cursor starts slightly in the past so that tickets
            // created right before the flow started are not lost, and nothing is emitted.
            if (!state.cursorCreatedAt) {
                await context.saveState({
                    cursorCreatedAt: new Date(Date.now() - lookbackMs).toISOString(),
                    cursorTicketId: 0
                });
                return;
            }

            // Cursor is based on created_at — we only want genuinely new tickets.
            let cursorCreatedAt = state.cursorCreatedAt;
            let cursorTicketId = state.cursorTicketId || 0;

            // Use updated_since slightly before the cursor (new tickets have updated_at === created_at)
            const from = new Date(new Date(cursorCreatedAt).getTime() - lookbackMs).toISOString();

            const params = new URLSearchParams({
                updated_since: from,
                order_by: 'created_at',
                order_type: 'asc',
                per_page: '100'
            });
            if (normalizedEmbed.length > 0) {
                params.set('include', normalizedEmbed.join(','));
            }

            await walkTicketPages(context, lease, {
                firstUrl: `/tickets?${params.toString()}`,
                resumeUrl: state.resumeUrl,
                processPage: async (tickets) => {
                    for (const ticket of tickets) {
                        const fields = mapTicket(ticket, normalizedEmbed);
                        const createdAt = fields.createdAt;
                        const ticketId = fields.id;

                        // Pages come in created_at order, so the cursor is the newest ticket
                        // emitted so far; only emit tickets created after it (tie-break on id).
                        const isNew = createdAt > cursorCreatedAt ||
                            (createdAt === cursorCreatedAt && ticketId > cursorTicketId);
                        if (!isNew) continue;

                        await lease.extendIfStale();
                        await context.sendJson(fields, 'ticket');
                        cursorCreatedAt = createdAt;
                        cursorTicketId = ticketId;
                    }
                },
                // Saved after every page: a later page that fails does not replay this one.
                saveProgress: (resumeUrl) => context.saveState({
                    cursorCreatedAt,
                    cursorTicketId,
                    ...(resumeUrl ? { resumeUrl } : {})
                })
            });
        });
    },

    // Flow Test Mode: emit one realistic ticket without starting the flow.
    // Reuses the same requestTickets()/mapTicket() path as tick() — the only difference
    // is the query (newest first, single page) and that no cursor/state is touched.
    async test(context) {

        const normalizedEmbed = getNormalizedEmbed(context);

        const params = new URLSearchParams({
            order_by: 'created_at',
            order_type: 'desc',
            per_page: '1'
        });
        if (normalizedEmbed.length > 0) {
            params.set('include', normalizedEmbed.join(','));
        }

        const { records } = await requestTickets(context, params, normalizedEmbed);

        if (!records.length) {
            throw new Error('No recent tickets to use as test data.');
        }

        await context.sendJson(records[0], 'ticket');
    }
};
