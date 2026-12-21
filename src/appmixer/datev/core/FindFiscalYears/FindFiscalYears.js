'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'yearBegin'],
    properties: {
        id: { type: 'string', title: 'Fiscal Year ID', example: '20230101' },
        yearBegin: { type: 'string', title: 'Year Begin', example: '2023-01-01' }
    }
};

/**
 * Fiscal years of the connected client, newest first.
 * @param {object} context
 * @returns {Promise<Array<{ id: string, yearBegin: string }>>}
 */
const fetchFiscalYears = async (context) => {

    const ids = await lib.exchangeRequest(context, '/fiscal-years');
    return ids
        .map(id => String(id))
        .filter(id => /^\d{8}$/.test(id))
        .sort((a, b) => b.localeCompare(a))
        .map(id => ({ id, yearBegin: lib.fiscalYearIdToDate(id) }));
};

module.exports = {

    ITEM_SCHEMA,
    fetchFiscalYears,

    async receive(context) {

        const { fromYear, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Fiscal Years', value: 'result' });
        }

        const from = Number(fromYear) > 0 ? String(Math.floor(Number(fromYear))) : null;
        const fiscalYears = (await fetchFiscalYears(context)).filter(year => !from || year.id.slice(0, 4) >= from);

        if (fiscalYears.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: fiscalYears });
    }
};
