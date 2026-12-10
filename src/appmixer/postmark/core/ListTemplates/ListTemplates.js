'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { isSource } = context.properties;
        try {
            const data = await lib.callEndpointCached(context, '/templates', { Count: 100, Offset: 0, TemplateType: 'All' });
            return context.sendJson({ items: data.Templates || [] }, 'out');
        } catch (error) {
            if (isSource) {
                // A dropdown shows nothing rather than an error popup; the input still takes a typed value.
                await context.log({ step: 'list-templates-failed', message: error.message });
                return context.sendJson({ items: [] }, 'out');
            }
            throw error;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(template => ({
            label: template.Alias ? `${template.Name} (${template.Alias})` : template.Name,
            value: String(template.TemplateId)
        }));
    }
};
