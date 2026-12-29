'use strict';
const {
    LockLostError,
    apiCall,
    normalizeMultiselectInput,
    walkTicketPages,
    withTickLock
} = require('../../lib');

// Pages of updated tickets (100 each) read per tick. Lower than for the other ticket triggers:
// each ticket also costs a conversations request and, when it has a new one, a ticket request.
const MAX_CONVERSATION_PAGES_PER_TICK = 2;

async function fetchConversations(context, ticketId) {
    const res = await apiCall(context, {
        url: `/tickets/${ticketId}/conversations`,
        params: { per_page: 100 }
    });
    return Array.isArray(res.data) ? res.data : [];
}

async function fetchFullTicket(context, ticketId) {
    const res = await apiCall(context, { url: `/tickets/${ticketId}` });
    return res.data;
}

// Whether a conversation should be emitted given the component's include/ignore filters.
// Shared by tick() and test() so both honor the exact same filtering.
function isIncludedConversation(conv, includeTypes, ignoredAgentIds) {
    const type = conv.private === true ? 'notes' : 'conversations';
    if (!includeTypes.includes(type)) return false;
    if (ignoredAgentIds.length > 0 && ignoredAgentIds.includes(conv.user_id)) return false;
    return true;
}

// Build the trigger output object. Single source of truth for the output shape, shared by
// tick() and test().
function toConversationEvent(conv, conversations, ticket) {
    return {
        conversation: conv,
        conversationType: conv.private === true ? 'note' : 'reply',
        conversationsList: conversations,
        ticket
    };
}

function getFilters(context) {
    const { ignoreAgents, include } = context.properties;
    return {
        ignoredAgentIds: ignoreAgents
            ? normalizeMultiselectInput(ignoreAgents, context, 'Ignore agents').map(Number)
            : [],
        includeTypes: include
            ? normalizeMultiselectInput(include, context, 'Include')
            : ['conversations', 'notes']
    };
}

