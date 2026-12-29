'use strict';

const path = require('path');
const assert = require('assert');

const auth = require(path.join(__dirname, '../../src/appmixer/unkey/auth.js'));

describe('unkey auth', () => {

    const ROOT_KEY = 'unkey_3ZfakeRootKeyValue1234567890abcdWXYZ';

    function collectStrings(value, out = []) {
        if (typeof value === 'string') {
            out.push(value);
        } else if (value && typeof value === 'object') {
            Object.keys(value).forEach(k => {
                out.push(k);
                collectStrings(value[k], out);
            });
        }
        return out;
    }

    it('requestProfileInfo does not contain the root key', async () => {
        const profile = await auth.definition.requestProfileInfo({ apiKey: ROOT_KEY });
        const strings = collectStrings(profile);
        strings.forEach(s => {
            assert.ok(!s.includes(ROOT_KEY), `profileInfo contains the full root key: ${s}`);
        });
        assert.strictEqual(profile.apiKey, undefined);
        assert.deepStrictEqual(Object.keys(profile), ['name']);
    });

    it('keeps the current account name format', async () => {
        const profile = await auth.definition.requestProfileInfo({ apiKey: ROOT_KEY });
        assert.strictEqual(auth.definition.accountNameFromProfileInfo, 'name');
        assert.strictEqual(profile.name, 'unkey_***WXYZ');
    });

    it('does not call the API', async () => {
        let called = false;
        await auth.definition.requestProfileInfo({
            apiKey: ROOT_KEY,
            httpRequest: async () => { called = true; }
        });
        assert.strictEqual(called, false);
    });
});
