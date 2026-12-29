'use strict';

const lib = require('../lib');
const records = require('../records');

// Fields every record carries; GenerateRecordOutput adds the fields of the selected module.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id'],
    properties: records.COMMON_FIELDS
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { module: moduleName, filters, outputType } = context.messages.in.content;

        if (!moduleName) {
            throw new context.CancelError('Module is required!');
        }
        records.assertModule(context, moduleName);

        const criteria = await records.buildFilterCriteria(context, moduleName, filters);
        const found = await records.findRecords(context, moduleName, criteria);
        if (!found.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: found });
    }
};
