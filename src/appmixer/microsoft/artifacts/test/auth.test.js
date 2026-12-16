'use strict';

const assert = require('assert');
const sinon = require('sinon');

const auth = require('../../auth');

const { definition } = auth;

const TENANT_ID = '11111111-2222-3333-4444-555555555555';

const makeContext = (overrides = {}) => {
    return {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        callbackUrl: 'https://api.example.com/auth/microsoft/callback',
        ticket: 'ticket',
        scope: ['offline_access', 'user.read'],
        authorizationCode: 'auth-code',
        refreshToken: 'refresh-token',
        config: {},
        httpRequest: sinon.stub().resolves({
            data: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 }
        }),
        ...overrides
    };
};

const tokenUrl = (context) => context.httpRequest.firstCall.args[0].url;

describe('microsoft auth.js tenant', () => {

    describe('tenantId preset in the connector configuration', () => {

        it('pre() asks nothing, even with microsoftTenant enabled', () => {
            assert.strictEqual(definition.pre(makeContext({ config: { tenantId: TENANT_ID } })), undefined);
            const context = makeContext({ config: { tenantId: TENANT_ID, microsoftTenant: true } });
            assert.strictEqual(definition.pre(context), undefined);
        });

        it('authUrl uses the preset tenant', () => {
            const url = definition.authUrl(makeContext({ config: { tenantId: TENANT_ID, microsoftTenant: 'true' } }));
            assert.ok(url.startsWith(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/authorize?`), url);
        });

        it('requestAccessToken uses the preset tenant', async () => {
            const context = makeContext({ config: { tenantId: ` ${TENANT_ID} ` } });
            const result = await definition.requestAccessToken(context);
            assert.strictEqual(tokenUrl(context), `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`);
            assert.strictEqual(result.accessToken, 'at');
            assert.strictEqual(result.refreshToken, 'rt');
        });

        it('refreshAccessToken uses the preset tenant', async () => {
            const context = makeContext({ config: { tenantId: TENANT_ID } });
            await definition.refreshAccessToken(context);
            assert.strictEqual(tokenUrl(context), `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`);
        });

        it('refreshAccessToken keeps the tenant stored on an existing account', async () => {
            const context = makeContext({ config: { tenantId: TENANT_ID }, microsoftTenant: 'contoso.onmicrosoft.com' });
            await definition.refreshAccessToken(context);
            assert.strictEqual(tokenUrl(context), 'https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token');
        });

        it('an empty tenantId is ignored', async () => {
            const context = makeContext({ config: { tenantId: '  ' } });
            assert.strictEqual(definition.pre(context), undefined);
            assert.ok(definition.authUrl(context).startsWith('https://login.microsoftonline.com/common/'));
            await definition.refreshAccessToken(context);
            assert.strictEqual(tokenUrl(context), 'https://login.microsoftonline.com/common/oauth2/v2.0/token');
        });
    });

    describe('microsoftTenant enabled, no tenantId (user enters the tenant)', () => {

        it('pre() asks for the tenant', () => {
            const fields = definition.pre(makeContext({ config: { microsoftTenant: true } }));
            assert.ok(fields.microsoftTenant);
            assert.strictEqual(fields.microsoftTenant.type, 'text');
        });

        it('authUrl uses the value from the form', () => {
            const url = definition.authUrl(makeContext({ config: { microsoftTenant: 'TRUE' } }));
            assert.ok(url.startsWith('https://login.microsoftonline.com/{{microsoftTenant}}/oauth2/v2.0/authorize?'), url);
        });

        it('token and refresh use the tenant from the form', async () => {
            const context = makeContext({ config: { microsoftTenant: true }, microsoftTenant: 'organizations' });
            await definition.requestAccessToken(context);
            assert.strictEqual(tokenUrl(context), 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token');

            const refreshContext = makeContext({ config: { microsoftTenant: true }, microsoftTenant: 'organizations' });
            await definition.refreshAccessToken(refreshContext);
            assert.strictEqual(tokenUrl(refreshContext), 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token');
        });
    });

    describe('no tenant configuration', () => {

        it('uses common', async () => {
            const context = makeContext();
            assert.strictEqual(definition.pre(context), undefined);
            assert.ok(definition.authUrl(context).startsWith('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?'));
            await definition.requestAccessToken(context);
            assert.strictEqual(tokenUrl(context), 'https://login.microsoftonline.com/common/oauth2/v2.0/token');
        });
    });
});
