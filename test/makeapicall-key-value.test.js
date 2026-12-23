'use strict';

// Every MakeApiCall sends the Request Headers and Query Parameters set in the Designer.
//
// The Designer's key-value field stores its rows as the JSON string of an object
// ('{"X-Kv-Test":"header-value"}', appmixer-fe inspector-field-input-key-value.vue).
// Until 2026-10 most MakeApiCall components accepted only an array of {key, value}
// rows and silently dropped that string — Freshdesk #9751 (Xero) found it.

const assert = require('assert');
const path = require('path');
const glob = require('glob');
const sinon = require('sinon');
const { createMockContext } = require('./utils');

const ROOT = path.join(__dirname, '..');
const components = glob.sync('src/**/MakeApiCall/MakeApiCall.js', { cwd: ROOT }).sort();

// Inputs a few components require on top of url/method; harmless for the rest.
const EXTRA_INPUTS = { baseUrl: 'https://kv-test.example.com', tenantId: 'kv-test-tenant', companyId: 'kv-test' };

// Account data a few components read before the call (DocuSign base URI, Jira cloud id, SuperOffice tenant).
const PROFILE_INFO = {
    accounts: [{ base_uri: 'https://kv-test.example.com', account_id: 'kv-test', is_default: true }],
    apiUrl: 'https://api.atlassian.com/ex/jira/kv-test',
    region: 'us',
    accountURL: 'https://kv-test.example.com',
    tenantId: 'Cust12345'
};

// Account profile fields a connector validates before any request, keyed by the connector directory.
const PROFILE_OVERRIDES = {
    // lib.js accepts only a UUID cloud id (auth.js requestProfileInfo) before it becomes part of the
    // https://api.atlassian.com/ex/confluence/{cloudId} URL the token is sent to.
    confluence: { cloudId: '00000000-0000-4000-8000-00000000c0de' }
};

// SuperOffice asks its state endpoint where the tenant's API lives and sends the token only there.
const SUPEROFFICE_STATE = { IsRunning: true, Api: 'https://online.superoffice.com/Cust12345/api' };

// Service config of the components that validate it instead of taking any placeholder.
const CONFIG = {
    'src/appmixer/superoffice/core/MakeApiCall/MakeApiCall.js': { environment: 'online' },
    // DATEV refuses any environment other than "sandbox" or "production".
    'src/appmixer/datev/core/MakeApiCall/MakeApiCall.js': { environment: 'sandbox' },
    // Visma HR refuses an account whose tenant is not in tenantKeys with its connection key
    // (lib.js assertTenantEntitled); the account side is in AUTH_OVERRIDES.vismahrm.
    'src/appmixer/vismahrm/core/MakeApiCall/MakeApiCall.js': {
        clientId: 'kv-test',
        clientSecret: 'kv-test',
        tenantKeys: JSON.stringify({ 'kv-test-tenant': 'kv-test-connection-key' })
    }
};

// Account fields a connector validates before any request (it refuses to send the
// token anywhere else), keyed by the connector directory (src/appmixer/<connector>).
const AUTH_OVERRIDES = {
    // lib.js accepts only a Freshservice account name ("acme" for acme.freshservice.com).
    freshservice: { domain: 'kv-test' },
    // lib.js accepts only a *.workday.com / *.myworkday.com hostname.
    workday: { host: 'kv-test.workday.com' },
    // The site is the content URL of a Tableau site ("mysite"), not a host: lib.js accepts letters,
    // digits, "-" and "_" only. Its name ends with "Url", so the host shapes would be put in it.
    tableau: { siteContentUrl: 'kv-test' },
    // Qlik Sense accepts only a *.qlikcloud.com / *.qlikcloudgov.com tenant hostname.
    qliksense: { tenant: 'kv-test.eu.qlikcloud.com' },
    // lib.js accepts only a plain subdomain ("acme" for https://acme.gorgias.com); the placeholder
    // above would read 'subdomain' as a URL because the name ends in "domain".
    gorgias: { subdomain: 'kv-test' },
    // lib.js accepts only an Okta org hostname (*.okta.com, *.oktapreview.com, …) and sends the
    // API token nowhere else.
    okta: { domain: 'kv-test.okta.com' },
    // Environment is a select (production | staging); lib.js refuses any other value, so the
    // token placeholder would never reach a request.
    channex: { environment: 'production' },
    // The Environment select picks one of Worldline's hosts (lib.js refuses anything else), so the
    // placeholder token is not a valid value.
    worldline: { environment: 'test' },
    // lib.js accepts only the region keys 'us' (api.contentful.com) and 'eu' (api.eu.contentful.com).
    contentful: { region: 'us' },
    // The Region select picks one of Clockify's fixed hosts (lib.js refuses any other key).
    clockify: { region: 'global' },
    // The Application ID becomes the API host ({appId}.algolia.net); lib.js accepts letters and
    // digits only, so the "kv-test" placeholder (with a dash) is refused before any request.
    algolia: { applicationId: 'KVTEST1' },
    // Region is a select (us | eu | ap) that picks the Cloudinary data center; lib.js refuses any
    // other value so the API secret is never sent elsewhere.
    cloudinary: { region: 'us' },
    // The account must hold the connection key of its tenant (at least 16 characters), as set in the
    // tenantKeys of the service configuration (CONFIG above).
    vismahrm: { tenantId: 'kv-test-tenant', connectionKey: 'kv-test-connection-key' }
};

