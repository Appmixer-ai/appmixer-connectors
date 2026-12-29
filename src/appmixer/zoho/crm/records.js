'use strict';

const crypto = require('crypto');
const ZohoClient = require('../ZohoClient');
const lib = require('./lib');

// Records of any CRM module, standard or custom, addressed by the module API name.
// https://www.zoho.com/crm/developer/docs/api/v8/get-records.html
const RECORDS_API_VERSION = 'v8';

// The most one page of records or search results can hold.
const PER_PAGE = 200;

// GET /{module} takes at most this many names in the mandatory `fields` parameter.
const MAX_LISTED_FIELDS = 50;

const DEFAULT_CACHE_TTL = 2 * 60 * 1000;

const userRef = title => ({
    type: 'object',
    title,
    properties: {
        id: { type: 'string', title: `${title}.ID`, example: '4876876000000306001' },
        name: { type: 'string', title: `${title}.Name`, example: 'John Smith' },
        email: { type: 'string', title: `${title}.Email`, example: 'john@example.com' }
    }
});

// Fields every record carries. The fields of the selected module are read from its metadata.
const COMMON_FIELDS = {
    id: { type: 'string', title: 'Record ID', example: '4876876000000624001' },
    Owner: userRef('Owner'),
    Created_By: userRef('Created By'),
    Modified_By: userRef('Modified By'),
    Created_Time: { type: 'string', title: 'Created Time', example: '2026-08-20T08:30:00+00:00' },
    Modified_Time: { type: 'string', title: 'Modified Time', example: '2026-09-01T11:47:52+00:00' }
};

const makeClient = context => new ZohoClient(context, undefined, { apiVersion: RECORDS_API_VERSION });

/**
 * Metadata is organization specific and the inspector asks for it in bursts, so it is cached per
 * connected Zoho user.
 * @param {Object} context
 * @param {string} name
 * @param {Function} load
 * @returns {Promise<*>}
 */
const cached = async (context, name, load) => {

    const tokenHash = crypto.createHash('sha256').update(String(context.auth?.accessToken)).digest('hex');
    const key = `zoho-crm-metadata:${context.profileInfo?.id || tokenHash}:${name}`;
    let lock;
    try {
        lock = await context.lock(key);
        const hit = await context.staticCache.get(key);
        if (hit) {
            return hit;
        }
        const value = await load();
        await context.staticCache.set(key, value, context.config?.listCacheTTL || DEFAULT_CACHE_TTL);
        return value;
    } finally {
        await lock?.unlock();
    }
};

/**
 * The module goes into the request path, so only an API name is let through.
 * @param {Object} context
 * @param {string} moduleName
 * @returns {string}
 */
const assertModule = (context, moduleName) => {

    if (!moduleName) {
        throw new context.CancelError('Module is required!');
    }
    if (!/^\w+$/.test(moduleName)) {
        throw new context.CancelError(
            `"${moduleName}" is not a module API name. Use the API name, for example "Sales_Orders", not "Sales Orders".`
        );
    }
    return moduleName;
};

const getModules = context => cached(context, 'modules', async () => {

    return (await lib.getModules(makeClient(context))).filter(module => module.api_supported);
});

const getFields = (context, moduleName) => cached(context, `fields:${moduleName}`, async () => {

    return (await makeClient(context).getFields(moduleName)) || [];
});

/**
 * Zoho reports a refused record as `{ data: [{ code, message, details }] }`, where only the details
 * name the field. All three go into the message, otherwise the user reads just "invalid data".
 * @param {*} err Error of ZohoClient.
 * @returns {*}
 */
const explainError = err => {

    const item = Array.isArray(err?.data) ? err.data[0] : err?.data;
    if (!item?.code) {
        return err;
    }
    const details = item.details && Object.keys(item.details).length ? ` ${JSON.stringify(item.details)}` : '';
    const error = new Error(`${item.code}: ${item.message}${details}`);
    error.code = item.code;
    error.data = item;
    if (err.statusCode) {
        error.statusCode = err.statusCode;
    }
    return error;
};

const parseJson = (context, field, value) => {

    try {
        return JSON.parse(value);
    } catch (err) {
        throw new context.CancelError(`The value of the field ${field.api_name} must be valid JSON.`);
    }
};

const splitList = value => String(value).split(',').map(item => item.trim()).filter(Boolean);

/**
 * Converts a value entered in the inspector (mostly a string) to the type Zoho expects for the
 * field. Zoho refuses "true" in a checkbox, a number in a text field and a date with milliseconds.
 * @param {Object} context
 * @param {Object} field Field metadata.
 * @param {*} value
 * @returns {*}
 */
