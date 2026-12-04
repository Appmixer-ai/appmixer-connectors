'use strict';

const assert = require('assert');
const lib = require('../../lib');
const QuerySearchAnalytics = require('../../QuerySearchAnalytics/QuerySearchAnalytics');
const FindSites = require('../../FindSites/FindSites');
const ListSites = require('../../ListSites/ListSites');
const GetSite = require('../../GetSite/GetSite');
const AddSite = require('../../AddSite/AddSite');
const DeleteSite = require('../../DeleteSite/DeleteSite');
const FindSitemaps = require('../../FindSitemaps/FindSitemaps');
const ListSitemaps = require('../../ListSitemaps/ListSitemaps');
const GetSitemap = require('../../GetSitemap/GetSitemap');
const SubmitSitemap = require('../../SubmitSitemap/SubmitSitemap');
const DeleteSitemap = require('../../DeleteSitemap/DeleteSitemap');
const InspectUrl = require('../../InspectUrl/InspectUrl');
const MakeApiCall = require('../../MakeApiCall/MakeApiCall');
const NewSite = require('../../NewSite/NewSite');
const SitemapProcessed = require('../../SitemapProcessed/SitemapProcessed');

class CancelError extends Error {}

const ORIGIN = 'https://searchconsole.googleapis.com';

// httpRequest answers from `answer(options)` and records the requests.
function mockContext({ answer = () => ({ data: {} }), properties = {}, state = {}, content = {} } = {}) {

    const requests = [];
    const sent = [];
    const saved = [];
    const context = {
        auth: { accessToken: 'token' },
        properties,
        state,
        config: {},
        componentId: 'component-1',
        CancelError,
        messages: { in: { content } },
        httpRequest: async options => {
            requests.push(options);
            return answer(options);
        },
        sendJson: async (data, port) => sent.push({ data, port }),
        saveState: async value => saved.push(value),
        lock: async () => ({ unlock: async () => {} }),
        staticCache: { get: async () => null, set: async () => {} },
        saveFileStream: async (filename, buffer) => ({ fileId: 'file-1', filename, buffer }),
        log: async () => {}
    };
    return { context, requests, sent, saved };
}

