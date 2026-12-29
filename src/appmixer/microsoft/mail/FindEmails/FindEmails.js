'use strict';

const { makeRequest } = require('../commons');
const lib = require('../lib');

// One page. Messages carry their full body, so a larger page quickly outgrows the
// size of a flow message.
const PAGE_SIZE = 100;

// The output contract of ONE message (Microsoft Graph message resource).
// Declared above module.exports so it can be exported.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id'],
    properties: {
        id: { type: 'string', title: 'ID', example: 'AAMkAGI1AAAoZCfHAAA=' },
        subject: { type: 'string', title: 'Subject', example: 'Q1 Planning Meeting Notes' },
        bodyPreview: { type: 'string', title: 'Body Preview', example: 'Hi team, here are the notes from our planning meeting...' },
        body: {
            type: 'object',
            title: 'Body',
            properties: {
                contentType: { type: 'string', title: 'Body.Content Type', example: 'html' },
                content: { type: 'string', title: 'Body.Content', example: '<html><body><p>Hi team, here are the notes.</p></body></html>' }
            }
        },
        from: {
            type: 'object',
            title: 'From',
            properties: {
                emailAddress: {
                    type: 'object',
                    title: 'From.Email Address',
                    properties: {
                        name: { type: 'string', title: 'From.Email Address.Name', example: 'Jane Doe' },
                        address: { type: 'string', title: 'From.Email Address.Address', example: 'jane.doe@contoso.com' }
                    }
                }
            }
        },
        sender: {
            type: 'object',
            title: 'Sender',
            properties: {
                emailAddress: {
                    type: 'object',
                    title: 'Sender.Email Address',
                    properties: {
                        name: { type: 'string', title: 'Sender.Email Address.Name', example: 'Jane Doe' },
                        address: { type: 'string', title: 'Sender.Email Address.Address', example: 'jane.doe@contoso.com' }
                    }
                }
            }
        },
        toRecipients: {
            type: 'array',
            title: 'To Recipients',
            items: { type: 'object' },
            example: [{ emailAddress: { name: 'Team', address: 'team@contoso.com' } }]
        },
        ccRecipients: {
            type: 'array',
            title: 'CC Recipients',
            items: { type: 'object' },
            example: [{ emailAddress: { name: 'Manager', address: 'manager@contoso.com' } }]
        },
        bccRecipients: {
            type: 'array',
            title: 'BCC Recipients',
            items: { type: 'object' },
            example: []
        },
        replyTo: {
            type: 'array',
            title: 'Reply To',
            items: { type: 'object' },
            example: []
        },
        receivedDateTime: { type: 'string', title: 'Received Date Time', example: '2026-01-15T10:30:00Z' },
        sentDateTime: { type: 'string', title: 'Sent Date Time', example: '2026-01-15T10:29:58Z' },
        createdDateTime: { type: 'string', title: 'Created Date Time', example: '2026-01-15T10:30:00Z' },
        lastModifiedDateTime: { type: 'string', title: 'Last Modified Date Time', example: '2026-01-15T10:30:01Z' },
        isRead: { type: 'boolean', title: 'Is Read', example: false },
        isDraft: { type: 'boolean', title: 'Is Draft', example: false },
        hasAttachments: { type: 'boolean', title: 'Has Attachments', example: false },
        importance: { type: 'string', title: 'Importance', example: 'normal' },
        categories: {
            type: 'array',
            title: 'Categories',
            items: { type: 'string' },
            example: ['Blue category']
        },
        parentFolderId: { type: 'string', title: 'Parent Folder ID', example: 'AQMkADAwATM0MDAAMS1iNTcwLWI2NTEtMDACLTAwCgAuAAAD' },
        conversationId: { type: 'string', title: 'Conversation ID', example: 'AAQkAGI1AABScCfHAAA=' },
        internetMessageId: { type: 'string', title: 'Internet Message ID', example: '<MWHPR13MB0302@MWHPR13MB0302.namprd13.prod.outlook.com>' },
        webLink: { type: 'string', title: 'Web Link', example: 'https://outlook.office365.com/owa/?ItemID=AAMkAGI1AAAoZCfHAAA%3D&exvsurl=1&viewmodel=ReadMessageItem' },
        flag: {
            type: 'object',
            title: 'Flag',
            properties: {
                flagStatus: { type: 'string', title: 'Flag.Flag Status', example: 'notFlagged' }
            }
        }
    }
};

/**
 * Microsoft Graph expects the $search value in double quotes ($search="pizza",
 * $search="from:alice@contoso.com"). Wrap it unless the user already did.
 * @param {string} search
 * @return {string}
 */
function quoteSearch(search) {

    const value = String(search).trim();
    if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) {
        return value;
    }
    return `"${value}"`;
}

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { folderId, search, filter, orderBy, outputType = 'array' } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Emails',
                value: 'result'
            });
        }

        const path = folderId
            ? `/me/mailFolders/${encodeURIComponent(folderId)}/messages`
            : '/me/messages';

        const params = { '$top': PAGE_SIZE };
        if (search) {
            // Search results are sorted by the date and time the message was sent;
            // Microsoft Graph does not take $orderby together with $search.
            params['$search'] = quoteSearch(search);
        } else if (orderBy) {
            params['$orderby'] = orderBy;
        }
        if (filter) {
            params['$filter'] = filter;
        }

        const { data } = await makeRequest(context, { path, method: 'GET', params });
        const emails = (data && data.value) || [];

        if (emails.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: emails });
    }
};
