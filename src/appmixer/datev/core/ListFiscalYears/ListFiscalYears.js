'use strict';

const lib = require('../../lib');
const { fetchFiscalYears } = require('../FindFiscalYears/FindFiscalYears');

// A private dynamic source for fiscal year fields: one cached request, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const fiscalYears = await lib.cached(context, 'fiscal-years', () => fetchFiscalYears(context));
            return context.sendJson({ fiscalYears }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ fiscalYears: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ fiscalYears }) {

        return (fiscalYears || []).map(year => ({
            label: year.yearBegin ? year.id + ' (from ' + year.yearBegin + ')' : year.id,
            value: year.id
        }));
    }
};
