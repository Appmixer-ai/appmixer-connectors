'use strict';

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

        const { module: moduleName, recordId } = context.messages.in.content;

        records.assertModule(context, moduleName);
        if (!recordId) {
            throw new context.CancelError('Record ID is required!');
        }

        const record = await records.getRecord(context, moduleName, recordId);
        if (!record) {
            throw new context.CancelError(`Record ${recordId} was not found in the module ${moduleName}.`);
        }
        return context.sendJson(record, 'out');
    }
};
