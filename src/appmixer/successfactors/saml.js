'use strict';

const crypto = require('crypto');
const { SignedXml } = require('xml-crypto');

// OAuth 2.0 SAML bearer assertion for SAP SuccessFactors.
//
// SAP SuccessFactors has no authorization-code flow: the customer's admin registers an OAuth
// client in the tenant (Admin Center > API Center > OAuth Configuration for OData) with an X.509
// certificate and gets an API key. The client signs a SAML 2.0 assertion with the matching
// private key and exchanges it at https://<api-server>/oauth/token for a 24-hour bearer token.
//
// Required elements ("Generating a SAML Assertion"):
// https://help.sap.com/docs/SAP_SUCCESSFACTORS_PLATFORM/d599f15995d348a1b45ba5603e2aba9b/4e27e8f6ae2748ab9f23228dd6a31b06.html
//   - <saml2:Issuer>
//   - <saml2:Subject>/<saml2:NameID Format="...:unspecified"> = the SuccessFactors user ID
//   - <saml2:SubjectConfirmation Method="...:cm:bearer"> with NotOnOrAfter and
//     Recipient = https://<api-server>/oauth/token (the same API server the token is requested from)
//   - <saml2:Conditions NotBefore NotOnOrAfter> with a non-empty <saml2:Audience>
//   - <saml2:AttributeStatement> with the attribute api_key = the API key (client_id)
//   - signed with the private key of the registered certificate (SHA-1 is not accepted), Base64
//
// Issuer and Audience are "www.successfactors.com", the values SAP's own (deprecated) /oauth/idp
// generator put into its assertions and the community reference implementation piejanssens/sf-oauth
// uses. The OAuth error table says the token endpoint rejects an Issuer that "does not match the
// API_KEY", which no public sample shows; this is the first thing to check against a live tenant
// if the token endpoint answers OAUTH2_ERROR_UNABLE_TO_VALIDATE_SAML_ASSERTION.
//
// The signature is an enveloped XML-DSig signature (RSA-SHA256, exclusive C14N, SHA-256 digest)
// placed right after <saml2:Issuer>, where the SAML schema puts it. No KeyInfo is included: the
// token endpoint verifies the signature with the certificate registered for the API key.

const SAML_NS = 'urn:oasis:names:tc:SAML:2.0:assertion';
const ISSUER = 'www.successfactors.com';
const AUDIENCE = 'www.successfactors.com';

// SAP: "The SAML assertion usually expires in 5-10 minutes."
const DEFAULT_LIFETIME_SECONDS = 10 * 60;
// NotBefore lies a little in the past so a token server whose clock runs behind ours still accepts
// the assertion (sf-oauth moves it a whole day back for the same reason).
const DEFAULT_SKEW_SECONDS = 5 * 60;

const RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';

const PEM_BLOCK = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;

/**
 * Escape a value for an XML attribute or text node.
 * @param {string} value
 * @returns {string}
 */
const xmlEscape = (value) => {

    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
};

/**
 * Turn whatever the user pasted into a PKCS#8 PEM RSA private key.
 *
 * Accepted: PKCS#1 ("BEGIN RSA PRIVATE KEY") and PKCS#8 ("BEGIN PRIVATE KEY"), with or without
 * the BEGIN/END lines, with the line breaks kept, collapsed into spaces, removed altogether (a
 * single-line password field drops them) or written as literal "\n". A pasted bundle that also
 * holds the certificate is fine: the private key block is picked out of it.
 *
 * Errors never contain the key material.
 * @param {string} input
 * @returns {string} PKCS#8 PEM
 */
const normalizePrivateKey = (input) => {

    if (typeof input !== 'string' || !input.trim()) {
        throw new Error('Private Key is required.');
    }
    const text = input.replace(/\\r/g, '').replace(/\\n/g, '\n');

    const blocks = [];
    let match;
    PEM_BLOCK.lastIndex = 0;
    while ((match = PEM_BLOCK.exec(text)) !== null) {
        blocks.push({ label: match[1].trim(), body: match[2] });
    }

    let label = null;
    let body = text;
    if (blocks.length) {
        if (blocks.some(block => block.label === 'ENCRYPTED PRIVATE KEY')) {
            throw new Error('The private key is encrypted. Export it without a passphrase, e.g. ' +
                '"openssl pkey -in key.pem -out key-plain.pem", and paste that.');
        }
        const keyBlock = blocks.find(block => block.label === 'PRIVATE KEY' || block.label === 'RSA PRIVATE KEY');
        if (!keyBlock) {
            throw new Error('No private key found. Paste the RSA private key ("BEGIN PRIVATE KEY" or ' +
                '"BEGIN RSA PRIVATE KEY"), not the X.509 certificate you registered in SuccessFactors.');
        }
        label = keyBlock.label;
        body = keyBlock.body;
    } else if (/-----BEGIN|-----END/.test(text)) {
        throw new Error('The private key is incomplete: the BEGIN and END lines do not match.');
    }

    const base64 = body.replace(/\s+/g, '');
    if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
        throw new Error('The private key is not valid PEM or Base64.');
    }
    const der = Buffer.from(base64, 'base64');

    const types = label === 'RSA PRIVATE KEY' ? ['pkcs1']
        : label === 'PRIVATE KEY' ? ['pkcs8'] : ['pkcs8', 'pkcs1'];
    let key = null;
    for (const type of types) {
        try {
            key = crypto.createPrivateKey({ key: der, format: 'der', type });
            break;
        } catch (err) {
            key = null;
        }
    }
    if (!key) {
        throw new Error('The private key could not be read. Paste an unencrypted RSA private key in PEM ' +
            'format (PKCS#1 or PKCS#8).');
    }
    if (key.asymmetricKeyType !== 'rsa') {
        throw new Error(`The private key must be an RSA key, got ${key.asymmetricKeyType}.`);
    }
    return key.export({ format: 'pem', type: 'pkcs8' }).toString();
};

