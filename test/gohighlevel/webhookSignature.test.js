'use strict';

const assert = require('assert');
const crypto = require('crypto');
const path = require('path');

const lib = require(path.join(__dirname, '../../src/appmixer/gohighlevel/lib.js'));

const NEW_KEY_BASE64 = 'MCowBQYDK2VwAyEAzhX2Zu2n99HuGVhwjXS13e9gkypdaI/p6YN8XLpFLOY=';
const OLD_KEY_BASE64 = 'MCowBQYDK2VwAyEAi2HR1srL4o18O8BRa7gVJY7G7bupbN3H9AwJrHCDiOg=';

const pem = key => key.export({ type: 'spki', format: 'pem' }).toString();
const sign = (body, privateKey) => crypto.sign(null, Buffer.from(body, 'utf8'), privateKey).toString('base64');

describe('appmixer.gohighlevel verifyWebhookSignature', function() {

    const body = JSON.stringify({ type: 'ContactCreate', locationId: 'loc1', id: 'c1' });
    const newPair = crypto.generateKeyPairSync('ed25519');
    const oldPair = crypto.generateKeyPairSync('ed25519');
    // Same order as the connector: new key first, then the current (old) key.
    const keys = [pem(newPair.publicKey), pem(oldPair.publicKey)];

    it('lists the new HighLevel key first and the current key second, both Ed25519', () => {
        assert.strictEqual(lib.WEBHOOK_PUBLIC_KEYS.length, 2);
        assert.ok(lib.WEBHOOK_PUBLIC_KEYS[0].includes(NEW_KEY_BASE64));
        assert.ok(lib.WEBHOOK_PUBLIC_KEYS[1].includes(OLD_KEY_BASE64));
        lib.WEBHOOK_PUBLIC_KEYS.forEach(key => {
            assert.strictEqual(crypto.createPublicKey(key).asymmetricKeyType, 'ed25519');
        });
    });

    it('accepts a payload signed with the new key', () => {
        const signature = sign(body, newPair.privateKey);
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: body, signature, publicKeys: keys }), true);
    });

    it('accepts a payload signed with the old key (before the rotation)', () => {
        const signature = sign(body, oldPair.privateKey);
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: body, signature, publicKeys: keys }), true);
    });

    it('accepts a Buffer body', () => {
        const signature = sign(body, newPair.privateKey);
        assert.strictEqual(
            lib.verifyWebhookSignature({ rawBody: Buffer.from(body, 'utf8'), signature, publicKeys: keys }),
            true
        );
    });

    it('rejects a tampered body', () => {
        const signature = sign(body, newPair.privateKey);
        const tampered = body.replace('c1', 'c2');
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: tampered, signature, publicKeys: keys }), false);
    });

    it('rejects a signature made with a key that is not in the list', () => {
        const other = crypto.generateKeyPairSync('ed25519');
        const signature = sign(body, other.privateKey);
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: body, signature, publicKeys: keys }), false);
    });

    it('rejects a missing, N/A or malformed signature', () => {
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: body, publicKeys: keys }), false);
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: body, signature: '', publicKeys: keys }), false);
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: body, signature: 'N/A', publicKeys: keys }), false);
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: body, signature: 'not-a-sig', publicKeys: keys }), false);
    });

    it('rejects a missing body', () => {
        const signature = sign(body, newPair.privateKey);
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: '', signature, publicKeys: keys }), false);
    });

    it('uses the HighLevel keys by default and rejects a locally signed payload', () => {
        const signature = sign(body, newPair.privateKey);
        assert.strictEqual(lib.verifyWebhookSignature({ rawBody: body, signature }), false);
    });
});