module.exports = {

    async tick(context) {

        await withTickLock(context, async (lease) => {

            const { ignoredAgentIds, includeTypes } = getFilters(context);

            // Loaded under the lock: context.state may predate the save of a tick that just ended.
            const state = await context.loadState() || {};
            const lookbackMs = 2 * 60 * 1000;

            // flowStartedAt: set once on the very first tick. Any conversation created after this
            // timestamp on a ticket we're seeing for the first time is treated as new.
            const flowStartedAt = state.flowStartedAt || new Date().toISOString();
            const isFirstRun = !state.flowStartedAt;

            // knownMaxConvId: { [ticketId]: number } — highest conversation id seen per ticket
            const knownMaxConvId = { ...(state.knownMaxConvId || {}) };

            // Step 1: use updated_since to get only recently-updated tickets.
            // A ticket's updated_at bumps when a new conversation is added, so this is precise.
            const startCursor = state.cursorUpdatedAt
                ? new Date(state.cursorUpdatedAt)
                : new Date(Date.now() - lookbackMs);

            const from = new Date(startCursor.getTime() - lookbackMs).toISOString();

            const params = new URLSearchParams({
                updated_since: from,
                order_by: 'updated_at',
                order_type: 'asc',
                per_page: '100'
            });

            let cursorUpdatedAt = state.cursorUpdatedAt || null;
            let cursorTicketId = state.cursorTicketId || 0;

            // Step 2: for each recently-updated ticket of a page, fetch conversations and detect
            // new ones. Pages come in updated_at order, so the cursor and the known conversation
            // ids are saved after every page and a later page that fails does not replay this one.
            const processTicket = async (ticket) => {
                const ticketId = ticket.id;

                let conversations;
                try {
                    await lease.extend();
                    conversations = await fetchConversations(context, ticketId);
                } catch (err) {
                    if (err instanceof LockLostError) throw err;
                    return;
                }

                const prevMaxId = knownMaxConvId[ticketId] != null ? knownMaxConvId[ticketId] : null;
                let newMaxId = prevMaxId;

                // Track the highest conv id seen this tick for this ticket
                for (const conv of conversations) {
                    if (newMaxId === null || conv.id > newMaxId) {
                        newMaxId = conv.id;
                    }
                }

                // Determine which conversations are "new":
                // - If we've seen this ticket before: any conv with id > prevMaxId
                // - If first encounter: any conv created after flowStartedAt (catches the case where
                //   the user adds a conversation right after starting the flow, before the first tick
                //   had a chance to record baseline state for this ticket)
                const isNewConv = (conv) => {
                    if (prevMaxId !== null) {
                        return conv.id > prevMaxId;
                    }
                    // First encounter — only emit conversations created after the flow started
                    return conv.created_at >= flowStartedAt;
                };

                // On the very first run ever, just record state without emitting anything —
                // we have no baseline to compare against and don't want to flood with old data.
                if (!isFirstRun) {
                    // Fetch full ticket for output (lazy, only if we'll actually emit)
                    let fullTicket = ticket;
                    let fetchedFullTicket = false;

                    for (const conv of conversations) {
                        if (!isNewConv(conv)) continue;
                        if (!isIncludedConversation(conv, includeTypes, ignoredAgentIds)) continue;

                        if (!fetchedFullTicket) {
                            try {
                                await lease.extend();
                                fullTicket = await fetchFullTicket(context, ticketId);
                            } catch (err) {
                                if (err instanceof LockLostError) throw err;
                                // fallback to summary
                            }
                            fetchedFullTicket = true;
                        }

                        await lease.extendIfStale();
                        await context.sendJson(toConversationEvent(conv, conversations, fullTicket), 'out');
                    }
                }

                knownMaxConvId[ticketId] = newMaxId;
            };

            await walkTicketPages(context, lease, {
                firstUrl: `/tickets?${params.toString()}`,
                resumeUrl: state.resumeUrl,
                // Every ticket of a page costs one or two more requests, so fewer pages per tick.
                maxPages: MAX_CONVERSATION_PAGES_PER_TICK,
                processPage: async (tickets) => {
                    for (const ticket of tickets) {
                        const updatedAt = ticket.updated_at;
                        const ticketId = ticket.id;

                        const isAfterCursor =
                            !cursorUpdatedAt ||
                            updatedAt > cursorUpdatedAt ||
                            (updatedAt === cursorUpdatedAt && ticketId > cursorTicketId);
                        if (!isAfterCursor) continue;

                        await processTicket(ticket);
                        cursorUpdatedAt = updatedAt;
                        cursorTicketId = ticketId;
                    }
                },
                saveProgress: (resumeUrl) => context.saveState({
                    flowStartedAt,
                    cursorUpdatedAt,
                    cursorTicketId,
                    knownMaxConvId,
                    ...(resumeUrl ? { resumeUrl } : {})
                })
            });
        });
    },

    // Flow Test Mode: emit one realistic conversation event without starting the flow.
    // Reuses the same fetch/filter/shape helpers as tick(): grabs the most recently updated
    // ticket, picks its newest conversation matching the filters, and emits it. No state touched.
    async test(context) {

        const { ignoredAgentIds, includeTypes } = getFilters(context);

        const listRes = await apiCall(context, {
            url: '/tickets?order_by=updated_at&order_type=desc&per_page=1'
        });
        const ticketSummary = (listRes.data || [])[0];
        if (!ticketSummary) {
            throw new Error('No tickets to use as test data.');
        }

        const conversations = await fetchConversations(context, ticketSummary.id);
        const conv = conversations
            .filter(c => isIncludedConversation(c, includeTypes, ignoredAgentIds))
            .sort((a, b) => b.id - a.id)[0];

        if (!conv) {
            throw new Error('No recent conversations to use as test data.');
        }

        const fullTicket = await fetchFullTicket(context, ticketSummary.id);

        await context.sendJson(toConversationEvent(conv, conversations, fullTicket), 'out');
    }
};
