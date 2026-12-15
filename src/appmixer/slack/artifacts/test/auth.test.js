/* eslint-disable camelcase */
'use strict';

const assert = require('assert');
const sinon = require('sinon');

const authModule = require('../../auth.js');

class InvalidTokenError extends Error {}

const ok = data => ({ data: { ok: true, ...data } });
const fail = error => ({ data: { ok: false, error } });

describe('slack auth.js', () => {

    describe('requestProfileInfo', () => {

        it('builds the account name from auth.test of the access token', async () => {

            const auth = authModule.definition();
            const httpRequest = sinon.stub().resolves(ok({ user_id: 'U123', team: 'Acme' }));

            const profile = await auth.requestProfileInfo({ httpRequest, accessToken: 'xoxp-user' });

            assert.strictEqual(profile.id, 'U123 - Acme');
            assert.strictEqual(httpRequest.callCount, 1);
            assert.strictEqual(httpRequest.getCall(0).args[0].url, 'https://slack.com/api/auth.test');
            assert.strictEqual(httpRequest.getCall(0).args[0].headers.Authorization, 'Bearer xoxp-user');
        });

        it('keeps the bot token of its own token exchange', async () => {

            const auth = authModule.definition();
            const httpRequest = sinon.stub();
            httpRequest.onCall(0).resolves({ data: {
                ok: true,
                token_type: 'bot',
                access_token: 'xoxb-bot',
                authed_user: { id: 'U123', access_token: 'xoxp-user' },
                team: { name: 'Acme' }
            } });
            httpRequest.onCall(1).resolves(ok({ user_id: 'U123', team: 'Acme' }));

            const tokens = await auth.requestAccessToken({
                httpRequest, authorizationCode: 'code', callbackUrl: 'https://cb', clientId: 'id', clientSecret: 'secret'
            });
            const profile = await auth.requestProfileInfo({ httpRequest, accessToken: tokens.accessToken });

            assert.strictEqual(tokens.accessToken, 'xoxp-user');
            assert.strictEqual(profile.botToken, 'xoxb-bot');
        });

        it('fails when auth.test rejects the access token', async () => {

            const auth = authModule.definition();
            const httpRequest = sinon.stub().resolves(fail('invalid_auth'));

            await assert.rejects(auth.requestProfileInfo({ httpRequest, accessToken: 'xoxp-bad' }), /invalid_auth/);
        });
    });

    describe('validateAccessToken', () => {

        const createContext = (scope, profileInfo, config = {}) => ({
            httpRequest: sinon.stub(),
            accessToken: 'xoxp-user',
            scope,
            profileInfo,
            config,
            InvalidTokenError
        });

        it('tests only the user token when there is no bot scope', async () => {

            const context = createContext(['channels:history'], { id: 'U1 - Acme', botToken: null });
            context.httpRequest.resolves(ok());

            await authModule.definition().validateAccessToken(context);

            assert.strictEqual(context.httpRequest.callCount, 1);
            assert.strictEqual(context.httpRequest.getCall(0).args[0].headers.Authorization, 'Bearer xoxp-user');
        });

        it('tests the bot token as well when the token has a bot scope', async () => {

            const context = createContext(['chat:write', 'channels:read'], { id: 'U1 - Acme', botToken: 'xoxb-bot' });
            context.httpRequest.resolves(ok());

            await authModule.definition().validateAccessToken(context);

            assert.strictEqual(context.httpRequest.callCount, 2);
            assert.strictEqual(context.httpRequest.getCall(1).args[0].headers.Authorization, 'Bearer xoxb-bot');
        });

        it('fails with InvalidTokenError when a bot scope has no bot token', async () => {

            const context = createContext('chat:write,channels:read', { id: 'U1 - Acme', botToken: null });
            context.httpRequest.resolves(ok());

            await assert.rejects(
                authModule.definition().validateAccessToken(context),
                err => err instanceof InvalidTokenError && /Reconnect the account/.test(err.message)
            );
        });

        it('fails with InvalidTokenError when the bot token is revoked', async () => {

            const context = createContext(['app_mentions:read'], { id: 'U1 - Acme', botToken: 'xoxb-old' });
            context.httpRequest.onCall(0).resolves(ok());
            context.httpRequest.onCall(1).resolves(fail('token_revoked'));

            await assert.rejects(
                authModule.definition().validateAccessToken(context),
                err => err instanceof InvalidTokenError && err.message === 'token_revoked'
            );
        });

        it('does not require a bot token when the Authentication Hub sends bot messages', async () => {

            const context = createContext(['chat:write'], { id: 'U1 - Acme' }, { usesAuthHub: true });
            context.httpRequest.resolves(ok());

            await authModule.definition().validateAccessToken(context);

            assert.strictEqual(context.httpRequest.callCount, 1);
        });

        it('fails with InvalidTokenError when the user token is revoked', async () => {

            const context = createContext(['chat:write'], { id: 'U1 - Acme', botToken: 'xoxb-bot' });
            context.httpRequest.resolves(fail('token_revoked'));

            await assert.rejects(
                authModule.definition().validateAccessToken(context),
                err => err instanceof InvalidTokenError
            );
            assert.strictEqual(context.httpRequest.callCount, 1);
        });
    });
});
