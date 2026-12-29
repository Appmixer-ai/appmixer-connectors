'use strict';

const lib = require('../../lib');

const EXTERNAL = 3;

module.exports = {

    async receive(context) {

        const {
            guildScheduledEventId,
            name,
            status,
            entityType,
            scheduledStartTime,
            scheduledEndTime,
            channelId,
            location,
            description,
            image,
            reason
        } = context.messages.in.content;

        if (!guildScheduledEventId) {
            throw new context.CancelError('Guild Event ID is required!');
        }

        // All fields are optional: send only what the user filled in.
        const data = {};
        if (name) data.name = name;
        if (status) data.status = Number(status);
        if (scheduledStartTime) data.scheduled_start_time = scheduledStartTime;
        if (scheduledEndTime) data.scheduled_end_time = scheduledEndTime;
        if (description) data.description = description;
        if (location) data.entity_metadata = { location };
        if (channelId) data.channel_id = channelId;

        if (entityType) {
            data.entity_type = Number(entityType);
            if (data.entity_type === EXTERNAL) {
                // Discord: changing to EXTERNAL needs channel_id null, a location and an end time.
                if (!location || !scheduledEndTime) {
                    throw new context.CancelError('Changing the event to External needs Location and Scheduled End Time!');
                }
                data.channel_id = null;
            } else if (!channelId) {
                throw new context.CancelError('Changing the event to Stage Instance or Voice needs Channel ID!');
            }
        }

        if (image) {
            data.image = await lib.fileToImageData(context, image);
        }

        if (!Object.keys(data).length) {
            throw new context.CancelError('Fill in at least one field to update.');
        }

        // https://discord.com/developers/docs/resources/guild-scheduled-event#modify-guild-scheduled-event
        const { data: event } = await lib.apiRequest(context, {
            method: 'PATCH',
            path: `/guilds/${lib.guildId(context)}/scheduled-events/${guildScheduledEventId}`,
            data,
            reason
        });

        return context.sendJson(event, 'out');
    }
};
