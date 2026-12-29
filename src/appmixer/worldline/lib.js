'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// The Environment auth field selects one of these hosts. Never a free-form URL:
// the signed requests carry the API key ID, so the host must be one of Worldline's.
// https://docs.direct.worldline-solutions.com/en/integration/api-developer-guide/api
const API_ORIGINS = {
    test: 'https://payment.direct.ecom.preprod.worldline-solutions.com',
    production: 'https://payment.direct.ecom.worldline-solutions.com'
};

// PSPIDs are short alphanumeric merchant identifiers. The value becomes part of the
// request path (and of the plugin route), so it is checked as typed.
const MERCHANT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const DEFAULT_PREFIX = 'worldline-objects-export';

/**
 * Base URL of the selected environment. Throws for anything that is not a known environment.
 * @param {string} environment 'test' or 'production'
 * @returns {string}
 */
function apiOrigin(environment) {

    if (!Object.prototype.hasOwnProperty.call(API_ORIGINS, environment)) {
        throw new Error('Invalid environment. Select Test or Production.');
    }
    return API_ORIGINS[environment];
}

/**
 * The PSPID, checked as typed.
 * @param {string} merchantId
 * @returns {string}
 */
function checkMerchantId(merchantId) {

    if (typeof merchantId !== 'string' || !MERCHANT_ID_PATTERN.test(merchantId)) {
        throw new Error('Invalid PSPID. Enter the merchant ID (PSPID) exactly as shown in the Merchant Portal.');
    }
    return merchantId;
}

/**
 * Header value canonicalisation of the v1HMAC scheme: line breaks with the leading white space of
 * the next line become one space, then the value is trimmed.
 * @param {string} value
 * @returns {string}
 */
function canonicalHeaderValue(value) {

    return String(value).replace(/\r?\n[^\S\r\n]*/g, ' ').trim();
}

/**
 * Signature of one request (Worldline Direct "GCS v1HMAC").
 * String to sign: METHOD \n ContentType \n Date \n CanonicalGcsHeaders Path \n, where the content
 * type is signed only for POST and PUT and the X-GCS-* headers are sorted, lower-cased and written
 * as `name:value\n`.
 * https://docs.direct.worldline-solutions.com/en/integration/api-developer-guide/manual-authentication
 * @param {object} options
 * @param {string} options.method
 * @param {string} [options.contentType]
 * @param {string} options.date RFC 1123 date, the same value as the Date header
 * @param {object} [options.headers] request headers; only X-GCS-* headers are signed
 * @param {string} options.path path including the query string, e.g. /v2/PSPID/payments/1/details
 * @param {string} options.secret the API secret
 * @returns {string} base64 signature
 */
function createSignature({ method, contentType = '', date, headers = {}, path, secret }) {

    const verb = String(method || '').toUpperCase();
    const signedContentType = verb === 'POST' || verb === 'PUT' ? (contentType || '') : '';
    const gcsHeaders = Object.keys(headers)
        .filter(name => name.toUpperCase().indexOf('X-GCS') === 0)
        .sort((a, b) => a.toUpperCase().localeCompare(b.toUpperCase()))
        .map(name => `${name.toLowerCase()}:${canonicalHeaderValue(headers[name])}\n`)
        .join('');
    const stringToSign = `${verb}\n${signedContentType}\n${date}\n${gcsHeaders}${path}\n`;
    return crypto.createHmac('sha256', String(secret || '')).update(stringToSign, 'utf8').digest('base64');
}

/**
 * Authorization header value.
 * @returns {string}
 */
function authorizationHeader({ apiKeyId, secret, method, contentType, date, headers, path }) {

    return `GCS v1HMAC:${apiKeyId}:${createSignature({ method, contentType, date, headers, path, secret })}`;
}

/**
 * The credentials of an account. Components read them from context.auth, auth.js from the
 * context itself.
 * @param {object} source context.auth or the auth.js context
 * @returns {{ environment: string, merchantId: string, apiKeyId: string, apiSecret: string, origin: string }}
 */
