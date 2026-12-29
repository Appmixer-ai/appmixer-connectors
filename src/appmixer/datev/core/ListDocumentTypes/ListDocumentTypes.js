'use strict';

const lib = require('../../lib');

// A private dynamic source for document type fields: one cached request, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const documentTypes = await lib.cached(context, 'document-types', async () => {
                const { clientId } = lib.clientIdentity(context);
                const { data } = await lib.apiRequest(context, { api: 'documents', path: '/clients/' + clientId + '/document-types' });
                return Array.isArray(data) ? data : [];
            });
            return context.sendJson({ documentTypes }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ documentTypes: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ documentTypes }) {

        return (documentTypes || []).map(type => ({
            label: type.category ? type.name + ' (' + type.category + ')' : type.name,
            value: type.name
        }));
    }
};
