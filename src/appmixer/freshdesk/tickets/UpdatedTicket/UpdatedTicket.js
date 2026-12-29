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

            // First run: baseline only. Nothing is emitted, so no page needs to be read.
            if (!state.cursorUpdatedAt) {
                await context.saveState({
                    cursorUpdatedAt: new Date(Date.now() - lookbackMs).toISOString(),
                    cursorTicketId: 0
                });
                return;
            }

            let cursorUpdatedAt = state.cursorUpdatedAt;
            let cursorTicketId = state.cursorTicketId || 0;

            // Start slightly before the cursor to avoid missing boundary updates
            const from = new Date(new Date(cursorUpdatedAt).getTime() - lookbackMs).toISOString();

            const params = new URLSearchParams({
                updated_since: from,
                order_by: 'updated_at',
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
                        const updatedAt = fields.updatedAt;
                        const ticketId = fields.id;

                        // Pages come in updated_at order: strict cursor check, tie-break on id.
                        const isAfterCursor = updatedAt > cursorUpdatedAt ||
                            (updatedAt === cursorUpdatedAt && ticketId > cursorTicketId);
                        if (!isAfterCursor) continue;

                        await lease.extendIfStale();
                        await context.sendJson(fields, 'ticket');
                        cursorUpdatedAt = updatedAt;
                        cursorTicketId = ticketId;
                    }
                },
                // Saved after every page: a later page that fails does not replay this one.
                saveProgress: (resumeUrl) => context.saveState({
                    cursorUpdatedAt,
                    cursorTicketId,
                    ...(resumeUrl ? { resumeUrl } : {})
                })
            });
        });
    },

    // Flow Test Mode: emit one realistic ticket without starting the flow.
    // Reuses the same requestTickets()/mapTicket() path as tick() — the only difference
    // is the query (most recently updated first, single page) and that no cursor/state is touched.
    async test(context) {

        const normalizedEmbed = getNormalizedEmbed(context);

        const params = new URLSearchParams({
            order_by: 'updated_at',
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
