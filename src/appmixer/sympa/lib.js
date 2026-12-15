'use strict';

const crypto = require('crypto');
const pathModule = require('path');

// Sympa Generic API: https://documenter.getpostman.com/view/33639379/2sA3kXG1vX
// A subset of OData v4 on one global host. Every data set is an "interface" named
// <SYSTEMNAME><Interface> (GenericPerson, GenericEmployment, AbsencesFI, ...); which interfaces
// exist depends on the tenant and on the API key, so components take the interface name as
// an input. Requests authenticate with HTTP Basic auth (API key : API secret).
const API_ORIGIN = 'https://api.sympahr.net';
const API_BASE_URL = `${API_ORIGIN}/api`;

const DEFAULT_PREFIX = 'sympa-objects-export';

// An interface name goes into the URL path, so only an OData identifier is accepted.
const INTERFACE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
// A key in a path segment (Employee_number, Candidate_ID_from_ATS): no quotes, slashes or spaces.
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// The interface list changes only when Sympa reconfigures the key; the inspector asks for it on
// every open, and every request counts against the 100 requests per hour of the API.
const INTERFACES_CACHE_TTL = 10 * 60 * 1000;

// Interfaces of the standard (Generic) set that the pickers offer first, by component.
const INTERFACE_KINDS = {
    person: /Person$/i,
    employment: /Employment$/i,
    organisation: /Organisation$/i,
    // Multinational tenants have one absences interface per country: AbsencesFI, AbsencesUK.
    absences: /Absences(?:[A-Z]{2})?$/,
    newHire: /NewHire$/i,
    files: /Files$/i
};

// Polling triggers: reads hit Sympa's reporting database, which lags behind writes by under a
// minute and up to 30 minutes in exceptional cases. Each poll therefore looks back at least an
// hour and deduplicates what it has already seen.
const POLL_PAGE_SIZE = 500;
const DEFAULT_POLL_INTERVAL_MINUTES = 15;
const MIN_LOOKBACK_MS = 60 * 60 * 1000;

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

const cancel = (context, message) => new context.CancelError(message);

/**
 * Basic auth header from the account (components: context.auth, auth.js: context).
 * @param {{apiKey: string, apiSecret: string}} auth
 * @returns {object}
 */
const authHeaders = (auth) => {

    const apiKey = String((auth && auth.apiKey) || '').trim();
    const apiSecret = String((auth && auth.apiSecret) || '').trim();
    return { 'Authorization': `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')}` };
};

/**
 * The account name: the API key with everything but its ends hidden.
 * @param {string} apiKey
 * @returns {string}
 */
const maskKey = (apiKey) => {

    const key = String(apiKey || '').trim();
    if (key.length <= 8) {
        return `${key.slice(0, 2)}****`;
    }
    return `${key.slice(0, 4)}****${key.slice(-4)}`;
};

/**
 * A readable message from an error response body (OData errors, ASP.NET errors, plain text).
 * @param {*} data
 * @returns {string}
 */
const errorDetail = (data) => {

    if (data === undefined || data === null || data === '') {
        return '';
    }
    if (Buffer.isBuffer(data)) {
        return errorDetail(data.toString('utf8'));
    }
    if (typeof data === 'string') {
        return data.trim().slice(0, 500);
    }
    if (data.error && typeof data.error === 'object' && data.error.message) {
        return String(data.error.message);
    }
    if (data.message || data.Message) {
        return String(data.message || data.Message);
    }
    return JSON.stringify(data).slice(0, 500);
};

/**
 * Turn an HTTP error of the Sympa API into a clear error. Errors the user has to fix are
 * CancelErrors (not retried); throttling and server errors stay retryable.
 * @param {object} context
 * @param {Error} err
 * @returns {Error}
 */
