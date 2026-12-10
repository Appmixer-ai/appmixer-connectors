'use strict';

const assert = require('assert');
const crypto = require('crypto');
const path = require('path');

const connectorDir = path.join(__dirname, '../../src/appmixer/successfactors');
const saml = require(path.join(connectorDir, 'saml.js'));
const { SignedXml } = require(path.join(connectorDir, 'node_modules/xml-crypto'));
const { DOMParser } = require(path.join(connectorDir, 'node_modules/@xmldom/xmldom'));
const xpath = require(path.join(connectorDir, 'node_modules/xpath'));

const TOKEN_URL = 'https://api4.successfactors.com/oauth/token';
const DSIG_NS = 'http://www.w3.org/2000/09/xmldsig#';
const SAML_NS = 'urn:oasis:names:tc:SAML:2.0:assertion';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PKCS1 = privateKey.export({ type: 'pkcs1', format: 'pem' });
const PKCS8 = privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUBLIC = publicKey.export({ type: 'spki', format: 'pem' });

const body = (pem) => pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');

const parse = (xml) => new DOMParser().parseFromString(xml, 'text/xml');

const select = (doc, expression) => xpath.select(expression, doc);

const verify = (xml, publicKeyPem) => {

    const doc = parse(xml);
    const [signature] = select(doc, `//*[local-name(.)='Signature' and namespace-uri(.)='${DSIG_NS}']`);
    const verifier = new SignedXml({ publicCert: publicKeyPem });
    verifier.loadSignature(signature);
    return verifier.checkSignature(xml);
};

const signedXml = (options = {}) => {

    const assertion = saml.createSignedAssertion({
        tokenUrl: TOKEN_URL,
        userId: 'sfadmin',
        apiKey: 'NDU0MDE0MDkwYjViYTE5MWIxMTNkNjc1Zg',
        privateKey: PKCS8,
        ...options
    });
    return Buffer.from(assertion, 'base64').toString('utf8');
};

