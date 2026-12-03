'use strict';

const lib = require('../../lib');

// DELETE /odata/v2/<Entity>(<key>) - only entities whose $metadata says sap:deletable="true".
module.exports = {

    async receive(context) {

        const { entity, key } = context.messages.in.content;

        const entitySet = lib.entitySetName(context, entity);
        if (key === undefined || key === null || String(key).trim() === '') {
            throw new context.CancelError('Key is required!');
        }
        await lib.request(context, {
            method: 'DELETE',
            path: lib.odataPath(`${entitySet}(${lib.keyPredicate(context, key)})`, {})
        });
        return context.sendJson({}, 'out');
    }
};
