'use strict';

const lib = require('../../lib');

// One document of GET /v2/document-management/documents. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Document ID',
            example: '3f6b1a7e-2c4d-4e8f-9a1b-5c6d7e8f9a0b'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'Employment contract.pdf'
        },
        date: {
            type: 'string',
            title: 'Date',
            example: '2026-03-02'
        },
        comment: {
            type: 'string',
            title: 'Comment',
            example: 'Signed copy'
        },
        category: {
            type: 'object',
            title: 'Category',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Category.ID',
                    example: '1'
                }
            }
        },
        owner: {
            type: 'object',
            title: 'Owner',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Owner.ID',
                    example: '3003'
                }
            }
        },
        document_type: {
            type: 'string',
            title: 'Document Type',
            example: 'application/pdf'
        },
        size: {
            type: 'integer',
            title: 'Size',
            example: 48213
        },
        created_at: {
            type: 'string',
            title: 'Created At',
            example: '2026-03-02T09:15:00Z'
        },
        virus_scan: {
            type: 'object',
            title: 'Virus Scan',
            properties: {
                status: {
                    type: 'string',
                    title: 'Virus Scan.Status',
                    example: 'safe'
                }
            }
        },
        esignature: {
            type: 'object',
            title: 'E-Signature',
            properties: {
                status: {
                    type: 'string',
                    title: 'E-Signature.Status',
                    example: 'signed'
                }
            }
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { personId, categoryId, createdFrom, createdBefore, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Documents',
                value: 'result'
            });
        }

        if (lib.isEmpty(personId)) {
            throw new context.CancelError('Person ID is required!');
        }
        const params = lib.compact({
            limit: 200,
            owner_id: String(personId).trim(),
            category_id: lib.isEmpty(categoryId) ? undefined : String(categoryId).trim(),
            'created_at.gte': lib.toDate(context, createdFrom, 'Uploaded On or After'),
            'created_at.lt': lib.toDate(context, createdBefore, 'Uploaded Before')
        });
        const { items } = await lib.getPage(context, '/v2/document-management/documents', params);
        const records = items.map(lib.withoutMeta);

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
