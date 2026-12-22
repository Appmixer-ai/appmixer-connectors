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
        token_type: 'access'
    };

    function makeContext() {
        return {
            accessToken: 'CJT-secret-access-token',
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

        const req = context.httpRequest.firstCall.args[0];
        assert.strictEqual(req.method, 'GET');
        assert.strictEqual(req.url, 'https://api.hubapi.com/oauth/v1/access-tokens/CJT-secret-access-token');
        assert.strictEqual(req.headers.Authorization, 'Bearer CJT-secret-access-token');
    });
});