function credentials(source) {

    const origin = apiOrigin(source.environment);
    const merchantId = checkMerchantId(source.merchantId);
    return {
        environment: source.environment,
        merchantId,
        apiKeyId: source.apiKeyId,
        apiSecret: source.apiSecret,
        origin
    };
}

/**
 * A readable error for a failed API call. The original error carries the request headers, so it
 * is never logged or rethrown as is.
 * @param {object} context
 * @param {Error} error
 * @returns {Error}
 */
function apiError(context, error) {

    const status = error?.response?.status;
    if (!status) {
        return error;
    }
    const body = error.response.data || {};
    // Two shapes: API errors ({ errors: [{ id, message, propertyName }] }) and request validation
    // problems ({ title, detail, errors: [{ detail, instance }] }, e.g. a locale in the wrong format).
    let details = (Array.isArray(body.errors) ? body.errors : [])
        .map(item => [
            item.id || item.code,
            item.message || item.detail,
            item.propertyName || item.instance ? `(${item.propertyName || item.instance})` : ''
        ].filter(Boolean).join(' '))
        .filter(Boolean)
        .join('; ');
    if (!details && typeof body.detail === 'string') {
        details = body.detail;
    }
    const message = `Worldline API request failed with status ${status}${details ? `: ${details}` : ''}`
        + (body.errorId ? ` [errorId ${body.errorId}]` : '');
    const result = status >= 400 && status < 500 && status !== 429 && context?.CancelError
        ? new context.CancelError(message)
        : new Error(message);
    result.status = status;
    return result;
}

/**
 * Signed request to Worldline Direct. The body is sent as a JSON string with exactly
 * `application/json`: the content type is part of the signature, so the HTTP client must not
 * add a charset to it.
 * @param {object} context Appmixer context (for httpRequest and CancelError)
 * @param {object} creds result of credentials()
 * @param {object} options
 * @param {string} options.method
 * @param {string} [options.path] path below /v2/{merchantId}, e.g. '/payments/123/details'
 * @param {string} [options.fullPath] path from the origin, e.g. '/v2/PSPID/payments' (MakeApiCall)
 * @param {object} [options.params] query parameters
 * @param {object|string} [options.data] request body
 * @param {object} [options.headers] extra headers (X-GCS-* headers are signed)
 * @param {boolean} [options.idempotent] send a new X-GCS-Idempotence-Key
 * @returns {Promise<object>} the httpRequest response
 */
async function request(context, creds, { method, path, fullPath, params, data, headers = {}, idempotent = false }) {

    const verb = method.toUpperCase();
    let requestPath = fullPath || `/v2/${encodeURIComponent(creds.merchantId)}${path}`;
    const query = new URLSearchParams();
    Object.entries(params || {}).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
            query.append(key, value);
        }
    });
    const queryString = query.toString();
    if (queryString) {
        requestPath += (requestPath.includes('?') ? '&' : '?') + queryString;
    }

    const requestHeaders = { ...headers };
    const hasBody = verb === 'POST' || verb === 'PUT';
    const body = hasBody ? (typeof data === 'string' ? data : JSON.stringify(data || {})) : undefined;
    if (idempotent) {
        requestHeaders['X-GCS-Idempotence-Key'] = idempotenceKey(context, verb, requestPath, body);
    }
    const contentType = hasBody ? 'application/json' : '';
    const date = new Date().toUTCString();

    requestHeaders.Date = date;
    requestHeaders.Authorization = authorizationHeader({
        apiKeyId: creds.apiKeyId,
        secret: creds.apiSecret,
        method: verb,
        contentType,
        date,
        headers: requestHeaders,
        path: requestPath
    });
    if (hasBody) {
        requestHeaders['Content-Type'] = contentType;
    }

    const options = {
        method: verb,
        url: `${creds.origin}${requestPath}`,
        headers: requestHeaders
    };
    if (hasBody) {
        options.data = body;
    }

    try {
        return await context.httpRequest(options);
    } catch (error) {
        if (idempotent && error?.response?.status === 409) {
            // Worldline is still processing a request with the same idempotence key (an earlier
            // attempt of this message). A plain Error lets the engine retry; the retry sends the same
            // key and gets the stored result instead of running the operation again.
            const retry = new Error('Worldline is still processing an identical request; it will be retried.');
            retry.status = 409;
            throw retry;
        }
        throw apiError(context, error);
    }
}