// API Endpoint Path of the connectors that accept only a path on their own APIs, keyed by the
// connector directory. DATEV pins the path to an API name (/accounting-clients/...) because it sends
// the token to <api name>.api.datev.de.
const URL_OVERRIDES = {
    datev: '/accounting-clients/v2/kv-test'
};

// Tableau signs in first (POST /auth/signin) and sends the session token, not the account fields.
const TABLEAU_SIGNIN = { status: 200, data: { credentials: { token: 'kv-test-token', site: { id: 'kv-test-site' }, user: { id: 'kv-test-user' } } } };

// Personio exchanges the Client ID and Secret for an access token first (POST /v2/auth/token).
const PERSONIO_TOKEN = { status: 200, data: { access_token: 'kv-test-token', token_type: 'Bearer', expires_in: 86400 } };

// Visma HR exchanges the app's client credentials and the tenant for an access token first (Visma Connect).
const VISMA_CONNECT_TOKEN = { status: 200, data: { access_token: 'kv-test-token', token_type: 'Bearer', expires_in: 3600 } };

// What a *Url/*Uri/*Domain account field holds differs by connector: a full URL, a bare hostname
// ("acme.example.com") or just the account name ("acme" for acme.freshservice.com). A connector
// that validates the field before sending the token rejects the other shapes, so the test tries
// them in turn and needs no entry per connector. AUTH_OVERRIDES is only for a field that must
// name the vendor's own host.
const HOST_SHAPES = ['https://kv-test.example.com', 'kv-test.example.com', 'kv-test'];

// Any auth or config field reads as a placeholder: a host for *Url/*Uri/*Domain fields, a token otherwise.
const createAuth = (overrides = {}, hostShape = HOST_SHAPES[0]) => new Proxy({}, {
    get: (target, prop) => {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'profileInfo') return PROFILE_INFO;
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

    // One call of the component with the given shape of host-like account fields. Returns the
    // request that carried the test header (if any), all requests, and the error the component threw.
    const callWith = async (file, hostShape) => {

        const component = require(path.join(ROOT, file));
        const connector = file.split('/')[2];
        const auth = createAuth(AUTH_OVERRIDES[connector], hostShape);
        const context = createMockContext();
        context.auth = auth;
        context.config = CONFIG[file] || auth;
        context.profileInfo = { ...context.profileInfo, ...PROFILE_INFO, ...PROFILE_OVERRIDES[connector] };
        context.httpRequest.resolves({
            status: 200,
            statusCode: 200,
            headers: { 'content-type': 'application/json' },
            data: {}
        });
        context.httpRequest
            .withArgs(sinon.match({ url: sinon.match(/\/api\/state\/Cust12345$/) }))
            .resolves({ status: 200, data: SUPEROFFICE_STATE });
        context.httpRequest
            .withArgs(sinon.match({ method: 'POST', url: sinon.match(/\/api\/[\d.]+\/auth\/signin$/) }))
            .resolves(TABLEAU_SIGNIN);
        context.httpRequest
            .withArgs(sinon.match({ method: 'POST', url: 'https://api.personio.de/v2/auth/token' }))
            .resolves(PERSONIO_TOKEN);
        context.httpRequest
            .withArgs(sinon.match({ method: 'POST', url: 'https://connect.visma.com/connect/token' }))
            .resolves(VISMA_CONNECT_TOKEN);
        context.messages = {
            in: {
                content: {
                    ...EXTRA_INPUTS,
                    url: URL_OVERRIDES[connector] || '/kv-test',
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
