'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['ID', 'Type', 'Email', 'BouncedAt', 'Inactive'],
    properties: {
        ID: {
            type: 'integer',
            title: 'Bounce ID',
            example: 692560173
        },
        Type: {
            type: 'string',
            title: 'Type',
            example: 'HardBounce'
        },
        TypeCode: {
            type: 'integer',
            title: 'Type Code',
            example: 1
        },
        Name: {
            type: 'string',
            title: 'Type Name',
            example: 'Hard bounce'
        },
        Email: {
            type: 'string',
            title: 'Email',
            example: 'anything@blackhole.postmarkapp.com'
        },
        From: {
            type: 'string',
            title: 'From',
            example: 'sender@postmarkapp.com'
        },
        Subject: {
            type: 'string',
            title: 'Subject',
            example: 'Hello from our app!'
        },
        Tag: {
            type: 'string',
            title: 'Tag',
            example: 'Invitation'
        },
        MessageID: {
            type: 'string',
            title: 'Message ID',
            example: '2c1b63fe-43f2-4db5-91b0-8bdfa44a9316'
        },
        MessageStream: {
            type: 'string',
            title: 'Message Stream',
            example: 'outbound'
        },
        ServerID: {
            type: 'integer',
            title: 'Server ID',
            example: 23
        },
        Description: {
            type: 'string',
            title: 'Description',
            example: 'The server was unable to deliver your message (ex: unknown user, mailbox not found).'
        },
        Details: {
            type: 'string',
            title: 'Details',
            example: 'action: failed'
        },
        BouncedAt: {
            type: 'string',
            title: 'Bounced At',
            example: '2026-12-05T10:59:43.000-05:00',
            format: 'date-time'
        },
        DumpAvailable: {
            type: 'boolean',
            title: 'Dump Available',
            example: false
        },
        Inactive: {
            type: 'boolean',
            title: 'Inactive',
            example: false
        },
        CanActivate: {
            type: 'boolean',
            title: 'Can Activate',
            example: true
        },
        RecordType: {
            type: 'string',
            title: 'Record Type',
            example: 'Bounce'
        }
    }
};

// Max page size of GET /bounces.
const PAGE_SIZE = 500;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            type, inactive, emailFilter, tag, messageId, fromDate, toDate, messageStream, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Bounces', value: 'result' });
        }

        const data = await lib.request(context, {
            path: '/bounces',
            params: lib.compact({
                count: PAGE_SIZE,
                offset: 0,
                type,
                inactive,
                emailFilter,
                tag,
                messageID: messageId,
                fromdate: lib.toPostmarkDate(context, fromDate, 'From Date'),
                todate: lib.toPostmarkDate(context, toDate, 'To Date'),
                messagestream: messageStream
            })
        });
        const records = data.Bounces || [];

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
