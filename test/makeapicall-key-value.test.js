'use strict';

// Every MakeApiCall sends the Request Headers and Query Parameters set in the Designer.
//
// The Designer's key-value field stores its rows as the JSON string of an object
// ('{"X-Kv-Test":"header-value"}', appmixer-fe inspector-field-input-key-value.vue).
// Until 2026-10 most MakeApiCall components accepted only an array of {key, value}
// rows and silently dropped that string — Freshdesk #9751 (Xero) found it.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const glob = require('glob');
const sinon = require('sinon');
const { createMockContext } = require('./utils');

const ROOT = path.join(__dirname, '..');
const components = glob.sync('src/**/MakeApiCall/MakeApiCall.js', { cwd: ROOT }).sort();

// Inputs a few components require on top of url/method; harmless for the rest.
const EXTRA_INPUTS = { baseUrl: 'https://kv-test.example.com', tenantId: 'kv-test-tenant', companyId: 'kv-test' };

// Account data a few components read before the call (DocuSign base URI, Jira cloud id).
const PROFILE_INFO = {
    accounts: [{ base_uri: 'https://kv-test.example.com', account_id: 'kv-test', is_default: true }],
    apiUrl: 'https://api.atlassian.com/ex/jira/kv-test',
    region: 'us',
    accountURL: 'https://kv-test.example.com'
};

// A connector that needs more than the placeholders below has its own file, so that two new
// connectors never edit the same lines: test/makeapicall/<connector>.js, named after the directory
// src/appmixer/<connector>. All keys are optional:
//   auth        - account fields the connector validates before it sends the token
//   config      - the service configuration, instead of any placeholder
//   profileInfo - account data the component reads before the call
//   url         - the API Endpoint Path, when only a path of its own APIs is accepted
//   responses   - [{ method, url, response }] answers to the requests made before the call
//                 (a token exchange, a sign-in); url is a string or a RegExp
const FIXTURES = path.join(__dirname, 'makeapicall');
const fixtures = Object.fromEntries(fs.readdirSync(FIXTURES)
    .filter(file => file.endsWith('.js'))
    .map(file => [path.basename(file, '.js'), require(path.join(FIXTURES, file))]));

// What a *Url/*Uri/*Domain account field holds differs by connector: a full URL, a bare hostname
// ("acme.example.com") or just the account name ("acme" for acme.freshservice.com). A connector
// that validates the field before sending the token rejects the other shapes, so the test tries
// them in turn and needs no file per connector. `auth` of a fixture is only for a field that must
// name the vendor's own host.
const HOST_SHAPES = ['https://kv-test.example.com', 'kv-test.example.com', 'kv-test'];

// Any auth or config field reads as a placeholder: a host for *Url/*Uri/*Domain fields, a token otherwise.
const createAuth = (overrides = {}, hostShape = HOST_SHAPES[0], profileInfo = PROFILE_INFO) => new Proxy({}, {
    get: (target, prop) => {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'profileInfo') return profileInfo;
        if (Object.prototype.hasOwnProperty.call(overrides, prop)) return overrides[prop];
        // An Azure resource endpoint: ai.foundry refuses a host outside the Azure OpenAI domains.
        if (prop === 'endpoint') return 'https://kv-test.openai.azure.com';
        return /(url|uri|domain)$/i.test(prop) ? hostShape : 'kv-test';
    }
});

const findHeader = (headers, name) => Object.entries(headers || {})
    .find(([key]) => key.toLowerCase() === name.toLowerCase());

describe('MakeApiCall: Request Headers and Query Parameters from the Designer', function() {

    this.timeout(10000);

    it('finds the MakeApiCall components', () => {
        assert(components.length > 150, `only ${components.length} found`);
    });

    it('every file of test/makeapicall belongs to a connector with a MakeApiCall', () => {
        const connectors = new Set(components.map(file => file.split('/')[2]));
        assert.deepStrictEqual(Object.keys(fixtures).filter(name => !connectors.has(name)), []);
    });

    // One call of the component with the given shape of host-like account fields. Returns the
    // request that carried the test header (if any), all requests, and the error the component threw.
    const callWith = async (file, hostShape) => {

        const component = require(path.join(ROOT, file));
        const connector = file.split('/')[2];
        const fixture = fixtures[connector] || {};
        const profileInfo = { ...PROFILE_INFO, ...fixture.profileInfo };
        const auth = createAuth(fixture.auth, hostShape, profileInfo);
        const context = createMockContext();
        context.auth = auth;
        context.config = fixture.config || auth;
        context.profileInfo = { ...context.profileInfo, ...profileInfo };
        context.httpRequest.resolves({
            status: 200,
            statusCode: 200,
            headers: { 'content-type': 'application/json' },
            data: {}
        });
        for (const { method, url, response } of fixture.responses || []) {
            const options = { url: url instanceof RegExp ? sinon.match(url) : url };
            if (method) options.method = method;
            context.httpRequest.withArgs(sinon.match(options)).resolves(response);
        }
        context.messages = {
            in: {
                content: {
                    ...EXTRA_INPUTS,
                    url: fixture.url || '/kv-test',
                    method: 'GET',
                    headers: JSON.stringify({ 'X-Kv-Test': 'header-value' }),
                    parameters: JSON.stringify({ kvtest: 'param-value' })
                }
            }
        };

        let error = null;
        try {
            await component.receive(context);
        } catch (err) {
            error = err;
        }

        const requests = context.httpRequest.getCalls().map(call => call.args[0]);
        const request = requests.find(options => findHeader(options.headers, 'X-Kv-Test'));
        return { request, requests, error };
    };

    components.forEach(file => {

        it(path.dirname(file).replace(/^src\//, ''), async () => {

            // The first shape whose call sends the header counts; when none does, the failure
            // reported is the one of the first shape (the placeholder every connector got before).
            let first = null;
            let result = null;
            for (const hostShape of HOST_SHAPES) {
                result = await callWith(file, hostShape);
                first = first || result;
                if (result.request && !result.error) break;
            }
            if (!result.request || result.error) {
                result = first;
            }
            if (result.error) throw result.error;

            const { request, requests } = result;
            assert(request, `no request carried the X-Kv-Test header (${requests.length} request(s))`);
            assert.strictEqual(findHeader(request.headers, 'X-Kv-Test')[1], 'header-value');

            const params = request.params || {};
            const inUrl = /[?&]kvtest=param-value(&|$)/.test(request.url || '');
            assert(params.kvtest === 'param-value' || inUrl, 'the kvtest query parameter was not sent');
        });
    });
});
