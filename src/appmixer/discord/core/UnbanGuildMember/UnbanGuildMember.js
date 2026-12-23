'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { userId, reason } = context.messages.in.content;

        if (!userId) {
            throw new context.CancelError('User ID is required!');
        }

        // https://discord.com/developers/docs/resources/guild#remove-guild-ban (204 No Content)
        await lib.apiRequest(context, {
            method: 'DELETE',
            path: `/guilds/${lib.guildId(context)}/bans/${userId}`,
            reason
        });

        return context.sendJson({ userId }, 'out');
    }
};
