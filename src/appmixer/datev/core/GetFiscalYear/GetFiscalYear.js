'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { fiscalYearId: rawFiscalYearId } = context.messages.in.content;
        if (!rawFiscalYearId) {
            throw new context.CancelError('Fiscal Year is required!');
        }
        const fiscalYearId = lib.fiscalYearIdInput(context, rawFiscalYearId);

        const [settings] = await lib.exchangeRequest(context, '/fiscal-years/' + fiscalYearId);
        if (!settings || typeof settings !== 'object') {
            throw new context.CancelError('DATEV returned no settings for the fiscal year ' + fiscalYearId + '.');
        }

        return context.sendJson({ id: fiscalYearId, ...settings }, 'out');
    }
};
