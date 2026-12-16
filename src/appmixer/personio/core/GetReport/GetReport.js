'use strict';

const lib = require('../../lib');

/**
 * The plain value of a report cell. Personio wraps each value by type: numeric_value.number,
 * percentage_value.percentage, string_value.value, options_value.options[], monetary_value,
 * time_range_value ...
 */
const cellValue = (cell) => {

    const key = Object.keys(cell || {}).find(name => name !== 'attribute_id' && /_value$/.test(name));
    if (!key) {
        return null;
    }
    const value = cell[key];
    if (!value || typeof value !== 'object') {
        return value === undefined ? null : value;
    }
    if (key === 'options_value' && Array.isArray(value.options)) {
        return value.options.map(option => (option && option.value !== undefined ? option.value : option));
    }
    const fields = Object.keys(value);
    // { number: 3 }, { percentage: 0.4 }, { value: 'x' }: one field -> the field itself.
    return fields.length === 1 ? value[fields[0]] : value;
};

module.exports = {

    cellValue,

    async receive(context) {

        const { reportId, locale } = context.messages.in.content;
        if (lib.isEmpty(reportId)) {
            throw new context.CancelError('Report is required!');
        }
        const id = lib.requireId(context, reportId, 'Report');

        // Without "limit" Personio returns all rows of the report in one response.
        const { data } = await lib.request(context, {
            path: '/v2/reports/' + id,
            params: locale ? { locale } : undefined
        });
        const { _data: reportRows, _meta: reportMeta } = data || {};
        const meta = reportMeta || {};
        const columns = (Array.isArray(meta.columns) ? meta.columns : [])
            .map(column => ({ id: column.name, name: column.display, type: column.type }));
        const rows = (Array.isArray(reportRows) ? reportRows : []).map(row => {
            const record = {};
            for (const cell of Array.isArray(row) ? row : []) {
                if (cell && cell.attribute_id) {
                    record[cell.attribute_id] = cellValue(cell);
                }
            }
            return record;
        });
        const config = (data && data.report_config) || {};
        return context.sendJson(lib.compact({
            id: decodeURIComponent(id),
            name: config.title || config.name,
            columns,
            rows,
            count: rows.length
        }), 'out');
    }
};