describe('successfactors SAML assertion', function() {

    it('is signed with an enveloped RSA-SHA256 signature that verifies with the public key', function() {

        const xml = signedXml();
        assert.strictEqual(verify(xml, PUBLIC), true);

        const doc = parse(xml);
        const [method] = select(doc, '//*[local-name(.)=\'SignatureMethod\']/@Algorithm');
        assert.strictEqual(method.value, 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256');
        const [digest] = select(doc, '//*[local-name(.)=\'DigestMethod\']/@Algorithm');
        assert.strictEqual(digest.value, 'http://www.w3.org/2001/04/xmlenc#sha256');
        const [c14n] = select(doc, '//*[local-name(.)=\'CanonicalizationMethod\']/@Algorithm');
        assert.strictEqual(c14n.value, 'http://www.w3.org/2001/10/xml-exc-c14n#');
        const transforms = select(doc, '//*[local-name(.)=\'Transform\']/@Algorithm').map(node => node.value);
        assert.deepStrictEqual(transforms, [
            'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
            'http://www.w3.org/2001/10/xml-exc-c14n#'
        ]);
        // The reference points at the assertion's own ID.
        const [reference] = select(doc, '//*[local-name(.)=\'Reference\']/@URI');
        assert.strictEqual(reference.value, `#${doc.documentElement.getAttribute('ID')}`);
    });

    it('fails verification when the assertion is altered or another key signed it', function() {

        const xml = signedXml();
        const tampered = xml.replace('>sfadmin<', '>someoneelse<');
        assert.notStrictEqual(tampered, xml);
        // xml-crypto either returns false or throws on a bad digest/signature.
        const verifies = (doc, key) => {
            try {
                return verify(doc, key) === true;
            } catch (err) {
                return false;
            }
        };
        assert.strictEqual(verifies(tampered, PUBLIC), false);

        const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey
            .export({ type: 'spki', format: 'pem' });
        assert.strictEqual(verifies(xml, other), false);
        assert.strictEqual(verifies(xml, PUBLIC), true);
    });

    it('carries every element SAP requires, with the signature right after Issuer', function() {

        const now = new Date('2026-12-02T10:00:00.000Z');
        const xml = signedXml({ now, privateKey: PKCS1 });
        const doc = parse(xml);
        const root = doc.documentElement;

        assert.strictEqual(root.localName, 'Assertion');
        assert.strictEqual(root.namespaceURI, SAML_NS);
        assert.strictEqual(root.getAttribute('Version'), '2.0');
        assert.strictEqual(root.getAttribute('IssueInstant'), '2026-12-02T10:00:00.000Z');
        assert.match(root.getAttribute('ID'), /^_[0-9a-f]{32}$/);

        const children = Array.from(root.childNodes).filter(node => node.nodeType === 1).map(node => node.localName);
        assert.deepStrictEqual(children, [
            'Issuer', 'Signature', 'Subject', 'Conditions', 'AuthnStatement', 'AttributeStatement'
        ]);

        const text = (expression) => select(doc, expression)[0].textContent;
        const attr = (expression) => select(doc, expression)[0].value;

        assert.strictEqual(text('//*[local-name(.)=\'Issuer\']'), 'www.successfactors.com');
        assert.strictEqual(text('//*[local-name(.)=\'NameID\']'), 'sfadmin');
        assert.strictEqual(attr('//*[local-name(.)=\'NameID\']/@Format'),
            'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified');
        assert.strictEqual(attr('//*[local-name(.)=\'SubjectConfirmation\']/@Method'),
            'urn:oasis:names:tc:SAML:2.0:cm:bearer');
        assert.strictEqual(attr('//*[local-name(.)=\'SubjectConfirmationData\']/@Recipient'), TOKEN_URL);
        assert.strictEqual(attr('//*[local-name(.)=\'SubjectConfirmationData\']/@NotOnOrAfter'),
            '2026-12-02T10:10:00.000Z');
        // A small backward skew on NotBefore, ten minutes of validity.
        assert.strictEqual(attr('//*[local-name(.)=\'Conditions\']/@NotBefore'), '2026-12-02T09:55:00.000Z');
        assert.strictEqual(attr('//*[local-name(.)=\'Conditions\']/@NotOnOrAfter'), '2026-12-02T10:10:00.000Z');
        assert.strictEqual(text('//*[local-name(.)=\'Audience\']'), 'www.successfactors.com');
        assert.strictEqual(attr('//*[local-name(.)=\'AuthnStatement\']/@AuthnInstant'), '2026-12-02T10:00:00.000Z');
        assert.strictEqual(attr('//*[local-name(.)=\'Attribute\']/@Name'), 'api_key');
        assert.strictEqual(text('//*[local-name(.)=\'AttributeValue\']'), 'NDU0MDE0MDkwYjViYTE5MWIxMTNkNjc1Zg');
        // No KeyInfo: SAP verifies with the certificate registered for the API key.
        assert.strictEqual(select(doc, '//*[local-name(.)=\'KeyInfo\']').length, 0);
    });

    it('escapes XML special characters in the user ID and API key', function() {

        const xml = signedXml({ userId: 'a<b>&"c\'', apiKey: 'k&y' });
        assert.strictEqual(verify(xml, PUBLIC), true);
        const doc = parse(xml);
        assert.strictEqual(select(doc, '//*[local-name(.)=\'NameID\']')[0].textContent, 'a<b>&"c\'');
        assert.strictEqual(select(doc, '//*[local-name(.)=\'AttributeValue\']')[0].textContent, 'k&y');
    });

    it('uses a fresh ID for every assertion', function() {

        const a = parse(signedXml()).documentElement.getAttribute('ID');
        const b = parse(signedXml()).documentElement.getAttribute('ID');
        assert.notStrictEqual(a, b);
    });
});

describe('successfactors private key normalisation', function() {

    const usable = (input) => {

        const pem = saml.normalizePrivateKey(input);
        assert.match(pem, /^-----BEGIN PRIVATE KEY-----\n/);
        const signature = crypto.sign('sha256', Buffer.from('x'), pem);
        assert.strictEqual(crypto.verify('sha256', Buffer.from('x'), PUBLIC, signature), true);
    };

    it('accepts PKCS#8 and PKCS#1 PEM', function() {

        usable(PKCS8);
        usable(PKCS1);
    });

    it('accepts the key body without BEGIN/END lines (PKCS#8 and PKCS#1)', function() {

        usable(body(PKCS8));
        usable(body(PKCS1));
    });

    it('accepts collapsed line breaks: spaces, none at all, or literal \\n', function() {

        usable(PKCS1.replace(/\n/g, ' '));
        usable(PKCS8.replace(/\n/g, ''));
        usable(PKCS1.replace(/\n/g, '\\n'));
        usable(`  \r\n${PKCS8.replace(/\n/g, '\r\n')}  `);
    });

    it('picks the private key out of a bundle that also holds a certificate', function() {

        const fakeCert = '-----BEGIN CERTIFICATE-----\nTUlJQ2FrQ0NBYjBnQXdJQkFnSUJBVEFOQmdr\n-----END CERTIFICATE-----\n';
        usable(fakeCert + PKCS8);
    });

    it('rejects a certificate, an encrypted key, garbage and a non-RSA key without echoing the input', function() {

        const cases = [
            ['-----BEGIN CERTIFICATE-----\nTUlJQ2FrQ0NBYjBn\n-----END CERTIFICATE-----', /not the X\.509 certificate/],
            ['-----BEGIN ENCRYPTED PRIVATE KEY-----\nTUlJQ2FrQ0NBYjBn\n-----END ENCRYPTED PRIVATE KEY-----', /encrypted/],
            ['not a key at all!', /not valid PEM or Base64/],
            [body(PKCS8).slice(0, 200), /could not be read/],
            ['', /required/]
        ];
        for (const [input, message] of cases) {
            assert.throws(() => saml.normalizePrivateKey(input), (err) => {
                assert.match(err.message, message);
                assert.ok(!err.message.includes(body(PKCS8).slice(0, 40)), 'the error must not echo the key');
                assert.ok(!err.message.includes('TUlJQ2FrQ0NBYjBn'), 'the error must not echo the input');
                return true;
            });
        }
        const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
            .export({ type: 'pkcs8', format: 'pem' });
        assert.throws(() => saml.normalizePrivateKey(ec), /must be an RSA key/);
    });
});
