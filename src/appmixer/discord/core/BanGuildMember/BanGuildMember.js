'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { userId, deleteMessageSeconds, reason } = context.messages.in.content;

        if (!userId) {
            throw new context.CancelError('User ID is required!');
        }

        const data = {};
        if (deleteMessageSeconds !== undefined && deleteMessageSeconds !== null && deleteMessageSeconds !== '') {
            const seconds = Number(deleteMessageSeconds);
            if (!Number.isInteger(seconds) || seconds < 0 || seconds > 604800) {
                throw new context.CancelError('Delete Message Seconds must be a whole number from 0 to 604800.');
            }
            data.delete_message_seconds = seconds;
        }

        // https://discord.com/developers/docs/resources/guild#create-guild-ban (204 No Content)
        await lib.apiRequest(context, {
            method: 'PUT',
            path: `/guilds/${lib.guildId(context)}/bans/${userId}`,
            data,
            reason
        });

        return context.sendJson({ userId }, 'out');
    }
};
