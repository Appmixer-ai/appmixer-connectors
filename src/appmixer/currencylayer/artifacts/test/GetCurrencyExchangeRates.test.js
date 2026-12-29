const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const GetCurrencyExchangeRates = require('../../core/GetCurrencyExchangeRates/GetCurrencyExchangeRates');

describe('currencylayer GetCurrencyExchangeRates', () => {

    let context;

    beforeEach(() => {
        context = testUtils.createMockContext({ auth: { protocol: 'https', apiKey: 'key' } });
        context.messages = { in: { content: { source: 'USD', outputType: 'array' } } };
        context.httpRequest.resolves({ data: { success: true, quotes: { USDEUR: 0.9, USDCZK: 23 } } });
    });

    it('returns the rates of the source currency', async () => {
        await GetCurrencyExchangeRates.receive(context);

        const { url } = context.httpRequest.getCall(0).args[0];
        assert.equal(new URL(url).searchParams.get('source'), 'USD');
        sinon.assert.calledOnceWithExactly(context.sendJson, {
            result: [
                { currencyPair: 'USDEUR', exchangeRate: 0.9 },
                { currencyPair: 'USDCZK', exchangeRate: 23 }
            ]
        }, 'out');
    });

    it('returns the output port options without a source', async () => {
        context.properties = { generateOutputPortOptions: true };
        context.messages.in.content = { outputType: 'object' };

        await GetCurrencyExchangeRates.receive(context);

        sinon.assert.notCalled(context.httpRequest);
        const [options, port] = context.sendJson.getCall(0).args;
        assert.deepEqual(options.map(o => o.value), ['currencyPair', 'exchangeRate']);
        assert.equal(port, 'out');
    });

    it('throws CancelError when the source is missing', async () => {
        delete context.messages.in.content.source;

        await assert.rejects(GetCurrencyExchangeRates.receive(context), context.CancelError);
        sinon.assert.notCalled(context.httpRequest);
    });
});