describe('google.searchconsole', () => {

    describe('lib', () => {

        it('encodes the property URL as one path segment', () => {
            const { context } = mockContext();
            assert.strictEqual(lib.sitePath(context, 'https://www.example.com/'), '/webmasters/v3/sites/https%3A%2F%2Fwww.example.com%2F');
            assert.strictEqual(lib.sitePath(context, 'sc-domain:example.com'), '/webmasters/v3/sites/sc-domain%3Aexample.com');
            assert.throws(() => lib.sitePath(context, ' '), CancelError);
        });

        it('resolves a sitemap path against the property', () => {
            const { context } = mockContext();
            assert.strictEqual(lib.resolveFeedpath(context, 'sc-domain:example.com', '/sitemap.xml'), 'https://example.com/sitemap.xml');
            assert.strictEqual(lib.resolveFeedpath(context, 'https://www.example.com/blog/', 'sitemap.xml'), 'https://www.example.com/blog/sitemap.xml');
            assert.strictEqual(lib.resolveFeedpath(context, 'sc-domain:example.com', 'https://www.example.com/a.xml'), 'https://www.example.com/a.xml');
            assert.throws(() => lib.resolveFeedpath(context, 'sc-domain:example.com', ''), CancelError);
        });

        it('takes the date part of a date input', () => {
            const { context } = mockContext();
            assert.strictEqual(lib.toDate(context, '2026-11-01', 'Start Date'), '2026-11-01');
            assert.strictEqual(lib.toDate(context, '2026-11-01T00:00:00.000Z', 'Start Date'), '2026-11-01');
            assert.throws(() => lib.toDate(context, 'yesterday', 'Start Date'), CancelError);
            assert.throws(() => lib.toDate(context, '', 'Start Date'), CancelError);
        });

        it('pins MakeApiCall URLs to the Google API hosts', () => {
            const { context } = mockContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/webmasters/v3/sites'), ORIGIN + '/webmasters/v3/sites');
            assert.strictEqual(lib.resolveApiUrl(context, 'v1/urlInspection/index:inspect'), ORIGIN + '/v1/urlInspection/index:inspect');
            assert.strictEqual(lib.resolveApiUrl(context, 'https://www.googleapis.com/webmasters/v3/sites'), 'https://www.googleapis.com/webmasters/v3/sites');
            assert.throws(() => lib.resolveApiUrl(context, 'https://evil.example.com/x'), CancelError);
            assert.throws(() => lib.resolveApiUrl(context, '//evil.example.com/x'), CancelError);
            assert.throws(() => lib.resolveApiUrl(context, 'https://user:pw@searchconsole.googleapis.com/x'), CancelError);
        });
    });

    describe('QuerySearchAnalytics', () => {

        it('posts the query and names the dimension values', async () => {
            const { context, requests, sent } = mockContext({
                content: {
                    siteUrl: 'sc-domain:example.com', startDate: '2026-11-01', endDate: '2026-11-30T00:00:00Z',
                    dimensions: ['query', 'page'], type: 'web', dataState: 'final',
                    filterDimension: 'country', filterOperator: 'equals', filterExpression: 'usa',
                    rowLimit: 10, startRow: 20, outputType: 'array'
                },
                answer: () => ({ data: { rows: [{ keys: ['buy', 'https://example.com/'], clicks: 3, impressions: 40, ctr: 0.075, position: 2.5 }] } })
            });
            await QuerySearchAnalytics.receive(context);
            assert.strictEqual(requests[0].method, 'POST');
            assert.strictEqual(requests[0].url, ORIGIN + '/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query');
            assert.deepStrictEqual(requests[0].data, {
                startDate: '2026-11-01', endDate: '2026-11-30', dimensions: ['query', 'page'], type: 'web', dataState: 'final',
                dimensionFilterGroups: [{ groupType: 'and', filters: [{ dimension: 'country', operator: 'equals', expression: 'usa' }] }],
                rowLimit: 10, startRow: 20
            });
            assert.strictEqual(sent[0].port, 'out');
            assert.strictEqual(sent[0].data.count, 1);
            assert.deepStrictEqual(sent[0].data.result[0], {
                query: 'buy', page: 'https://example.com/', keys: ['buy', 'https://example.com/'], clicks: 3, impressions: 40, ctr: 0.075, position: 2.5
            });
        });

        it('sends an empty list for a report without rows', async () => {
            const { context, sent } = mockContext({
                content: { siteUrl: 'sc-domain:example.com', startDate: '2026-11-01', endDate: '2026-11-02', outputType: 'array' },
                answer: () => ({ data: { responseAggregationType: 'byProperty' } })
            });
            await QuerySearchAnalytics.receive(context);
            assert.deepStrictEqual(sent[0], { data: { result: [], count: 0 }, port: 'out' });
        });

        it('rejects bad input before calling the API', async () => {
            for (const content of [
                { siteUrl: 's', startDate: '2026-11-02', endDate: '2026-11-01' },
                { siteUrl: 's', startDate: '2026-11-01', endDate: '2026-11-02', rowLimit: 25001 },
                { siteUrl: 's', startDate: '2026-11-01', endDate: '2026-11-02', dimensions: 'query,weekday' },
                { siteUrl: 's', startDate: '2026-11-01', endDate: '2026-11-02', filterExpression: 'x' },
                { siteUrl: 's', startDate: '2026-11-01', endDate: '2026-11-02', dimensionFilterGroups: '{"a":1}' }
            ]) {
                const { context, requests } = mockContext({ content });
                await assert.rejects(QuerySearchAnalytics.receive(context), CancelError);
                assert.strictEqual(requests.length, 0);
            }
        });

        it('adds the single filter to the JSON filter groups', () => {
            const { context } = mockContext();
            const { body } = QuerySearchAnalytics.buildQuery(context, {
                startDate: '2026-11-01', endDate: '2026-11-02',
                dimensionFilterGroups: '[{"filters":[{"dimension":"device","expression":"MOBILE"}]}]',
                filterDimension: 'query', filterOperator: 'contains', filterExpression: 'buy'
            });
            assert.strictEqual(body.dimensionFilterGroups.length, 2);
            assert.strictEqual(body.dimensionFilterGroups[1].filters[0].operator, 'contains');
        });
    });

    describe('Sites', () => {

        const SITES = { data: { siteEntry: [
            { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' },
            { siteUrl: 'https://shop.example.org/', permissionLevel: 'siteUnverifiedUser' }
        ] } };

        it('FindSites filters by URL and permission', async () => {
            const { context, requests, sent } = mockContext({ content: { siteUrlContains: 'EXAMPLE.ORG', outputType: 'array' }, answer: () => SITES });
            await FindSites.receive(context);
            assert.strictEqual(requests[0].url, ORIGIN + '/webmasters/v3/sites');
            assert.deepStrictEqual(sent[0].data.result, [SITES.data.siteEntry[1]]);

            const none = mockContext({ content: { permissionLevel: 'siteFullUser', outputType: 'array' }, answer: () => SITES });
            await FindSites.receive(none.context);
            assert.strictEqual(none.sent[0].port, 'notFound');
        });

        it('ListSites maps sites to options and hides errors in the inspector', async () => {
            const { context, sent } = mockContext({ properties: { isSource: true }, answer: () => SITES });
            await ListSites.receive(context);
            assert.deepStrictEqual(ListSites.toSelectArray(sent[0].data)[0], { label: 'sc-domain:example.com', value: 'sc-domain:example.com' });
            const failing = mockContext({ properties: { isSource: true }, answer: () => { throw new Error('401'); } });
            await ListSites.receive(failing.context);
            assert.deepStrictEqual(failing.sent[0].data, { items: [] });
        });

        it('GetSite, AddSite and DeleteSite call the site URL', async () => {
            const get = mockContext({ content: { siteUrl: 'sc-domain:example.com' }, answer: () => ({ data: SITES.data.siteEntry[0] }) });
            await GetSite.receive(get.context);
            assert.strictEqual(get.requests[0].url, ORIGIN + '/webmasters/v3/sites/sc-domain%3Aexample.com');
            assert.deepStrictEqual(get.sent[0].data, SITES.data.siteEntry[0]);

            const add = mockContext({ content: { siteUrl: 'https://shop.example.org/' }, answer: o => ({ data: o.method === 'PUT' ? '' : SITES.data.siteEntry[1] }) });
            await AddSite.receive(add.context);
            assert.deepStrictEqual(add.requests.map(r => r.method), ['PUT', 'GET']);
            assert.strictEqual(add.sent[0].data.permissionLevel, 'siteUnverifiedUser');

            const del = mockContext({ content: { siteUrl: 'https://shop.example.org/' } });
            await DeleteSite.receive(del.context);
            assert.strictEqual(del.requests[0].method, 'DELETE');
            assert.strictEqual(del.requests[0].url, ORIGIN + '/webmasters/v3/sites/https%3A%2F%2Fshop.example.org%2F');
            assert.deepStrictEqual(del.sent[0], { data: {}, port: 'out' });
        });
    });

    describe('Sitemaps', () => {

        const SITEMAP = { path: 'https://example.com/sitemap.xml', type: 'sitemap', lastDownloaded: '2026-12-01T03:02:11.517Z', errors: '0', warnings: '1' };

        it('FindSitemaps lists the sitemaps of an index', async () => {
            const { context, requests, sent } = mockContext({
                content: { siteUrl: 'sc-domain:example.com', sitemapIndex: '/index.xml', outputType: 'first' },
                answer: () => ({ data: { sitemap: [SITEMAP] } })
            });
            await FindSitemaps.receive(context);
            assert.strictEqual(requests[0].url, ORIGIN + '/webmasters/v3/sites/sc-domain%3Aexample.com/sitemaps');
            assert.deepStrictEqual(requests[0].params, { sitemapIndex: 'https://example.com/index.xml' });
            assert.deepStrictEqual(sent[0].data, { ...SITEMAP, index: 0, count: 1 });

            const none = mockContext({ content: { siteUrl: 'sc-domain:example.com', outputType: 'array' }, answer: () => ({ data: {} }) });
            await FindSitemaps.receive(none.context);
            assert.strictEqual(none.sent[0].port, 'notFound');
        });

        it('ListSitemaps returns no options without a site', async () => {
            const { context, requests, sent } = mockContext({ properties: { isSource: true }, content: {} });
            await ListSitemaps.receive(context);
            assert.strictEqual(requests.length, 0);
            assert.deepStrictEqual(sent[0].data, { items: [] });
        });

        it('GetSitemap, SubmitSitemap and DeleteSitemap encode the sitemap URL', async () => {
            const path = '/webmasters/v3/sites/sc-domain%3Aexample.com/sitemaps/https%3A%2F%2Fexample.com%2Fsitemap.xml';

            const get = mockContext({ content: { siteUrl: 'sc-domain:example.com', feedpath: 'https://example.com/sitemap.xml' }, answer: () => ({ data: SITEMAP }) });
            await GetSitemap.receive(get.context);
            assert.strictEqual(get.requests[0].url, ORIGIN + path);
            assert.deepStrictEqual(get.sent[0].data, SITEMAP);

            const submit = mockContext({ content: { siteUrl: 'sc-domain:example.com', feedpath: '/sitemap.xml' } });
            await SubmitSitemap.receive(submit.context);
            assert.strictEqual(submit.requests[0].method, 'PUT');
            assert.strictEqual(submit.requests[0].url, ORIGIN + path);
            assert.deepStrictEqual(submit.sent[0].data, { siteUrl: 'sc-domain:example.com', path: 'https://example.com/sitemap.xml' });

            const del = mockContext({ content: { siteUrl: 'sc-domain:example.com', feedpath: 'https://example.com/sitemap.xml' } });
            await DeleteSitemap.receive(del.context);
            assert.strictEqual(del.requests[0].method, 'DELETE');
            assert.strictEqual(del.requests[0].url, ORIGIN + path);
        });
    });

    describe('InspectUrl', () => {

        it('posts the inspection and sends the result', async () => {
            const result = { inspectionResultLink: 'https://search.google.com/x', indexStatusResult: { verdict: 'PASS' } };
            const { context, requests, sent } = mockContext({
                content: { siteUrl: 'sc-domain:example.com', inspectionUrl: 'https://example.com/a', languageCode: 'en-US' },
                answer: () => ({ data: { inspectionResult: result } })
            });
            await InspectUrl.receive(context);
            assert.strictEqual(requests[0].url, ORIGIN + '/v1/urlInspection/index:inspect');
            assert.deepStrictEqual(requests[0].data, { inspectionUrl: 'https://example.com/a', siteUrl: 'sc-domain:example.com', languageCode: 'en-US' });
            assert.deepStrictEqual(sent[0].data, result);
        });
    });

    describe('MakeApiCall', () => {

        it('sends the call with the credential and returns status, headers and body', async () => {
            const { context, requests, sent } = mockContext({
                content: { url: '/webmasters/v3/sites', method: 'GET', headers: '{"Accept":"application/json","Authorization":"x"}', parameters: '{"a":"1"}' },
                answer: () => ({ status: 200, headers: { 'content-type': 'application/json' }, data: { siteEntry: [] } })
            });
            await MakeApiCall.receive(context);
            assert.strictEqual(requests[0].url, ORIGIN + '/webmasters/v3/sites');
            assert.strictEqual(requests[0].headers.Authorization, 'Bearer token');
            assert.strictEqual(requests[0].headers.Accept, 'application/json');
            assert.deepStrictEqual(requests[0].params, { a: '1' });
            assert.deepStrictEqual(sent[0].data, { statusCode: 200, headers: { 'content-type': 'application/json' }, body: { siteEntry: [] } });
        });

        it('refuses a foreign host', async () => {
            const { context, requests } = mockContext({ content: { url: 'https://attacker.example/x', method: 'GET' } });
            await assert.rejects(MakeApiCall.receive(context), CancelError);
            assert.strictEqual(requests.length, 0);
        });
    });

    describe('NewSite', () => {

        it('stores a baseline, then fires only for new sites', async () => {
            let entries = [{ siteUrl: 'a', permissionLevel: 'siteOwner' }];
            const answer = () => ({ data: { siteEntry: entries } });

            const first = mockContext({ answer });
            await NewSite.tick(first.context);
            assert.strictEqual(first.sent.length, 0);
            assert.deepStrictEqual(first.saved[0], { known: ['a'] });

            entries = [...entries, { siteUrl: 'b', permissionLevel: 'siteUnverifiedUser' }];
            const second = mockContext({ answer, state: first.saved[0] });
            await NewSite.tick(second.context);
            assert.deepStrictEqual(second.sent, [{ data: entries[1], port: 'out' }]);
            assert.deepStrictEqual(second.saved[0], { known: ['a', 'b'] });
        });

        it('does not overwrite the state with an empty answer', async () => {
            const { context, sent, saved } = mockContext({ answer: () => ({ data: {} }), state: { known: ['a'] } });
            await NewSite.tick(context);
            assert.strictEqual(sent.length, 0);
            assert.strictEqual(saved.length, 0);
        });

        it('test() sends a site or explains the missing data', async () => {
            const { context, sent } = mockContext({ answer: () => ({ data: { siteEntry: [{ siteUrl: 'a', permissionLevel: 'siteOwner' }] } }) });
            await NewSite.test(context);
            assert.strictEqual(sent[0].data.siteUrl, 'a');
            const empty = mockContext({ answer: () => ({ data: {} }) });
            await assert.rejects(NewSite.test(empty.context), CancelError);
        });
    });

    describe('SitemapProcessed', () => {

        it('fires when a sitemap is downloaded again or gets more errors', async () => {
            let sitemaps = [
                { path: 'https://example.com/a.xml', lastDownloaded: '2026-12-01T00:00:00Z', errors: '0', warnings: '0' },
                { path: 'https://example.com/b.xml', lastDownloaded: '2026-12-01T00:00:00Z', errors: '0', warnings: '0' },
                { path: 'https://example.com/c.xml', isPending: true }
            ];
            const answer = () => ({ data: { sitemap: sitemaps } });
            const properties = { siteUrl: 'sc-domain:example.com' };

            const first = mockContext({ answer, properties });
            await SitemapProcessed.tick(first.context);
            assert.strictEqual(first.sent.length, 0);

            sitemaps = [
                { ...sitemaps[0], lastDownloaded: '2026-12-03T00:00:00Z' },
                { ...sitemaps[1], errors: '2' },
                { path: 'https://example.com/c.xml', isPending: true }
            ];
            const second = mockContext({ answer, properties, state: first.saved[0] });
            await SitemapProcessed.tick(second.context);
            assert.deepStrictEqual(second.sent.map(s => s.data.path), ['https://example.com/a.xml', 'https://example.com/b.xml']);

            const third = mockContext({ answer, properties, state: second.saved[0] });
            await SitemapProcessed.tick(third.context);
            assert.strictEqual(third.sent.length, 0);
        });

        it('fires for a sitemap submitted after the baseline once it is downloaded', () => {
            const pending = { lastDownloaded: null, errors: 0, warnings: 0 };
            assert.strictEqual(SitemapProcessed.isProcessed(undefined, pending), false);
            const downloaded = { lastDownloaded: '2026-12-01T00:00:00Z', errors: 0, warnings: 0 };
            assert.strictEqual(SitemapProcessed.isProcessed(undefined, downloaded), true);
            const before = { lastDownloaded: 'x', errors: 2, warnings: 0 };
            assert.strictEqual(SitemapProcessed.isProcessed(before, { lastDownloaded: 'x', errors: 1, warnings: 0 }), false);
        });

        it('test() sends the most recently downloaded sitemap', async () => {
            const { context, sent } = mockContext({
                properties: { siteUrl: 'sc-domain:example.com' },
                answer: () => ({ data: { sitemap: [
                    { path: 'old', lastDownloaded: '2026-11-01T00:00:00Z' },
                    { path: 'new', lastDownloaded: '2026-12-01T00:00:00Z' },
                    { path: 'pending', isPending: true }
                ] } })
            });
            await SitemapProcessed.test(context);
            assert.strictEqual(sent[0].data.path, 'new');
        });
    });
});