const toFieldValue = (context, field, value) => {

    const { api_name: name, data_type: dataType, json_type: jsonType } = field;
    const invalid = expected => new context.CancelError(`The value of the field ${name} must be ${expected}: ${value}`);

    if (value === null || value === 'null') {
        return null;
    }

    if (jsonType === 'boolean') {
        const text = String(value).trim().toLowerCase();
        if (!['true', 'false'].includes(text)) {
            throw invalid('true or false');
        }
        return text === 'true';
    }

    if (jsonType === 'integer' || jsonType === 'double') {
        const number = Number(value);
        if (!Number.isFinite(number) || String(value).trim() === '') {
            throw invalid('a number');
        }
        return number;
    }

    if (jsonType === 'jsonobject') {
        if (typeof value === 'object') {
            return value;
        }
        const text = String(value).trim();
        if (text.startsWith('{')) {
            return parseJson(context, field, text);
        }
        if (dataType.includes('lookup')) {
            return { id: text };
        }
        return parseJson(context, field, text);
    }

    if (jsonType === 'jsonarray') {
        let list = value;
        if (typeof value === 'string') {
            const isList = name === 'Tag' || dataType === 'multiselectpicklist';
            list = value.trim().startsWith('[') || !isList ? parseJson(context, field, value) : splitList(value);
        }
        if (!Array.isArray(list)) {
            throw invalid('a list');
        }
        return name === 'Tag' ? list.map(tag => (typeof tag === 'object' ? tag : { name: String(tag) })) : list;
    }

    if (dataType === 'date' || dataType === 'datetime') {
        if (!/^\d{4}-\d{2}-\d{2}/.test(value) || Number.isNaN(Date.parse(value))) {
            throw invalid('an ISO 8601 date');
        }
        return dataType === 'date' ? lib.formatDate(value) : lib.formatDateTime(value);
    }

    return typeof value === 'object' ? JSON.stringify(value) : String(value);
};

const isEmpty = value => value === undefined || value === null || value === '';

const findField = (context, fields, moduleName, name) => {

    const field = fields.find(item => item.api_name === name);
    if (!field) {
        throw new context.CancelError(
            `The module ${moduleName} has no field with the API name "${name}". ` +
            'API names are listed in Zoho CRM under Setup > Developer Hub > APIs & SDKs > API Names.'
        );
    }
    return field;
};

/**
 * Builds the record from the rows of the Fields input. Zoho answers SUCCESS to a field it does not
 * know or cannot write and drops the value (checked live 2026-12-22), so such a field is refused
 * here.
 * @param {Object} context
 * @param {string} moduleName
 * @param {{ AND: Array<{ name: string, value: * }> }} input
 * @param {'api_create'|'api_update'} operation
 * @returns {Promise<Object>}
 */
const buildRecord = async (context, moduleName, input, operation) => {

    const rows = (input?.AND || []).filter(row => row?.name && !isEmpty(row.value));
    if (!rows.length) {
        throw new context.CancelError('Fields is required! Add at least one field with a value.');
    }

    const fields = await getFields(context, moduleName);
    return rows.reduce((record, { name, value }) => {
        const field = findField(context, fields, moduleName, name);
        if (field.operation_type?.[operation] === false) {
            throw new context.CancelError(`The field ${name} of the module ${moduleName} is read-only.`);
        }
        record[name] = toFieldValue(context, field, value);
        return record;
    }, {});
};

/**
 * Search criteria from the rows of the Filters input, null without any.
 * @param {Object} context
 * @param {string} moduleName
 * @param {{ AND: Array<{ name: string, operator: string, value: * }> }} input
 * @returns {Promise<string|null>}
 */
const buildFilterCriteria = async (context, moduleName, input) => {

    const rows = (input?.AND || []).filter(row => row?.name);
    if (!rows.length) {
        return null;
    }
    const fields = await getFields(context, moduleName);
    return lib.buildCriteria(rows.map(({ name, operator, value }) => {
        // A filter left out silently would return records the user did not ask for.
        if (isEmpty(value)) {
            throw new context.CancelError(`The filter on the field ${name} has no value.`);
        }
        const field = findField(context, fields, moduleName, name);
        // A lookup is compared by the ID of the record, a list by one of its values.
        const typed = ['jsonobject', 'jsonarray'].includes(field.json_type)
            ? value
            : toFieldValue(context, field, value);
        return `(${name}:${operator || 'equals'}:${lib.escapeCriteriaValue(typed)})`;
    }));
};