const toSympaError = (context, err) => {

    const status = err && err.response && err.response.status;
    if (!status) {
        return err;
    }
    const detail = errorDetail(err.response.data);
    const suffix = detail ? ` Sympa says: ${detail}` : '';

    if (status === 429) {
        return new Error(
            'Sympa rate limit reached (429): each API interface accepts 100 requests per hour, GET, POST and ' +
            'PATCH together. Try again later, poll less often, or ask Sympa to raise the limit.' + suffix
        );
    }
    if (status === 401 || status === 403) {
        return cancel(context, `Sympa rejected the API key and secret (${status}). Reconnect the account.` + suffix);
    }
    if (status === 404) {
        return cancel(context, 'Not found (404). Check the interface name: it must be one of the interfaces ' +
            'Sympa enabled for this API key (the Interface picker lists them).' + suffix);
    }
    if (status === 501) {
        return cancel(context, 'Sympa does not support this query (501 Not Implemented). Filters may use only ' +
            'and, or, not, eq, gt, lt, ge, le, contains, startswith and endswith; other operators and functions ' +
            '(in, has, tolower, now, ...) are not implemented.' + suffix);
    }
    if (status >= 400 && status < 500) {
        return cancel(context, `Sympa rejected the request (${status}).` + suffix);
    }
    const error = new Error(`Sympa API error (${status}).` + suffix);
    error.response = err.response;
    return error;
};

/**
 * Query string for OData options. Values are percent-encoded (spaces as %20, not "+"); the "$" of
 * the option names stays literal.
 * @param {object} query e.g. { $filter: "active eq true", $top: 100 }
 * @returns {string} '' or '?...'
 */
const toQueryString = (query) => {

    const pairs = Object.entries(query || {})
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => `${encodeURIComponent(key).replace(/%24/g, '$')}=${encodeURIComponent(String(value))}`);
    return pairs.length ? `?${pairs.join('&')}` : '';
};

/**
 * context.httpRequest against the Sympa API with the account's credential.
 * @param {object} context
 * @param {{method?: string, path?: string, url?: string, query?: object, data?: *, headers?: object}} options
 *   path is relative to https://api.sympahr.net/api ('' is the service document); url is an
 *   absolute URL already pinned to the API origin (Make API Call).
 * @returns {Promise<object>} the response ({ data, status, headers })
 */
const request = async (context, { method = 'GET', path = '', url, query, data, headers = {} }) => {

    // The account's credential always wins, whatever the case of a user-supplied Authorization header.
    const ownHeaders = Object.fromEntries(Object.entries(headers || {})
        .filter(([name]) => String(name).toLowerCase() !== 'authorization'));
    const options = {
        method,
        url: url || `${API_BASE_URL}${path}${toQueryString(query)}`,
        headers: { ...ownHeaders, ...authHeaders(context.auth) }
    };
    if (data !== undefined) {
        options.data = data;
    }
    try {
        return await context.httpRequest(options);
    } catch (err) {
        throw toSympaError(context, err);
    }
};

/**
 * Validate an interface name before it goes into a URL path.
 * @param {object} context
 * @param {string} value
 * @param {string} [label]
 * @returns {string}
 */
const requireInterface = (context, value, label = 'Interface') => {

    const name = typeof value === 'string' ? value.trim() : '';
    if (!name) {
        throw cancel(context, `${label} is required!`);
    }
    if (!INTERFACE_PATTERN.test(name)) {
        throw cancel(context, `${label} must be an interface name such as GenericPerson (letters, digits and ` +
            `underscores), got "${value}".`);
    }
    return name;
};

/**
 * Validate a record key (employee number, candidate ID) used in a path segment such as
 * GenericFiles(35830). Sympa writes the key without quotes.
 * @param {object} context
 * @param {*} value
 * @param {string} label
 * @returns {string}
 */
const requireKey = (context, value, label) => {

    const key = value === undefined || value === null ? '' : String(value).trim();
    if (!key) {
        throw cancel(context, `${label} is required!`);
    }
    if (!KEY_PATTERN.test(key)) {
        throw cancel(context, `${label} may contain only letters, digits, dots, dashes and underscores, ` +
            `got "${value}".`);
    }
    return key;
};

/**
 * The employee number as Sympa can filter on it. Sympa documents that a letter prefix (EMP123)
 * must be left out of the filter (Employee_number eq '123'); anything else fails with
 * "Error with SQM query: MissingFilterField".
 * @param {object} context
 * @param {*} value
 * @param {string} [label]
 * @returns {string} the digits
 */
