'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'channel_id',
        'author',
        'content',
        'timestamp',
        'type'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Message ID',
            example: '1187654321098765432'
        },
        channel_id: {
            type: 'string',
            title: 'Channel ID',
            example: '1123456789012345678'
        },
        author: {
            type: 'object',
            title: 'Author',
            required: [
                'id',
                'username'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Author.ID',
                    example: '123456789012345678'
                },
                username: {
                    type: 'string',
                    title: 'Author.Username',
                    example: 'jane_doe'
                },
                global_name: {
                    type: [
                        'string',
                        'null'
                    ],
                    title: 'Author.Global Name',
                    example: 'Jane Doe'
                },
                avatar: {
                    type: [
                        'string',
                        'null'
                    ],
                    title: 'Author.Avatar',
                    example: '8342729096ea3675442027381ff50dfe'
                },
                bot: {
                    type: 'boolean',
                    title: 'Author.Bot',
                    example: false
                }
            }
        },
        content: {
            type: 'string',
            title: 'Content',
            example: 'Can someone help me reset my password?'
        },
        timestamp: {
            type: 'string',
            format: 'date-time',
            title: 'Timestamp',
            example: '2026-12-21T09:15:42.123000+00:00'
        },
        edited_timestamp: {
            type: [
                'string',
                'null'
            ],
            title: 'Edited Timestamp',
            example: null
        },
        type: {
            type: 'integer',
            title: 'Type',
            example: 0
        },
        tts: {
            type: 'boolean',
            title: 'TTS',
            example: false
        },
        mention_everyone: {
            type: 'boolean',
            title: 'Mention Everyone',
            example: false
        },
        pinned: {
            type: 'boolean',
            title: 'Pinned',
            example: false
        },
        mentions: {
            type: 'array',
            title: 'Mentions',
            items: {
                type: 'object'
            },
            example: []
        },
        mention_roles: {
            type: 'array',
            title: 'Mention Roles',
            items: {
                type: 'string'
            },
            example: []
        },
        attachments: {
            type: 'array',
            title: 'Attachments',
            items: {
                type: 'object'
            },
            example: []
        },
        embeds: {
            type: 'array',
            title: 'Embeds',
            items: {
                type: 'object'
            },
            example: [
                {
                    title: 'Release 2.4.0',
                    description: 'Changelog for the new release.',
                    color: 5793266
                }
            ]
        },
        flags: {
            type: 'integer',
            title: 'Flags',
            example: 0
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { channelId, before, after, around, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Messages', value: 'result' });
        }

        if (!channelId) {
            throw new context.CancelError('Channel ID is required!');
        }
        if ([before, after, around].filter(Boolean).length > 1) {
            throw new context.CancelError('Use only one of Before Message ID, After Message ID and Around Message ID.');
        }

        // One page: Discord returns at most 100 messages per request.
        const messages = await lib.listMessages(context, channelId, { before, after, around, limit: 100 });

        if (!messages.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, records: messages, outputType });
    }
};
