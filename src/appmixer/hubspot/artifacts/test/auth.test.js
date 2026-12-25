'use strict';

const assert = require('assert');
const sinon = require('sinon');
const auth = require('../../auth.js');

describe('hubspot auth.js requestProfileInfo', () => {

    const tokenInfo = {
        token: 'CJT-secret-access-token',
        signed_access_token: { expiresAt: 1, scopes: 'x', hubId: 123, signature: 'sig' },
        user: 'user@example.com',
        user_id: 42,
        hub_id: 123456,
        hub_domain: 'example.hubspot.com',
        app_id: 7,
        scopes: ['oauth'],
        expires_in: 1800,
        active: true,
        client_id: 'client-id',
        token_use: 'access_token',
        token_type: 'Bearer'
    };

    function makeContext() {
        return {
            accessToken: 'CJT-secret-access-token',
            clientId: 'client-id',
            clientSecret: 'client-secret',
            httpRequest: sinon.stub().resolves({ data: tokenInfo })
        };
    }

    it('does not keep the access token in the profile', async () => {

        const profile = await auth.definition.requestProfileInfo(makeContext());

        assert.strictEqual(profile.token, undefined);
        assert.strictEqual(profile.signed_access_token, undefined);
        assert.ok(!JSON.stringify(profile).includes('CJT-secret-access-token'));
    });

    it('keeps the account name and the portal ID', async () => {

        const context = makeContext();
        const profile = await auth.definition.requestProfileInfo(context);

        assert.deepStrictEqual(profile, {
            user: 'user@example.com',
            user_id: 42,
            hub_id: 123456,
            hub_domain: 'example.hubspot.com',
            app_id: 7
        });
        assert.strictEqual(profile[auth.definition.accountNameFromProfileInfo], 'user@example.com');

    });

    it('introspects the token with the 2026-03 endpoint, the token in the form body', async () => {

        const context = makeContext();
        await auth.definition.requestProfileInfo(context);

        const req = context.httpRequest.firstCall.args[0];
        assert.strictEqual(req.method, 'POST');
        assert.strictEqual(req.url, 'https://api.hubapi.com/oauth/2026-03/token/introspect');
        assert.strictEqual(req.headers['Content-Type'], 'application/x-www-form-urlencoded');
        assert.deepStrictEqual(Object.fromEntries(new URLSearchParams(req.data)), {
            client_id: 'client-id',
            client_secret: 'client-secret',
            token: 'CJT-secret-access-token',
            token_type_hint: 'access_token'
        });
    });

    it('fails when HubSpot reports the token as inactive', async () => {

        const context = makeContext();
        context.httpRequest.resolves({ data: { active: false } });

        await assert.rejects(() => auth.definition.requestProfileInfo(context), /inactive/);
    });
});

describe('hubspot auth.js token endpoints', () => {

    it('uses the 2026-03 OAuth endpoints, no OAuth v1', () => {

        assert.strictEqual(auth.definition.requestAccessToken, 'https://api.hubapi.com/oauth/2026-03/token');
        assert.strictEqual(auth.definition.refreshAccessToken, 'https://api.hubapi.com/oauth/2026-03/token');
    });
});