/**
 * One record with all its fields, null when it does not exist (Zoho answers 204).
 * @param {Object} context
 * @param {string} moduleName
 * @param {string} recordId
 * @returns {Promise<Object|null>}
 */
const getRecord = async (context, moduleName, recordId) => {

    return makeClient(context).getRecord(moduleName, encodeURIComponent(recordId));
};

/**
 * First page of the records of a module, newest first by `sortBy`.
 * @param {Object} context
 * @param {string} moduleName
 * @param {{ fields: Array<string>, sortBy?: string, perPage?: number }} options
 * @returns {Promise<Array<Object>>}
 */
const listRecords = async (context, moduleName, { fields, sortBy = 'Created_Time', perPage = PER_PAGE }) => {

    const client = makeClient(context);
    const response = await client.request('GET', client.path(`/${moduleName}`), {
        // eslint-disable-next-line camelcase
        params: { fields: fields.join(','), sort_by: sortBy, sort_order: 'desc', per_page: perPage }
    });
    return Array.isArray(response?.data) ? response.data : [];
};

/**
 * First page of the records matching the criteria, or of all records of the module without any.
 * @param {Object} context
 * @param {string} moduleName
 * @param {string|null} criteria
 * @returns {Promise<Array<Object>>}
 */
const findRecords = async (context, moduleName, criteria) => {

    if (!criteria) {
        const names = (await getFields(context, moduleName)).map(field => field.api_name);
        // The limit must not drop the fields every record is described with.
        const first = Object.keys(COMMON_FIELDS).filter(name => names.includes(name));
        const fields = [...first, ...names.filter(name => !first.includes(name))].slice(0, MAX_LISTED_FIELDS);
        return listRecords(context, moduleName, { fields });
    }
    const client = makeClient(context);
    const response = await client.request('GET', client.path(`/${moduleName}/search`), {
        // eslint-disable-next-line camelcase
        params: { criteria, per_page: PER_PAGE }
    });
    return Array.isArray(response?.data) ? response.data : [];
};

/**
 * JSON schema of a field value as Zoho returns it.
 * @param {Object} field Field metadata.
 * @param {string} title
 * @returns {Object}
 */
const fieldSchema = (field, title) => {

    switch (field.json_type) {
        case 'boolean':
            return { type: 'boolean', title };
        case 'integer':
            return { type: 'integer', title };
        case 'double':
            return { type: 'number', title };
        case 'jsonarray':
            return {
                type: 'array',
                title,
                items: { type: field.data_type === 'multiselectpicklist' ? 'string' : 'object' }
            };
        case 'jsonobject':
            return field.data_type.includes('lookup') ? {
                type: 'object',
                title,
                properties: {
                    id: { type: 'string', title: `${title}.ID` },
                    name: { type: 'string', title: `${title}.Name` }
                }
            } : { type: 'object', title };
        default:
            return { type: 'string', title };
    }
};

/**
 * Schema properties of a record for the output port: the common fields and the fields of the module,
 * custom ones included. Without a module, or when its metadata cannot be read, the common fields.
 * @param {Object} context
 * @param {string} [moduleName]
 * @returns {Promise<Object>}
 */
const recordProperties = async (context, moduleName) => {

    let fields = [];
    try {
        fields = await getFields(context, assertModule(context, moduleName));
    } catch (err) {
        await context.log({ step: 'Fields of the module could not be read', module: moduleName, error: err.message });
    }
    return fields.reduce((properties, field) => {
        if (!properties[field.api_name]) {
            const title = field.display_label || field.field_label || field.api_name;
            properties[field.api_name] = fieldSchema(field, title);
        }
        return properties;
    }, { ...COMMON_FIELDS });
};

/**
 * Creates, updates or deletes one record and returns the `details` Zoho answers with.
 * @param {Object} context
 * @param {'POST'|'PUT'|'DELETE'} method
 * @param {string} path Path after the version, e.g. '/Leads/123'.
 * @param {Object} [record]
 * @returns {Promise<Object>}
 */
const writeRecord = async (context, method, path, record) => {

    const client = makeClient(context);
    try {
        const options = record ? { data: { data: [record] } } : {};
        const result = await client.executeBulkRequest(method, client.path(path), 'data', options);
        if (!result) {
            throw new Error('Zoho returned no result for the record.');
        }
        return result.details || {};
    } catch (err) {
        throw explainError(err);
    }
};

module.exports = {
    PER_PAGE,
    COMMON_FIELDS,
    makeClient,
    assertModule,
    getModules,
    getFields,
    explainError,
    toFieldValue,
    buildRecord,
    buildFilterCriteria,
    getRecord,
    listRecords,
    findRecords,
    recordProperties,
    writeRecord
};
