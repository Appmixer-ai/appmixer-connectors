'use strict';
const { apiCall, nextPageUrl, walkTicketPages, withTickLock } = require('../../lib');

function mapDeletedTicket(ticket) {
    return {
        id: ticket.id,
        subject: ticket.subject,
        deleted_at: ticket.updated_at,
        ticketJson: ticket
    };
}

// Shared by tick() and test(): fetch one page of deleted tickets, keep only the ones actually
// flagged `deleted`, and map them to the trigger output shape. Centralizes the request, the
// deleted-filter and the pagination parsing so tick() and test() stay in sync.
async function requestDeletedTickets(context, urlOrParams) {

    const url = typeof urlOrParams === 'string'
        ? urlOrParams
        : `/tickets?${urlOrParams.toString()}`;

    const res = await apiCall(context, { url });
    const records = (res.data || []).filter(ticket => ticket.deleted).map(mapDeletedTicket);

    return { records, nextUrl: nextPageUrl(res) };
}

module.exports = {

    async tick(context) {

        await withTickLock(context, async (lease) => {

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

            // Deleted tickets API supports updated_since too (filter=deleted)
            const from = new Date(new Date(cursorUpdatedAt).getTime() - lookbackMs).toISOString();

            const params = new URLSearchParams({
                filter: 'deleted',
                updated_since: from,
                order_by: 'updated_at',
                order_type: 'asc',
                per_page: '100'
            });

            await walkTicketPages(context, lease, {
                firstUrl: `/tickets?${params.toString()}`,
                resumeUrl: state.resumeUrl,
                processPage: async (tickets) => {
                    for (const fields of tickets.filter(ticket => ticket.deleted).map(mapDeletedTicket)) {
                        const updatedAt = fields.deleted_at;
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

    // Flow Test Mode: emit one realistic deleted ticket without starting the flow.
    // Reuses requestDeletedTickets() — only the query differs (most recently deleted first,
    // single page) and no cursor/state is touched.
    async test(context) {

        const params = new URLSearchParams({
            filter: 'deleted',
            order_by: 'updated_at',
            order_type: 'desc',
            per_page: '1'
        });

        const { records } = await requestDeletedTickets(context, params);

        if (!records.length) {
            throw new Error('No recent deleted tickets to use as test data.');
        }

        await context.sendJson(records[0], 'ticket');
    }
};
