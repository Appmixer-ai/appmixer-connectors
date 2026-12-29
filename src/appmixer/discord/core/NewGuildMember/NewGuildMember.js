'use strict';

const lib = require('../../lib');

// GET /guilds/{id}/members returns at most 1000 members per page, sorted by user ID.
const PAGE_SIZE = 1000;
// Bounded traversal: at most 10 requests (10,000 members) per tick.
const MAX_PAGES = 10;

/** All members the trigger reads (up to MAX_PAGES pages), with a valid join time. */
async function readMembers(context) {

    const members = [];
    let after;
    for (let page = 0; page < MAX_PAGES; page++) {
        // https://discord.com/developers/docs/resources/guild#list-guild-members
        const { data } = await lib.apiRequest(context, {
            path: `/guilds/${lib.guildId(context)}/members`,
            params: { limit: PAGE_SIZE, after }
        });
        const batch = Array.isArray(data) ? data : [];
        members.push(...batch);
        if (batch.length < PAGE_SIZE) break;
        after = batch[batch.length - 1].user.id;
    }
    return members.filter(member => member.user && member.joined_at && !Number.isNaN(Date.parse(member.joined_at)));
}

const joinedAt = member => Date.parse(member.joined_at);

module.exports = {

    readMembers,

    async tick(context) {

        const members = await readMembers(context);

        // An empty answer (the bot always is a member itself) is degraded: keep the state.
        if (!members.length) {
            return;
        }

        const newest = Math.max(...members.map(joinedAt));
        const { since, atSince = [] } = context.state;

        // User IDs say when an account was created, not when it joined, so the cursor is
        // the newest join time seen, plus the members who joined at exactly that time.
        if (!since) {
            return context.saveState({
                since: newest,
                atSince: members.filter(member => joinedAt(member) === newest).map(member => member.user.id)
            });
        }

        const isNew = member => joinedAt(member) > since
            || (joinedAt(member) === since && !atSince.includes(member.user.id));
        const fresh = members.filter(isNew).sort((a, b) => joinedAt(a) - joinedAt(b));

        for (const member of fresh) {
            await context.sendJson(member, 'out');
        }

        if (fresh.length) {
            const next = Math.max(since, newest);
            const atNext = members.filter(member => joinedAt(member) === next).map(member => member.user.id);
            await context.saveState({
                since: next,
                atSince: next === since ? [...new Set([...atSince, ...atNext])] : atNext
            });
        }
    },

    async test(context) {

        // Read-only: the member who joined last, from the first page; no state written.
        const { data } = await lib.apiRequest(context, {
            path: `/guilds/${lib.guildId(context)}/members`,
            params: { limit: PAGE_SIZE }
        });
        const members = (Array.isArray(data) ? data : []).filter(member => member.user && member.joined_at);
        if (!members.length) {
            throw new context.CancelError('No server members to use as test data. Check that the Server Members intent is enabled for the bot.');
        }
        const latest = members.reduce((a, b) => (joinedAt(b) > joinedAt(a) ? b : a));
        return context.sendJson(latest, 'out');
    }
};