/**
 * X-GCS-Idempotence-Key of a money operation (capture, refund, cancel). The same input message
 * gives the same key, so when the engine retries the message after a timeout or a 5xx, Worldline
 * recognises the repeat and returns the first result instead of capturing or refunding again.
 * Another message (another flow run, another item of an Each loop) gives another key.
 * Worldline allows at most 40 ASCII characters.
 */
function idempotenceKey(context, method, path, body) {

    const message = (context.messages && context.messages.in) || {};
    const run = message.messageId || message.correlationId || crypto.randomUUID();
    return crypto.createHash('sha256')
        .update(JSON.stringify([context.componentId, run, method, path, body || '']))
        .digest('hex')
        .slice(0, 40);
}

/**
 * Signed request with the account of a component.
 */
async function apiRequest(context, options) {

    return request(context, credentials(context.auth), options);
}

/**
 * Resolve a MakeApiCall URL against the origin of the selected environment and refuse anything
 * that would send a signed request elsewhere. `{merchantId}` in the path is replaced with the PSPID.
 * @param {object} context
 * @param {string} url
 * @returns {{ origin: string, path: string }} path with the query string
 */
function resolveApiUrl(context, url) {

    const creds = credentials(context.auth);
    const raw = String(url).trim().replace(/\{merchantId\}/g, encodeURIComponent(creds.merchantId));
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')
        ? raw
        : `${raw.startsWith('/') ? '' : '/'}${raw}`;

    let parsed;
    try {
        parsed = new URL(candidate, creds.origin);
    } catch (error) {
        throw new context.CancelError(`API Endpoint Path is not a valid URL: ${url}`);
    }
    if (parsed.username || parsed.password) {
        throw new context.CancelError('API Endpoint Path must not contain credentials.');
    }
    if (parsed.origin !== creds.origin) {
        throw new context.CancelError(`API Endpoint Path must target ${creds.origin}, got ${parsed.origin}.`);
    }
    return { origin: parsed.origin, path: parsed.pathname + parsed.search };
}

/**
 * Parse a textarea JSON input. Empty means "no body"; an object is passed through.
 */
function parseJsonInput(context, value, label) {

    if (value === null || value === undefined || value === '') {
        return undefined;
    }
    if (typeof value === 'object') {
        return value;
    }
    try {
        return JSON.parse(value);
    } catch (error) {
        throw new context.CancelError(`${label} must be valid JSON.`);
    }
}

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as the
 * JSON string of an object; a plain object and an array of {key, value} rows are accepted too.
 */
function kvToObject(value) {

    let input = value;
    if (typeof input === 'string') {
        if (!input.trim()) {
            return {};
        }
        try {
            input = JSON.parse(input);
        } catch (error) {
            throw new Error('Request Headers and Query Parameters must be a JSON object of key-value pairs.');
        }
    }
    if (!input || typeof input !== 'object') {
        return {};
    }
    const entries = Array.isArray(input)
        ? input.filter(row => row && typeof row === 'object').map(row => [row.key, row.value])
        : Object.entries(input);
    const result = {};
    for (const [key, val] of entries) {
        if (typeof key !== 'string' || !key) {
            continue;
        }
        result[key] = val;
    }
    return result;
}

/**
 * Normalize multiselect input (array or string) to an array.
 */
function normalizeMultiselectInput(input, context, fieldName) {

    if (Array.isArray(input)) {
        return input;
    } else if (typeof input === 'string') {
        return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
    } else {
        throw new context.CancelError(`${fieldName} must be a string or an array`);
    }
}

/**
 * An amount in minor units, checked.
 */
function minorUnits(context, amount, label = 'Amount') {

    const value = Number(amount);
    if (amount === '' || amount === null || !Number.isInteger(value) || value < 0) {
        throw new context.CancelError(`${label} must be a whole number of minor units (EUR 10.00 = 1000).`);
    }
    return value;
}

