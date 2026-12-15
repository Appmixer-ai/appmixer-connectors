'use strict';

const lib = require('../../lib');

// Private dropdown source: the forms of one site.
module.exports = {

    async receive(context) {

        const { siteId } = context.messages.in.content;
        try {
            if (!siteId) {
                return context.sendJson({ items: [] }, 'out');
            }
            const fetchForms = async () => {
                const forms = await lib.listForms(context, siteId);
                return forms.map(form => ({ id: form.id, name: form.name }));
            };
            const items = context.properties.isSource
                ? await lib.callCached(context, { source: 'forms', siteId }, fetchForms)
                : await fetchForms();
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(form => ({ label: form.name, value: form.id }));
    }
};