const employeeNumberFilterValue = (context, value, label = 'Employee Number') => {

    const text = value === undefined || value === null ? '' : String(value).trim();
    if (!text) {
        throw cancel(context, `${label} is required!`);
    }
    const match = /^[A-Za-z]*(\d+)$/.exec(text);
    if (!match) {
        throw cancel(context, `${label} must be a number, optionally with a letter prefix such as EMP123, ` +
            `got "${value}".`);
    }
    return match[1];
};

/**
 * An OData string literal: single-quoted, inner single quotes doubled.
 * @param {*} value
 * @returns {string}
 */
const odataString = value => `'${String(value).replace(/'/g, '\'\'')}'`;

/**
 * A timestamp for $filter, unquoted and in UTC without milliseconds (2015-12-31T23:59:59Z).
 * @param {object} context
 * @param {*} value date-time input, Date or epoch milliseconds
 * @param {string} label
 * @returns {string|undefined}
 */
const odataTimestamp = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) {
        throw cancel(context, `${label} is not a valid date and time.`);
    }
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
};

/**
 * A date (YYYY-MM-DD) for the since / until / at options and for date fields. A value that
 * already starts with a calendar date keeps that date, so a date picker value does not move to
 * another day by time zone conversion.
 * @param {object} context
 * @param {*} value
 * @param {string} label
 * @returns {string|undefined}
 */
const odataDate = (context, value, label) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const text = String(value).trim();
    const prefix = /^(\d{4}-\d{2}-\d{2})/.exec(text);
    const date = new Date(prefix ? `${prefix[1]}T00:00:00Z` : text);
    if (isNaN(date.getTime())) {
        throw cancel(context, `${label} is not a valid date.`);
    }
    return prefix ? prefix[1] : date.toISOString().slice(0, 10);
};

/**
 * Combine $filter clauses with "and"; each clause is parenthesized when there are several.
 * @param {string[]} clauses
 * @returns {string|undefined}
 */
const andFilters = (clauses) => {

    const list = (clauses || []).map(clause => (clause === undefined || clause === null ? '' : String(clause).trim()))
        .filter(Boolean);
    if (!list.length) {
        return undefined;
    }
    return list.length === 1 ? list[0] : list.map(clause => `(${clause})`).join(' and ');
};

/**
 * OData options of a Find component.
 * @param {object} context
 * @param {object} options
 * @param {string[]} [options.clauses] $filter clauses built by the component
 * @param {string} [options.employeeNumber] only this employee
 * @param {string} [options.modifiedSince] modified gt <timestamp>
 * @param {string} [options.filter] a raw $filter expression typed by the user
 * @param {string} [options.orderBy] $orderby
 * @param {string} [options.expand] $expand
 * @param {string} [options.since] Sympa "since" (date)
 * @param {string} [options.until] Sympa "until" (date)
 * @param {string} [options.at] Sympa "at" (date)
 * @param {number} [options.top] $top
 * @returns {object} query
 */
const buildFindQuery = (context, options) => {

    const { clauses = [], employeeNumber, modifiedSince, filter, orderBy, expand, since, until, at, top } = options;
    const all = [...clauses];
    if (employeeNumber !== undefined && employeeNumber !== null && String(employeeNumber).trim() !== '') {
        all.push(`Employee_number eq ${odataString(employeeNumberFilterValue(context, employeeNumber))}`);
    }
    const modified = odataTimestamp(context, modifiedSince, 'Modified Since');
    if (modified) {
        all.push(`modified gt ${modified}`);
    }
    if (typeof filter === 'string' && filter.trim()) {
        all.push(filter.trim());
    }

    const atDate = odataDate(context, at, 'At');
    const sinceDate = odataDate(context, since, 'Since');
    const untilDate = odataDate(context, until, 'Until');
    if (atDate && (sinceDate || untilDate)) {
        throw cancel(context, 'Use either At, or Since and Until, not both.');
    }

    const query = {
        $filter: andFilters(all),
        $orderby: typeof orderBy === 'string' && orderBy.trim() ? orderBy.trim() : undefined,
        $top: top,
        $expand: typeof expand === 'string' && expand.trim() ? expand.trim() : undefined,
        since: sinceDate,
        until: untilDate,
        at: atDate
    };
    Object.keys(query).forEach(key => query[key] === undefined && delete query[key]);
    return query;
};

