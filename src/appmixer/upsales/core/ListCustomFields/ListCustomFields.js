'use strict';

const lib = require('../../lib');

// The entities of GET /customfields/{entity} in the API reference, plus ticket.
const ENTITIES = ['account', 'contact', 'ticket', 'activity', 'appointment', 'order', 'orderrow', 'product',
    'project', 'user', 'agreement'];

// Data types whose value Upsales computes; they can't be written.
const READ_ONLY_TYPES = ['calculation', 'formula'];

const NUMBER_TYPES = ['integer', 'currency', 'percent', 'discount'];

function inputFor(field, index) {

    const type = String(field.datatype || '').toLowerCase();
    const options = Array.isArray(field.default) ? field.default.filter(value => value !== null && value !== '') : [];
    const input = {
        label: String(field.name || 'Custom field ' + field.id),
        index,
        tooltip: `Custom field ${field.id}` + (field.datatype ? ` (${field.datatype})` : '')
            + (field.obligatoryField ? '. Required in Upsales.' : '.')
    };
    if (type === 'select' && options.length) {
        return { ...input, type: 'select', options: options.map(value => ({ label: String(value), value: String(value) })) };
    }
    if (NUMBER_TYPES.includes(type)) {
        return { ...input, type: 'number' };
    }
    if (type === 'text') {
        return { ...input, type: 'textarea' };
    }
    if (type === 'date') {
        return { ...input, type: 'text', tooltip: input.tooltip + ' A date, YYYY-MM-DD.' };
    }
    return { ...input, type: 'text' };
}

module.exports = {

    ENTITIES,

    // https://api.upsales.com/ - Custom fields: GET /customfields/{entity}
    async receive(context) {

        const entity = String(context.messages.in.content.entity || '').trim().toLowerCase();
        try {
            if (!ENTITIES.includes(entity)) {
                throw new context.CancelError(`Entity must be one of: ${ENTITIES.join(', ')}.`);
            }
            const path = '/customfields/' + entity;
            const { items } = context.properties.isSource
                ? await lib.listCached(context, path)
                : await lib.list(context, path);
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    /**
     * Inspector inputs `custom_<fieldId>`, one per writable custom field. Read by
     * lib.customFieldsFromInput() in the Update components.
     */
    toInspector({ items }) {

        const inputs = {};
        (items || [])
            .filter(field => field && field.id !== undefined && field.id !== null)
            .filter(field => field.editable !== false && field.visible !== false)
            .filter(field => !READ_ONLY_TYPES.includes(String(field.datatype || '').toLowerCase()))
            .forEach((field, index) => {
                inputs['custom_' + field.id] = inputFor(field, 100 + index);
            });
        // Indexes from 100 put them after the component's own inputs.
        return { inputs };
    }
};