/**
 * Amount of money in minor units with its currency, checked.
 */
function amountOfMoney(context, amount, currencyCode, label = 'Amount') {

    const value = minorUnits(context, amount, label);
    if (typeof currencyCode !== 'string' || !/^[A-Za-z]{3}$/.test(currencyCode.trim())) {
        throw new context.CancelError('Currency must be a three-letter ISO 4217 code, e.g. EUR.');
    }
    return { amount: value, currencyCode: currencyCode.trim().toUpperCase() };
}

/**
 * Remove undefined, null and empty-string values (recursively) so optional inputs are not sent.
 */
function compact(value) {

    if (Array.isArray(value)) {
        return value.map(compact);
    }
    if (value && typeof value === 'object') {
        const result = {};
        Object.entries(value).forEach(([key, val]) => {
            const cleaned = compact(val);
            if (cleaned === undefined || cleaned === null || cleaned === '') {
                return;
            }
            if (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) && !Object.keys(cleaned).length) {
                return;
            }
            result[key] = cleaned;
        });
        return result;
    }
    return value;
}

/**
 * A payment as the components return it: IDs, status, amount and references only. Card and
 * customer details stay out of the flow.
 */
function mapPayment(payment = {}) {

    const output = payment.paymentOutput || {};
    const statusOutput = payment.statusOutput || {};
    const money = output.amountOfMoney || {};
    const productId = output.cardPaymentMethodSpecificOutput?.paymentProductId
        ?? output.redirectPaymentMethodSpecificOutput?.paymentProductId
        ?? output.mobilePaymentMethodSpecificOutput?.paymentProductId
        ?? output.sepaDirectDebitPaymentMethodSpecificOutput?.paymentProductId;
    return compactOutput({
        id: payment.id,
        status: payment.status,
        statusCategory: statusOutput.statusCategory,
        statusCode: statusOutput.statusCode,
        isAuthorized: statusOutput.isAuthorized,
        isCancellable: statusOutput.isCancellable,
        isRefundable: statusOutput.isRefundable,
        amount: money.amount,
        currencyCode: money.currencyCode,
        amountPaid: output.amountPaid,
        merchantReference: output.references?.merchantReference,
        paymentMethod: output.paymentMethod,
        paymentProductId: productId,
        hostedCheckoutId: payment.hostedCheckoutSpecificOutput?.hostedCheckoutId
    });
}

/**
 * A capture, refund or other operation on a payment.
 * @param {object} operation { id, status, statusOutput } of the response
 * @param {object} details captureOutput / refundOutput / operation fields
 */
function mapOperation(operation = {}, details = {}) {

    const statusOutput = operation.statusOutput || {};
    const money = details.amountOfMoney || {};
    return compactOutput({
        id: operation.id,
        status: operation.status,
        statusCategory: statusOutput.statusCategory,
        statusCode: statusOutput.statusCode,
        amount: money.amount,
        currencyCode: money.currencyCode,
        merchantReference: details.operationReferences?.merchantReference || details.references?.merchantReference,
        paymentMethod: details.paymentMethod,
        transactionDate: details.transactionDate
    });
}

/**
 * A payment link as the components return it.
 */
function mapPaymentLink(link = {}) {

    const order = link.paymentLinkOrder || {};
    return compactOutput({
        paymentLinkId: link.paymentLinkId,
        status: link.status,
        redirectionUrl: link.redirectionUrl,
        expirationDate: link.expirationDate,
        recipientName: link.recipientName,
        isReusableLink: link.isReusableLink,
        paymentId: link.paymentId,
        merchantReference: order.merchantReference,
        amount: order.amount?.amount,
        currencyCode: order.amount?.currencyCode,
        qrCodeBase64: link.qrCodeBase64,
        paymentLinkEvents: Array.isArray(link.paymentLinkEvents)
            ? link.paymentLinkEvents.map(event => compactOutput({
                type: event.type,
                dateTime: event.dateTime,
                details: event.details
            }))
            : undefined
    });
}

function compactOutput(object) {

    const result = {};
    Object.entries(object).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
            result[key] = value;
        }
    });
    return result;
}

