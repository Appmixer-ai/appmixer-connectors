'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { indexName, objectID, attributesToRetrieve } = context.messages.in.content;

        if (!indexName) {
            throw new context.CancelError('Index Name is required!');
        }
        if (!objectID) {
            throw new context.CancelError('Object ID is required!');
        }

        const attributes = lib.toAttributeList(attributesToRetrieve);
        const { data } = await lib.apiRequest(context, {
            path: lib.indexPath(indexName, '/' + encodeURIComponent(objectID)),
            params: attributes ? { attributesToRetrieve: attributes.join(',') } : undefined
        });

        return context.sendJson(lib.toRecordItem(data), 'out');
    }
};
