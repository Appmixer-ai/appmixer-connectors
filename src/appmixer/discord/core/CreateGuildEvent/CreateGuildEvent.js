'use strict';

const lib = require('../../lib');

// Guild scheduled event entity types
// https://discord.com/developers/docs/resources/guild-scheduled-event#guild-scheduled-event-object-guild-scheduled-event-entity-types
const EXTERNAL = 3;
// GUILD_ONLY is the only privacy level Discord accepts.
const PRIVACY_GUILD_ONLY = 2;

module.exports = {

    async receive(context) {

        const {
            name,
            entityType,
            scheduledStartTime,
            scheduledEndTime,
            channelId,
            location,
            description,
            image,
            reason
        } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Name is required!');
        }
        if (!entityType) {
            throw new context.CancelError('Entity Type is required!');
        }
        if (!scheduledStartTime) {
            throw new context.CancelError('Scheduled Start Time is required!');
        }

        const type = Number(entityType);
        const data = {
            name,
            privacy_level: PRIVACY_GUILD_ONLY,
            entity_type: type,
            scheduled_start_time: scheduledStartTime,
            scheduled_end_time: scheduledEndTime || undefined,
            description: description || undefined
        };

        if (type === EXTERNAL) {
            if (!location) {
                throw new context.CancelError('Location is required for External events!');
            }
            if (!scheduledEndTime) {
                throw new context.CancelError('Scheduled End Time is required for External events!');
            }
            data.entity_metadata = { location };
        } else {
            if (!channelId) {
                throw new context.CancelError('Channel ID is required for Stage Instance and Voice events!');
            }
            data.channel_id = channelId;
        }

        if (image) {
            data.image = await lib.fileToImageData(context, image);
        }

        // https://discord.com/developers/docs/resources/guild-scheduled-event#create-guild-scheduled-event
        const { data: event } = await lib.apiRequest(context, {
            method: 'POST',
            path: `/guilds/${lib.guildId(context)}/scheduled-events`,
            data,
            reason
        });

        return context.sendJson(event, 'out');
    }
};
