'use strict';

const records = require('../records');

module.exports = {

    async receive(context) {

        const { module: moduleName, recordId } = context.messages.in.content;

        records.assertModule(context, moduleName);
        if (!recordId) {
            throw new context.CancelError('Record ID is required!');
        }

        await records.writeRecord(context, 'DELETE', `/${moduleName}/${encodeURIComponent(recordId)}`);
        return context.sendJson({}, 'out');
    }
};