// One page of an interface with history arrays (several rows per employee).
const HISTORY_PAGE_SIZE = 200;

/**
 * OData options of the history Find components (Employment, Organisation, Absences): one
 * employee per record, history rows in an array. "Approved rows only" filters inside the array
 * with $expand; the employees returned stay the same.
 * @param {object} context
 * @param {object} input component inputs
 * @param {object} options
 * @param {string} options.arrayName the history array, e.g. Employment_changes
 * @returns {object} query
 */
const historyQuery = (context, input, { arrayName }) => {

    const approvedOnly = input.approvedOnly === true || input.approvedOnly === 'true';
    return buildFindQuery(context, {
        employeeNumber: input.employeeNumber,
        modifiedSince: input.modifiedSince,
        filter: input.filter,
        at: input.at,
        since: input.since,
        until: input.until,
        expand: approvedOnly ? `${arrayName}($filter=Approval eq 5)` : undefined,
        orderBy: 'Employee_number',
        top: HISTORY_PAGE_SIZE
    });
};

/**
 * Records of an interface: the "value" array of the OData response.
 * @param {object} context
 * @param {string} interfaceName validated interface name
 * @param {object} query OData options
 * @returns {Promise<object[]>}
 */
const findRecords = async (context, interfaceName, query) => {

    const { data } = await request(context, { path: `/${interfaceName}`, query });
    return data && Array.isArray(data.value) ? data.value : [];
};

/**
 * The key of a created record from a Location header: GenericNewHire(50378539) -> 50378539,
 * GenericFiles(35830)/Documents(ecfd38b3-...) -> ecfd38b3-... (the last key). Quoted keys are
 * unquoted. Absolute URLs work too.
 * @param {string} location
 * @returns {string|null}
 */
const parseLocationKey = (location) => {

    const text = typeof location === 'string' ? location.trim() : '';
    const match = /\(([^()]*)\)\s*$/.exec(text);
    if (!match) {
        return null;
    }
    let key = match[1].trim();
    try {
        key = decodeURIComponent(key);
    } catch (err) {
        // keep the raw key
    }
    const quoted = /^'(.*)'$/.exec(key);
    if (quoted) {
        key = quoted[1].replace(/''/g, '\'');
    }
    return key || null;
};

/**
 * The Location header of a write response.
 * @param {object} response
 * @returns {string}
 */
const locationOf = (response) => {

    const headers = (response && response.headers) || {};
    const location = headers.location || headers.Location;
    return Array.isArray(location) ? String(location[0] || '') : String(location || '');
};

// Interfaces -------------------------------------------------------------------------------------

/**
 * Entity sets of the OData service document (GET /api).
 * @param {object} data
 * @returns {Array<{name: string, url: string, kind: string}>}
 */
