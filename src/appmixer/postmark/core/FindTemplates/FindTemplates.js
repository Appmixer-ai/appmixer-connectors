'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['TemplateId', 'Name', 'Active', 'TemplateType'],
    properties: {
        TemplateId: {
            type: 'integer',
            title: 'Template ID',
            example: 1234
        },
        Name: {
            type: 'string',
            title: 'Name',
            example: 'Onboarding Email'
        },
        Alias: {
            type: 'string',
            title: 'Alias',
            example: 'onboarding-v1'
        },
        Active: {
            type: 'boolean',
            title: 'Active',
            example: true
        },
        TemplateType: {
            type: 'string',
            title: 'Template Type',
            example: 'Standard'
        },
        LayoutTemplate: {
            type: 'string',
            title: 'Layout Template',
            example: 'my-layout'
        }
    }
};

// Max page size: a Postmark server holds at most 100 templates.
const PAGE_SIZE = 100;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { templateType, layoutTemplate, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Templates', value: 'result' });
        }

        const data = await lib.request(context, {
            path: '/templates',
            params: lib.compact({
                Count: PAGE_SIZE,
                Offset: 0,
                TemplateType: templateType || 'All',
                LayoutTemplate: layoutTemplate
            })
        });
        const records = data.Templates || [];

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
