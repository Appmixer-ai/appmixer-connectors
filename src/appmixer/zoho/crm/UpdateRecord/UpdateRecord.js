'use strict';

const records = require('../records');

module.exports = {

    async receive(context) {

        const { module: moduleName, recordId, fields } = context.messages.in.content;

        records.assertModule(context, moduleName);
        if (!recordId) {
            throw new context.CancelError('Record ID is required!');
        }
        const record = await records.buildRecord(context, moduleName, fields, 'api_update');

        await records.writeRecord(context, 'PUT', `/${moduleName}/${encodeURIComponent(recordId)}`, record);
        return context.sendJson({}, 'out');
    }
};
