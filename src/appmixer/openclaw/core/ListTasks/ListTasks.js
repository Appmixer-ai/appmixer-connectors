'use strict';

const lib = require('../../lib');

// A private dynamic source for task fields: the tasks of GET /plugins/flow-bridge/info, cached.
// The label carries the parameter names, so the flow author knows what to fill in.
module.exports = {

    async receive(context) {

        try {
            const { tasks } = await lib.getInfo(context);
            const items = tasks.filter(task => task && typeof task.name === 'string' && task.name).map(task => {
                const params = Array.isArray(task.params) ? task.params.map(param => param.name).filter(Boolean) : [];
                const detail = [task.description, params.length ? `parameters: ${params.join(', ')}` : '']
                    .filter(Boolean).join('; ');
                return { id: task.name, name: detail ? `${task.name}: ${detail}` : task.name };
            });
            return context.sendJson({ items }, 'out');
        } catch (error) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw error;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(item => ({ label: item.name || item.id, value: item.id }));
    }
};
