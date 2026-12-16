'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['asset_id', 'public_id', 'resource_type', 'type', 'version', 'bytes', 'created_at', 'secure_url'],
    properties: {
        asset_id: {
            type: 'string',
            title: 'Asset ID',
            example: '3515c6000a548515f1134043f9785c2f'
        },
        public_id: {
            type: 'string',
            title: 'Public ID',
            example: 'products/blue_sweater'
        },
        display_name: {
            type: 'string',
            title: 'Display Name',
            example: 'blue_sweater'
        },
        asset_folder: {
            type: 'string',
            title: 'Asset Folder',
            example: 'products'
        },
        resource_type: {
            type: 'string',
            title: 'Resource Type',
            example: 'image'
        },
        type: {
            type: 'string',
            title: 'Delivery Type',
            example: 'upload'
        },
        format: {
            type: 'string',
            title: 'Format',
            example: 'jpg'
        },
        version: {
            type: 'integer',
            title: 'Version',
            example: 1719307544
        },
        bytes: {
            type: 'integer',
            title: 'Size (Bytes)',
            example: 896838
        },
        width: {
            type: 'integer',
            title: 'Width',
            example: 1920
        },
        height: {
            type: 'integer',
            title: 'Height',
            example: 1441
        },
        created_at: {
            type: 'string',
            title: 'Created At',
            example: '2024-06-25T09:25:44Z',
            format: 'date-time'
        },
        secure_url: {
            type: 'string',
            title: 'Secure URL',
            example: 'https://res.cloudinary.com/demo/image/upload/v1719307544/products/blue_sweater.jpg'
        },
        url: {
            type: 'string',
            title: 'URL',
            example: 'http://res.cloudinary.com/demo/image/upload/v1719307544/products/blue_sweater.jpg'
        },
        tags: {
            type: 'array',
            title: 'Tags',
            items: {
                type: 'string'
            },
            example: ['sale', 'summer']
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { expression, resourceType, assetFolder, tag, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Assets', value: 'result' });
        }

        // One page with the API's maximum of 500, newest first; Find components do not paginate.
        const records = await lib.searchAssets(context, {
            expression: lib.assetExpression({ expression, resourceType, assetFolder, tag })
        });

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
