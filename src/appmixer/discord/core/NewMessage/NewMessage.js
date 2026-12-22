'use strict';

const lib = require('../../lib');

// Pages of 100 read per tick. More than 500 messages a minute are read over the next ticks.
const MAX_PAGES = 5;
const PAGE_SIZE = 100;

/**
 * Messages posted after the cursor, oldest first, and the new cursor.
 * The after query returns the messages right after the cursor, so reading on from the
 * newest one of a full page leaves no gap.
 */
async function readNewMessages(context, channelId, cursor) {

    const messages = [];
    let after = cursor;
    for (let page = 0; page < MAX_PAGES; page++) {
        const batch = await lib.listMessages(context, channelId, { after, limit: PAGE_SIZE });
        if (!batch.length) break;
        batch.sort((a, b) => lib.compareSnowflakes(a.id, b.id));
        messages.push(...batch);
        after = batch[batch.length - 1].id;
        if (batch.length < PAGE_SIZE) break;
    }
    return { messages, after };
}

const skip = (message, ignoreBots) => Boolean(ignoreBots && message.author?.bot);

module.exports = {

    readNewMessages,

    async start(context) {

        // Messages posted before the flow started are not new. The newest message is the
        // cursor (Discord's clock, no skew); an empty channel starts from now.
        const { channelId } = context.properties;
        const [newest] = channelId ? await lib.listMessages(context, channelId, { limit: 1 }) : [];
        return context.saveState({ after: newest ? newest.id : lib.snowflakeFromTime(Date.now()) });
    },

    async tick(context) {

        const { channelId, ignoreBots } = context.properties;

        if (!channelId) {
            throw new context.CancelError('Channel ID is required!');
        }

        const cursor = context.state.after;
        if (!cursor) {
            // A flow started before the cursor existed: begin now.
            return context.saveState({ after: lib.snowflakeFromTime(Date.now()) });
        }

        const { messages, after } = await readNewMessages(context, channelId, cursor);

        for (const message of messages) {
            if (!skip(message, ignoreBots)) {
                await context.sendJson(message, 'out');
            }
        }

        if (after !== cursor) {
            await context.saveState({ after });
        }
    },

    async test(context) {

        const { channelId, ignoreBots } = context.properties;

        if (!channelId) {
            throw new context.CancelError('Channel ID is required!');
        }

        // Read-only: the newest message that the trigger would emit, no state written.
        const messages = await lib.listMessages(context, channelId, { limit: ignoreBots ? PAGE_SIZE : 1 });
        const message = messages.find(item => !skip(item, ignoreBots));
        if (!message) {
            throw new context.CancelError('The channel has no recent message to use as test data. Post a message in it and test again.');
        }
        return context.sendJson(message, 'out');
    }
};
