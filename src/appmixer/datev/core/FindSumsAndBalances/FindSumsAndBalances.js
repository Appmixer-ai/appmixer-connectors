'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['accountNumber'],
    properties: {
        accountNumber: { type: 'integer', title: 'Account Number', example: 12000000 },
        caption: { type: 'string', title: 'Caption', example: 'Bank' },
        balance: { type: 'number', title: 'Balance', example: 1000 },
        balanceDebitCreditIdentifier: { type: 'string', title: 'Balance Debit/Credit Identifier', example: 'S' },
        annualValueDebit: { type: 'number', title: 'Annual Value Debit', example: 25000 },
        annualValueCredit: { type: 'number', title: 'Annual Value Credit', example: 24000 },
        openingBalanceDebit: { type: 'number', title: 'Opening Balance Debit', example: 1100 },
        openingBalanceCredit: { type: 'number', title: 'Opening Balance Credit', example: 0 },
        sumsAndBalancesMonthValues: {
            type: 'array',
            title: 'Month Values',
            items: {
                type: 'object',
                properties: {
                    fiscalYearMonth: { type: 'integer', title: 'Fiscal Year Month', example: 1 },
                    monthlyBalance: { type: 'number', title: 'Monthly Balance', example: 1500 },
                    monthlyBalanceDebitCreditIdentifier: { type: 'string', title: 'Monthly Balance Debit/Credit Identifier', example: 'S' }
                }
            },
            example: [{ fiscalYearMonth: 1, monthlyBalance: 1500, monthlyBalanceDebitCreditIdentifier: 'S' }]
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { fiscalYearId: rawFiscalYearId, accountNumber, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Sums and Balances', value: 'result' });
        }

        if (!rawFiscalYearId) {
            throw new context.CancelError('Fiscal Year is required!');
        }
        const fiscalYearId = lib.fiscalYearIdInput(context, rawFiscalYearId);
        const all = await lib.exchangeRequest(context, '/fiscal-years/' + fiscalYearId + '/sums-and-balances');

        const prefix = accountNumber ? String(accountNumber).trim() : null;
        const balances = all.filter(item => !prefix || String(item.accountNumber).startsWith(prefix));

        if (balances.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: balances });
    }
};
