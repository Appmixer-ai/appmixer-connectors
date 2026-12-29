'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one project. Exported because the out port is dynamic.
const ITEM_SCHEMA = SCHEMAS.project;

// Maximum page size of GET /projectBank/projects.
const PAGE_SIZE = 1000;

// GET /projectBank/projects?filter=&includeArchived=&page=1&size=1000
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { filter, includeArchived, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Projects', value: 'result' });
        }

        const { data } = await lib.request(context, {
            path: '/projectBank/projects',
            params: {
                filter: filter ? String(filter).trim() : undefined,
                includeArchived: includeArchived ? true : undefined,
                page: 1,
                size: PAGE_SIZE
            }
        });

        const projects = data && Array.isArray(data.projects) ? data.projects : [];

        if (!projects.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: projects });
    }
};