const isoInstant = (date) => date.toISOString();

const randomId = () => '_' + crypto.randomBytes(16).toString('hex');

/**
 * The unsigned assertion XML. Compact (no whitespace between elements), so nothing depends on
 * how a canonicalizer treats indentation.
 * @param {object} options
 * @param {string} options.tokenUrl https://<api-server>/oauth/token
 * @param {string} options.userId SuccessFactors user ID (NameID)
 * @param {string} options.apiKey API key of the OAuth client (api_key attribute)
 * @param {Date} [options.now]
 * @param {number} [options.lifetimeSeconds]
 * @param {number} [options.skewSeconds]
 * @returns {string}
 */
const buildAssertionXml = ({
    tokenUrl,
    userId,
    apiKey,
    now = new Date(),
    lifetimeSeconds = DEFAULT_LIFETIME_SECONDS,
    skewSeconds = DEFAULT_SKEW_SECONDS
}) => {

    if (!tokenUrl || !userId || !apiKey) {
        throw new Error('tokenUrl, userId and apiKey are required to build the SAML assertion.');
    }
    const issueInstant = isoInstant(now);
    const notBefore = isoInstant(new Date(now.getTime() - skewSeconds * 1000));
    const notOnOrAfter = isoInstant(new Date(now.getTime() + lifetimeSeconds * 1000));

    return '<saml2:Assertion xmlns:saml2="' + SAML_NS + '"' +
        ' xmlns:xs="http://www.w3.org/2001/XMLSchema"' +
        ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' +
        ` ID="${randomId()}" IssueInstant="${issueInstant}" Version="2.0">` +
        `<saml2:Issuer>${xmlEscape(ISSUER)}</saml2:Issuer>` +
        '<saml2:Subject>' +
        '<saml2:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified">' +
        `${xmlEscape(userId)}</saml2:NameID>` +
        '<saml2:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">' +
        `<saml2:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}" Recipient="${xmlEscape(tokenUrl)}"/>` +
        '</saml2:SubjectConfirmation>' +
        '</saml2:Subject>' +
        `<saml2:Conditions NotBefore="${notBefore}" NotOnOrAfter="${notOnOrAfter}">` +
        '<saml2:AudienceRestriction>' +
        `<saml2:Audience>${xmlEscape(AUDIENCE)}</saml2:Audience>` +
        '</saml2:AudienceRestriction>' +
        '</saml2:Conditions>' +
        `<saml2:AuthnStatement AuthnInstant="${issueInstant}" SessionIndex="${randomId()}">` +
        '<saml2:AuthnContext>' +
        '<saml2:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport' +
        '</saml2:AuthnContextClassRef>' +
        '</saml2:AuthnContext>' +
        '</saml2:AuthnStatement>' +
        '<saml2:AttributeStatement>' +
        '<saml2:Attribute Name="api_key">' +
        `<saml2:AttributeValue xsi:type="xs:string">${xmlEscape(apiKey)}</saml2:AttributeValue>` +
        '</saml2:Attribute>' +
        '</saml2:AttributeStatement>' +
        '</saml2:Assertion>';
};

/**
 * Sign the assertion with an enveloped signature placed after <saml2:Issuer>.
 * @param {string} xml unsigned assertion
 * @param {string} privateKeyPem PEM private key (see normalizePrivateKey)
 * @returns {string} signed assertion XML
 */
const signAssertionXml = (xml, privateKeyPem) => {

    const signedXml = new SignedXml({
        privateKey: privateKeyPem,
        signatureAlgorithm: RSA_SHA256,
        canonicalizationAlgorithm: EXC_C14N
    });
    signedXml.addReference({
        xpath: '/*[local-name(.)=\'Assertion\']',
        digestAlgorithm: SHA256,
        transforms: [ENVELOPED, EXC_C14N]
    });
    signedXml.computeSignature(xml, {
        prefix: 'ds',
        location: {
            reference: '/*[local-name(.)=\'Assertion\']/*[local-name(.)=\'Issuer\']',
            action: 'after'
        }
    });
    return signedXml.getSignedXml();
};

/**
 * Build, sign and Base64-encode the assertion for the token request.
 * @param {object} options
 * @param {string} options.tokenUrl
 * @param {string} options.userId
 * @param {string} options.apiKey
 * @param {string} options.privateKey the private key as the user pasted it
 * @param {Date} [options.now]
 * @returns {string} Base64 assertion
 */
const createSignedAssertion = ({ tokenUrl, userId, apiKey, privateKey, now }) => {

    const pem = normalizePrivateKey(privateKey);
    const xml = buildAssertionXml({ tokenUrl, userId, apiKey, now });
    return Buffer.from(signAssertionXml(xml, pem), 'utf8').toString('base64');
};

module.exports = {
    ISSUER,
    AUDIENCE,
    DEFAULT_LIFETIME_SECONDS,
    DEFAULT_SKEW_SECONDS,
    normalizePrivateKey,
    buildAssertionXml,
    signAssertionXml,
    createSignedAssertion
};