/**
 * The URL of the plugin route that receives the webhooks of a PSPID.
 */
function webhookEndpointUrl(context) {

    const { merchantId } = credentials(context.auth);
    const base = String(context.appmixerApiUrl || '').replace(/\/+$/, '');
    if (!base) {
        throw new context.CancelError('The Appmixer API URL is not available.');
    }
    return `${base}/plugins/appmixer/worldline/webhooks/${encodeURIComponent(merchantId)}`;
}

/**
 * The listener event name of a PSPID. The PSPID comes from the account, never from a property.
 */
function listenerEventName(merchantId) {

    return `worldline:${merchantId}`;
}

/**
 * Constant-time string comparison.
 */
function safeEqual(a, b) {

    const left = Buffer.from(String(a), 'utf8');
    const right = Buffer.from(String(b), 'utf8');
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * Verify a webhook delivered by the plugin route and return the parsed events, or null.
 * X-GCS-Signature must be base64(HMAC-SHA256(webhookSecret, rawBody)) and X-GCS-KeyId the account's
 * Webhook Key ID; a missing or repeated header fails. Nothing is logged from the body.
 * https://github.com/wl-online-payments-direct/sdk-nodejs/blob/main/src/webhooks/validation.ts
 * @param {object} context trigger context
 * @param {{ rawBody: string, signatures: string[], keyIds: string[] }} delivery
 * @returns {object[]|null} the events of the body (one object, or an array of them)
 */
function verifyWebhook(context, delivery = {}) {

    const { webhookKeyId, webhookSecret } = context.auth || {};
    const merchantId = context.auth?.merchantId;
    const reject = reason => {
        context.log('warn', 'worldline-webhook-rejected', { reason });
        return null;
    };

    if (!webhookKeyId || !webhookSecret) {
        return reject('missing-webhook-credentials');
    }
    const signatures = Array.isArray(delivery.signatures) ? delivery.signatures : [];
    const keyIds = Array.isArray(delivery.keyIds) ? delivery.keyIds : [];
    if (signatures.length !== 1 || keyIds.length !== 1) {
        return reject('missing-or-repeated-signature-header');
    }
    if (typeof delivery.rawBody !== 'string') {
        return reject('missing-body');
    }
    if (!safeEqual(keyIds[0], webhookKeyId)) {
        return reject('unknown-key-id');
    }
    const expected = crypto.createHmac('sha256', String(webhookSecret)).update(delivery.rawBody, 'utf8').digest('base64');
    if (!safeEqual(signatures[0], expected)) {
        return reject('invalid-signature');
    }

    let parsed;
    try {
        parsed = JSON.parse(delivery.rawBody);
    } catch (error) {
        return reject('invalid-json');
    }
    const events = Array.isArray(parsed) ? parsed : [parsed];
    if (!events.length || events.some(event => !event || typeof event !== 'object' || typeof event.type !== 'string')) {
        return reject('invalid-event');
    }
    // The signature proves the sender (the webhook secret belongs to one PSPID); an event that
    // names another PSPID is still dropped.
    if (events.some(event => event.merchantId && event.merchantId !== merchantId)) {
        return reject('foreign-merchant');
    }
    return events;
}

/**
 * Whether the event passes the trigger's type filter.
 * @param {object} context trigger context
 * @param {object} event verified event
 * @param {string[]} allTypes the types the trigger offers
 * @returns {boolean}
 */
function matchesEventFilter(context, event, allTypes) {

    const { eventTypes, includeTestEvents } = context.properties || {};
    if (event.type === 'payment.test') {
        return includeTestEvents === true;
    }
    if (!allTypes.includes(event.type)) {
        return false;
    }
    const selected = eventTypes ? normalizeMultiselectInput(eventTypes, context, 'Event Types') : [];
    return selected.length === 0 || selected.includes(event.type);
}

/**
 * True when this trigger already emitted the event (Worldline may deliver an event twice).
 */
async function isDuplicateEvent(context, event) {

    if (!event.id) {
        return false;
    }
    const key = `worldline-event-${context.componentId}-${event.id}`;
    let lock;
    try {
        lock = await context.lock(key, { ttl: 10000, retryDelay: 500, maxRetryCount: 5 });
        if (await context.staticCache.get(key)) {
            return true;
        }
        await context.staticCache.set(key, true, 60 * 60 * 1000);
        return false;
    } finally {
        await lock?.unlock();
    }
}

/**
 * Start a trigger: the account needs webhook credentials, then register for the PSPID's stream.
 */
async function startListener(context) {

    const { merchantId } = credentials(context.auth);
    if (!context.auth.webhookKeyId || !context.auth.webhookSecret) {
        throw new context.CancelError(
            'Webhook Key ID and Webhook Secret are missing on the Worldline account. '
            + 'Generate them in the Merchant Portal (Developer > Webhooks) and reconnect the account.'
        );
    }
    return context.addListener(listenerEventName(merchantId), {});
}

async function stopListener(context) {

    const { merchantId } = credentials(context.auth);
    return context.removeListener(listenerEventName(merchantId));
}

async function sendArrayOutput({ context, outputPortName = 'out', outputType = 'array', records = [] }) {

    if (outputType === 'first') {
        if (records.length === 0) {
            throw new context.CancelError('No records available for first output type');
        }
        await context.sendJson({ ...records[0], index: 0, count: records.length }, outputPortName);
    } else if (outputType === 'object') {
        for (let index = 0; index < records.length; index++) {
            await context.sendJson({ ...records[index], index, count: records.length }, outputPortName);
        }
    } else if (outputType === 'array') {
        await context.sendJson({ result: records, count: records.length }, outputPortName);
    } else if (outputType === 'file') {
        const csvString = toCsv(records);
        const buffer = Buffer.from(csvString, 'utf8');
        const componentName = context.flowDescriptor[context.componentId].label || context.componentId;
        const fileName = `${context.config.outputFilePrefix || DEFAULT_PREFIX}-${componentName}.csv`;
        const savedFile = await context.saveFileStream(pathModule.normalize(fileName), buffer);
        await context.log({ step: 'File was saved', fileName, fileId: savedFile.fileId });
        await context.sendJson({ fileId: savedFile.fileId }, outputPortName);
    } else {
        throw new context.CancelError('Unsupported outputType ' + outputType);
    }
}

function getOutputPortOptions(context, outputType, itemSchema, { label, value }) {

    if (outputType === 'object' || outputType === 'first') {
        const options = Object.keys(itemSchema)
            .reduce((res, field) => {
                const schema = itemSchema[field];
                const { title, ...schemaWithoutTitle } = schema;
                res.push({ label: title, value: field, schema: schemaWithoutTitle });
                return res;
            }, [{
                label: 'Current Item Index',
                value: 'index',
                schema: { type: 'integer' }
            }, {
                label: 'Items Count',
                value: 'count',
                schema: { type: 'integer' }
            }]);
        return context.sendJson(options, 'out');
    }

    if (outputType === 'array') {
        return context.sendJson([{
            label,
            value,
            schema: {
                type: 'array',
                items: { type: 'object', properties: itemSchema }
            }
        }], 'out');
    }

    if (outputType === 'file') {
        return context.sendJson([{ label: 'File ID', value: 'fileId' }], 'out');
    }
}

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value
// holding a comma, a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {
    if (!records.length) return '';
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

module.exports = {
    API_ORIGINS,
    apiOrigin,
    checkMerchantId,
    canonicalHeaderValue,
    createSignature,
    authorizationHeader,
    credentials,
    request,
    apiRequest,
    resolveApiUrl,
    parseJsonInput,
    kvToObject,
    normalizeMultiselectInput,
    minorUnits,
    amountOfMoney,
    compact,
    mapPayment,
    mapOperation,
    mapPaymentLink,
    webhookEndpointUrl,
    listenerEventName,
    safeEqual,
    verifyWebhook,
    matchesEventFilter,
    isDuplicateEvent,
    startListener,
    stopListener,
    sendArrayOutput,
    getOutputPortOptions,
    toCsv
};
