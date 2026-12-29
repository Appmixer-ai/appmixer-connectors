'use strict';

const records = require('../records');

module.exports = {

    async receive(context) {

        const { module: moduleName, fields } = context.messages.in.content;

        if (!moduleName) {
            throw new context.CancelError('Module is required!');
        }
        records.assertModule(context, moduleName);
        const record = await records.buildRecord(context, moduleName, fields, 'api_create');

        const details = await records.writeRecord(context, 'POST', `/${moduleName}`, record);
        return context.sendJson(details, 'out');
    }
};
