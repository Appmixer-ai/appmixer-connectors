'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['accountNumber'],
    properties: {
        accountNumber: { type: 'integer', title: 'Account Number', example: 84000000 },
        caption: { type: 'string', title: 'Caption', example: 'Erlöse 19 % USt' },
        additionalFunction: { type: 'string', title: 'Additional Function', example: 'sales_tax_permissible' },
        mainFunction: { type: 'integer', title: 'Main Function', example: 3 },
        mainFunctionNumber: { type: 'integer', title: 'Main Function Number', example: 90 },
        functionExtension: { type: 'integer', title: 'Function Extension', example: 80 }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            fiscalYearId: rawFiscalYearId, accountNumber, caption, onlyBooked, includesPersonalAccounts, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Accounts', value: 'result' });
        }

        if (!rawFiscalYearId) {
            throw new context.CancelError('Fiscal Year is required!');
        }
        const fiscalYearId = lib.fiscalYearIdInput(context, rawFiscalYearId);
        const params = {};
        if (onlyBooked !== undefined && onlyBooked !== null && onlyBooked !== '') {
            params.onlyBooked = onlyBooked === true || onlyBooked === 'true';
        }
        if (includesPersonalAccounts !== undefined && includesPersonalAccounts !== null && includesPersonalAccounts !== '') {
            params.includesPersonalAccounts = includesPersonalAccounts === true || includesPersonalAccounts === 'true';
        }
        const all = await lib.exchangeRequest(context, '/fiscal-years/' + fiscalYearId + '/general-ledger-accounts', params);

        const prefix = accountNumber ? String(accountNumber).trim() : null;
        const needle = caption ? String(caption).toLowerCase() : null;
        const accounts = all
            .filter(account => !prefix || String(account.accountNumber).startsWith(prefix))
            .filter(account => !needle || String(account.caption || '').toLowerCase().includes(needle));

        if (accounts.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: accounts });
    }
};
