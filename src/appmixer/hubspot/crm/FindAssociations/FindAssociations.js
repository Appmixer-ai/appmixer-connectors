'use strict';

const Hubspot = require('../../Hubspot');
const lib = require('../../lib');

// The associations API returns at most 500 associated records per page.
const PAGE_SIZE = 500;

const ITEM_SCHEMA = {
    type: 'object',
    required: ['toObjectId', 'associationTypes'],
    properties: {
        toObjectId: { type: 'string', title: 'Associated Record ID', example: '18234567890' },
        associationTypes: {
            type: 'array',
            title: 'Association Types',
            example: [{ category: 'HUBSPOT_DEFINED', typeId: 1, label: 'Primary' }],
            items: {
                type: 'object',
                properties: {
                    category: { type: 'string', title: 'Association Types.Category', example: 'HUBSPOT_DEFINED' },
                    typeId: { type: 'integer', title: 'Association Types.Type ID', example: 1 },
                    label: { type: 'string', title: 'Association Types.Label', example: 'Primary' }
                }
            }
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { objectType, objectId, toObjectType, outputType = 'array' } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Associations' });
        }

        if (!objectType) {
            throw new context.CancelError('Object Type is required!');
        }
        if (objectId === undefined || objectId === null || objectId === '') {
            throw new context.CancelError('Record ID is required!');
        }
        if (!toObjectType) {
            throw new context.CancelError('Associated Object Type is required!');
        }

        const hs = new Hubspot(context.auth.accessToken, context.config, context.httpRequest);
        const path = `crm/v4/objects/${encodeURIComponent(objectType)}/${encodeURIComponent(objectId)}`
            + `/associations/${encodeURIComponent(toObjectType)}`;
        // https://developers.hubspot.com/docs/api-reference/crm-associations-v4/guide#retrieve-associated-records
        const { data } = await hs.call('get', path, { limit: PAGE_SIZE });

        const records = (data?.results || []).map(result => ({
            toObjectId: String(result.toObjectId),
            associationTypes: (result.associationTypes || []).map(({ category, typeId, label }) => ({
                category,
                typeId,
                label: label ?? ''
            }))
        }));

        if (!records.length) {
            return context.sendJson({ objectType, objectId: String(objectId), toObjectType }, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputPortName: 'out', outputType, records });
    }
};