const parseServiceDocument = (data) => {

    const entries = data && Array.isArray(data.value) ? data.value : [];
    return entries
        .filter(entry => entry && (entry.name || entry.url) && (!entry.kind || entry.kind === 'EntitySet'))
        .map(entry => ({
            name: String(entry.name || entry.url),
            url: String(entry.url || entry.name),
            kind: entry.kind || 'EntitySet'
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
};

const listInterfaces = async (context) => {

    const { data } = await request(context, { path: '' });
    return parseServiceDocument(data);
};

/**
 * listInterfaces for the inspector pickers: cached per credential behind a lock, so a burst of
 * picker calls makes one request.
 * @param {object} context
 * @returns {Promise<object[]>}
 */
const listInterfacesCached = async (context) => {

    const key = `sympa-interfaces-${hash({ apiKey: context.auth.apiKey, apiSecret: context.auth.apiSecret })}`;
    let lock;
    try {
        lock = await context.lock(key);
        const cached = await context.staticCache.get(key);
        if (cached) {
            return cached;
        }
        const items = await listInterfaces(context);
        const ttl = (context.config && context.config.listCacheTTL) || INTERFACES_CACHE_TTL;
        await context.staticCache.set(key, items, ttl);
        return items;
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
};

/**
 * Picker options: the interfaces of one kind (GenericPerson for people, ...), or every interface
 * when the key has none whose name matches (tenant-specific names).
 * @param {object} msg ListInterfaces output
 * @param {string} [kind] key of INTERFACE_KINDS
 * @returns {Array<{label: string, value: string}>}
 */
const interfaceOptions = (msg, kind) => {

    const items = (msg && Array.isArray(msg.result)) ? msg.result : [];
    const pattern = INTERFACE_KINDS[kind];
    const matching = pattern ? items.filter(item => pattern.test(item.name)) : items;
    return (matching.length ? matching : items).map(item => ({ label: item.name, value: item.name }));
};

// Write helpers ----------------------------------------------------------------------------------

/**
 * Parse a textarea JSON input. Empty input means "no value"; an object is passed through.
 * @param {object} context
 * @param {string|object} value
 * @param {string} label
 * @returns {*}
 */
const parseJsonInput = (context, value, label) => {

    if (value === null || value === undefined || value === '') {
        return undefined;
    }
    if (typeof value === 'object') {
        return value;
    }
    try {
        return JSON.parse(value);
    } catch (error) {
        throw cancel(context, `${label} must be valid JSON.`);
    }
};

/**
 * A JSON object input (additional fields): undefined when empty, CancelError when not an object.
 */
const parseJsonObject = (context, value, label) => {

    const parsed = parseJsonInput(context, value, label);
    if (parsed === undefined) {
        return undefined;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw cancel(context, `${label} must be a JSON object, e.g. {"E-mail_address_private": "jane@example.com"}.`);
    }
    return parsed;
};

// NewHire fields the Sympa example sets, by component input.
const NEW_HIRE_FIELDS = {
    candidateId: 'Candidate_ID_from_ATS',
    givenFirstNames: 'Given_first_names',
    preferredGivenName: 'Preferred_given_name',
    surname: 'Surname',
    countrySetting: 'Country_setting',
    juridicalGender: 'Juridical_gender',
    phoneNumberPrivate: 'Phone_number_private',
    streetAddress: 'Street_address',
    postalCode: 'Postal_code',
    city: 'City',
    originalHireDate: 'Original_hire_date',
    manager: 'Manager',
    active: 'active'
};

/**
 * The fields of a NewHire request body from the component inputs. Additional Fields (raw Sympa
 * field names) go first, so a dedicated input wins over the same field there.
 * @param {object} context
 * @param {object} input component inputs
 * @param {object} [options]
 * @param {string[]} [options.skip] inputs left out of the body
 * @returns {object}
 */
const newHireFields = (context, input, { skip = [] } = {}) => {

    const body = { ...(parseJsonObject(context, input.additionalFields, 'Additional Fields') || {}) };
    for (const [inputName, field] of Object.entries(NEW_HIRE_FIELDS)) {
        if (skip.includes(inputName)) {
            continue;
        }
        let value = input[inputName];
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (inputName === 'originalHireDate') {
            value = odataDate(context, value, 'Original Hire Date');
        } else if (inputName === 'active') {
            value = value === true || value === 'true';
        } else {
            value = String(value).trim();
        }
        body[field] = value;
    }
    return body;
};

const readStream = async (stream) => {

    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
};

// A header-safe filename: printable ASCII without quotes or backslashes.
const asciiFileName = name => String(name).replace(/[^\x20-\x7e]|["\\]/g, '_');

const encodeRfc5987 = value => encodeURIComponent(value)
    .replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * A multipart/form-data body. Built by hand so the connector needs no form-data dependency.
 * @param {Array<{name: string, value: (string|Buffer), filename?: string, contentType?: string}>} parts
 * @returns {{body: Buffer, contentType: string}}
 */
const buildMultipart = (parts) => {

    const boundary = `----AppmixerSympa${crypto.randomBytes(12).toString('hex')}`;
    const chunks = [];
    for (const part of parts) {
        let header = `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"`;
        if (part.filename !== undefined) {
            const filename = String(part.filename);
            header += `; filename="${asciiFileName(filename)}"`;
            if (/[^\x20-\x7e]/.test(filename)) {
                header += `; filename*=UTF-8''${encodeRfc5987(filename)}`;
            }
        }
        header += '\r\n';
        if (part.contentType) {
            header += `Content-Type: ${String(part.contentType).replace(/[\r\n]/g, '')}\r\n`;
        }
        header += '\r\n';
        chunks.push(
            Buffer.from(header, 'utf8'),
            Buffer.isBuffer(part.value) ? part.value : Buffer.from(String(part.value), 'utf8'),
            Buffer.from('\r\n', 'utf8')
        );
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
    return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
};

// Make API Call ----------------------------------------------------------------------------------

/**
 * Resolve a user supplied endpoint against the API and refuse anything that would send the
 * account's credential to another origin. A relative path is taken relative to /api
 * (GenericPerson, /GenericPerson and /api/GenericPerson are the same endpoint). Resolving
 * through the WHATWG URL parser and comparing origins also rejects protocol-relative input
 * such as //example.com/x.
 * @param {object} context
 * @param {string} url
 * @returns {string} absolute URL on https://api.sympahr.net
 */
const resolveApiUrl = (context, url) => {

    const raw = typeof url === 'string' ? url.trim() : '';
    if (!raw) {
        throw cancel(context, 'API Endpoint Path is required!');
    }
    let candidate = raw;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw) && !raw.startsWith('//')) {
        const path = raw.startsWith('/') ? raw : `/${raw}`;
        candidate = /^\/api(?:[/?#]|$)/.test(path) ? path : `/api${path}`;
    }

    let parsed;
    try {
        parsed = new URL(candidate, API_ORIGIN);
    } catch (error) {
        throw cancel(context, `API Endpoint Path is not a valid URL: ${url}`);
    }
    if (parsed.username || parsed.password) {
        throw cancel(context, 'API Endpoint Path must not contain credentials.');
    }
    if (parsed.origin !== API_ORIGIN) {
        throw cancel(context, `API Endpoint Path must target ${API_ORIGIN}, got ${parsed.origin}.`);
    }
    return parsed.toString();
};

/**
 * Convert a key-value inspector input into a plain object. The Designer stores the rows as the
 * JSON string of an object ('{"Accept":"application/json"}'); a plain object and an array of
 * {key, value} rows are accepted too, for values mapped from a variable.
 * @param {string|object|Array<{key: string, value: *}>} value
 * @returns {object}
 */
const kvToObject = (value) => {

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
};

// Polling triggers -------------------------------------------------------------------------------

const pollIntervalMs = (pollInterval) => {

    const minutes = Number(pollInterval);
    return (Number.isFinite(minutes) && minutes >= DEFAULT_POLL_INTERVAL_MINUTES
        ? minutes
        : DEFAULT_POLL_INTERVAL_MINUTES) * 60 * 1000;
};

/**
 * Ticks come every minute or so; poll only once the interval has passed (small tolerance).
 */
const isPollDue = (state, intervalMs, now) => !state.lastPollAt || now - state.lastPollAt >= intervalMs - 10 * 1000;

/**
 * Start of the window a poll reads: at least an hour (reporting database lag) and three
 * intervals back, never before the flow start.
 */
const pollWindowStart = (sinceMs, intervalMs, now) => {

    return Math.max(sinceMs, now - Math.max(MIN_LOOKBACK_MS, 3 * intervalMs));
};

/**
 * Epoch milliseconds of a Sympa timestamp, or null for null and for the 0001-01-01T00:00:00
 * placeholder Sympa returns when "created" is empty.
 * @param {*} value
 * @returns {number|null}
 */
const timeOf = (value) => {

    if (!value || /^0001-01-01/.test(String(value))) {
        return null;
    }
    const time = Date.parse(value);
    return isNaN(time) ? null : time;
};

/**
 * The interface a trigger polls.
 */
const triggerInterface = context => requireInterface(context, context.properties.interfaceName || 'GenericPerson');

/**
 * The newest person by a timestamp field (test() of the triggers): the same request as tick(),
 * newest first, one record.
 * @param {object} context
 * @param {string} field created | modified
 * @returns {Promise<object|null>} null when the interface has no person
 */
const fetchNewestPerson = async (context, field) => {

    const records = await findRecords(context, triggerInterface(context), { $orderby: `${field} desc`, $top: 1 });
    return records.length ? records[0] : null;
};

/**
 * Every employee number of the interface: the baseline of the New Person trigger, so a person
 * whose "created" is empty (0001-01-01 placeholder) is new only when it was not there before.
 * One request without $top (Sympa returns all matches).
 * @param {object} context
 * @param {string} interfaceName
 * @returns {Promise<string[]>}
 */
const fetchEmployeeNumbers = async (context, interfaceName) => {

    const records = await findRecords(context, interfaceName, { $orderby: 'Employee_number' });
    return records
        .filter(record => record && record.Employee_number !== undefined && record.Employee_number !== null)
        .map(record => String(record.Employee_number));
};

/**
 * Initial state of the New Person trigger. A failed baseline request does not fail the flow
 * start: tick() retries it.
 * @param {object} context
 * @returns {Promise<void>}
 */
const startNewPerson = async (context) => {

    const state = { since: new Date().toISOString(), lastPollAt: null };
    try {
        state.ids = await fetchEmployeeNumbers(context, triggerInterface(context));
    } catch (err) {
        await context.log({ step: 'New Person baseline failed, retried on the next tick', error: err.message });
    }
    await context.saveState(state);
};

/**
 * One poll of the New Person trigger. People created (or, with an empty "created", first seen
 * modified) since the window start; a person fires once, identified by Employee_number.
 * @param {object} context
 * @returns {Promise<object[]>} new people, oldest first
 */
const pollNewPeople = async (context) => {

    const interfaceName = triggerInterface(context);
    const now = Date.now();
    const state = context.state || {};

    if (!state.since) {
        await startNewPerson(context);
        return [];
    }
    if (!Array.isArray(state.ids)) {
        // The baseline failed at start: take it now, nothing fires before it exists.
        const ids = await fetchEmployeeNumbers(context, interfaceName);
        await context.saveState({ ...state, ids, lastPollAt: now });
        return [];
    }
    const intervalMs = pollIntervalMs(context.properties.pollInterval);
    if (!isPollDue(state, intervalMs, now)) {
        return [];
    }

    const sinceMs = Date.parse(state.since);
    const windowStart = odataTimestamp(context, pollWindowStart(sinceMs, intervalMs, now), 'Window start');
    const records = await findRecords(context, interfaceName, {
        $filter: `(created gt ${windowStart}) or (modified gt ${windowStart})`,
        $orderby: 'created desc',
        $top: POLL_PAGE_SIZE
    });
    if (records.length >= POLL_PAGE_SIZE) {
        await context.log({ step: 'New Person poll truncated', read: records.length });
    }

    const ids = new Set(state.ids);
    const fresh = [];
    for (const record of records) {
        if (!record || record.Employee_number === undefined || record.Employee_number === null) {
            continue;
        }
        const id = String(record.Employee_number);
        if (ids.has(id)) {
            continue;
        }
        ids.add(id);
        // A real creation time decides; an empty one (placeholder) falls back to the baseline:
        // the person was not there when the flow started.
        const created = timeOf(record.created);
        if (created === null || created >= sinceMs) {
            fresh.push(record);
        }
    }

    await context.saveState({ ...state, ids: Array.from(ids), lastPollAt: now });
    return fresh.sort((a, b) => (timeOf(a.created) || Infinity) - (timeOf(b.created) || Infinity));
};

/**
 * One poll of the Person Updated trigger. People modified since the window start; a change
 * fires once, identified by Employee_number + modified (not by the employee alone, so a later
 * change of the same person fires again).
 * @param {object} context
 * @returns {Promise<object[]>} changed people, oldest change first
 */
const pollUpdatedPeople = async (context) => {

    const interfaceName = triggerInterface(context);
    const now = Date.now();
    const state = context.state || {};

    if (!state.since) {
        await context.saveState({ since: new Date(now).toISOString(), lastPollAt: null, known: {} });
        return [];
    }
    const intervalMs = pollIntervalMs(context.properties.pollInterval);
    if (!isPollDue(state, intervalMs, now)) {
        return [];
    }

    const sinceMs = Date.parse(state.since);
    const windowStartMs = pollWindowStart(sinceMs, intervalMs, now);
    const records = await findRecords(context, interfaceName, {
        $filter: `modified gt ${odataTimestamp(context, windowStartMs, 'Window start')}`,
        $orderby: 'modified desc',
        $top: POLL_PAGE_SIZE
    });
    if (records.length >= POLL_PAGE_SIZE) {
        await context.log({ step: 'Person Updated poll truncated', read: records.length });
    }

    const known = state.known || {};
    // Keys older than the window cannot come back (the filter excludes them), so forget them.
    const nextKnown = {};
    for (const [key, time] of Object.entries(known)) {
        if (time >= windowStartMs) {
            nextKnown[key] = time;
        }
    }
    const fresh = [];
    for (const record of records) {
        const modified = record ? timeOf(record.modified) : null;
        if (modified === null || record.Employee_number === undefined || record.Employee_number === null) {
            continue;
        }
        const key = `${record.Employee_number}|${record.modified}`;
        if (known[key] === undefined && modified >= sinceMs) {
            fresh.push(record);
        }
        nextKnown[key] = modified;
    }

    await context.saveState({ ...state, known: nextKnown, lastPollAt: now });
    return fresh.sort((a, b) => timeOf(a.modified) - timeOf(b.modified));
};

module.exports = {

    API_ORIGIN,
    API_BASE_URL,
    POLL_PAGE_SIZE,

    async sendArrayOutput({
        context,
        outputPortName = 'out',
        outputType = 'array',
        records = []
    }) {
        if (outputType === 'first') {
            if (records.length === 0) {
                throw new context.CancelError('No records available for first output type');
            }
            await context.sendJson(
                { ...records[0], index: 0, count: records.length },
                outputPortName
            );
        } else if (outputType === 'object') {
            for (let index = 0; index < records.length; index++) {
                await context.sendJson(
                    { ...records[index], index, count: records.length },
                    outputPortName
                );
            }
        } else if (outputType === 'array') {
            await context.sendJson({ result: records, count: records.length }, outputPortName);
        } else if (outputType === 'file') {
            const csvString = toCsv(records);
            let buffer = Buffer.from(csvString, 'utf8');
            const componentName = context.flowDescriptor[context.componentId].label || context.componentId;
            const fileName = `${context.config.outputFilePrefix || DEFAULT_PREFIX}-${componentName}.csv`;
            const savedFile = await context.saveFileStream(pathModule.normalize(fileName), buffer);
            await context.log({ step: 'File was saved', fileName, fileId: savedFile.fileId });
            await context.sendJson({ fileId: savedFile.fileId }, outputPortName);
        } else {
            throw new context.CancelError('Unsupported outputType ' + outputType);
        }
    },

    getOutputPortOptions(context, outputType, itemSchema, { label, value }) {
        if (outputType === 'object' || outputType === 'first') {
            const options = Object.keys(itemSchema)
                .reduce((res, field) => {
                    const schema = itemSchema[field];
                    const { title: label, ...schemaWithoutTitle } = schema;
                    res.push({ label, value: field, schema: schemaWithoutTitle });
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
    },

    authHeaders,
    maskKey,
    errorDetail,
    toSympaError,
    toQueryString,
    request,
    requireInterface,
    requireKey,
    employeeNumberFilterValue,
    odataString,
    odataTimestamp,
    odataDate,
    andFilters,
    buildFindQuery,
    HISTORY_PAGE_SIZE,
    historyQuery,
    findRecords,
    parseLocationKey,
    locationOf,
    parseServiceDocument,
    listInterfaces,
    listInterfacesCached,
    interfaceOptions,
    parseJsonInput,
    parseJsonObject,
    newHireFields,
    readStream,
    buildMultipart,
    resolveApiUrl,
    kvToObject,
    pollIntervalMs,
    isPollDue,
    pollWindowStart,
    timeOf,
    triggerInterface,
    fetchNewestPerson,
    fetchEmployeeNumbers,
    startNewPerson,
    pollNewPeople,
    pollUpdatedPeople
};

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value
// holding a comma, a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {
    // An empty result set is ordinary (new account, filter matches nothing): an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with
    // a different key order or a missing key stays under the right header.
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};
