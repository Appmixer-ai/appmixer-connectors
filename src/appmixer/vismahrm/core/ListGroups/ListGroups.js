'use strict';

const lib = require('../../lib');

// The Employee API has no department endpoint. A group is either an accounting dimension value of the
// current position (positions[].accountingDimensions[]) or a tag (/tags). The inspector source passes
// groupType in the properties: 'dimension' lists the dimensions, 'dimensionValue' the values of the
// dimension in the dimension input, 'tag' the tags of the company.
const collectDimensions = async (context, dimension) => {

    // Every page (up to lib.MAX_SCAN_PAGES), so a value used only by employees past the first 200 is listed too.
    const { employees } = await lib.getAllEmployees(context, { onlyActive: true });
    const day = lib.today();
    const counts = new Map();
    for (const employee of employees) {
        for (const item of lib.toEmployeeRecord(employee, day).accountingDimensions || []) {
            if (lib.isEmpty(dimension)) {
                counts.set(item.dimension, (counts.get(item.dimension) || 0) + 1);
            } else if (item.dimension === String(dimension).trim()) {
                counts.set(item.value, (counts.get(item.value) || 0) + 1);
            }
        }
    }
    return Array.from(counts.entries())
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
        .map(([id, count]) => ({ id, name: id, count }));
};

module.exports = {

    async receive(context) {

        const { groupType } = context.properties || {};
        const { dimension } = (context.messages.in && context.messages.in.content) || {};

        if (groupType === 'tag') {
            return lib.sendSourceItems(context, 'tags', async () => {
                const { data } = await lib.request(context, { path: '/tags', params: { 'page-size': lib.MAX_PAGE_SIZE } });
                const tags = Array.isArray(data) ? data : [];
                return tags.map(tag => lib.compact({ id: tag.id, name: tag.name || tag.id }));
            });
        }
        if (groupType === 'dimensionValue') {
            if (lib.isEmpty(dimension)) {
                // No dimension picked yet: nothing to list.
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            return lib.sendSourceItems(context, 'dimensionValues:' + String(dimension).trim(), () => collectDimensions(context, dimension));
        }
        return lib.sendSourceItems(context, 'dimensions', () => collectDimensions(context));
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({
            label: item.count ? item.name + ' (' + item.count + ')' : item.name,
            value: item.id
        }));
    }
};
