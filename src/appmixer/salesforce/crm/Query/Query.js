const commons = require('../lib');

module.exports = {

    async receive(context) {

        const { query, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return getOutputPortOptions(context, outputType, query);
        }

        const params = {
            q: query
        };

        const { data } = await commons.api.salesForceRq(context, {
            action: `query?${new URLSearchParams(params).toString()}`
        });

        if (data.records && data.records.length) {
            return commons.sendArrayOutput({
                context,
                outputPortName: 'out',
                outputType,
                records: data.records
            });
        } else {

            // no records found
            /* example
            {
                "totalSize": 0,
                "done": true,
                "records": []
              }
             */
            await context.log({ stage: 'Empty result response', response: data });
            return context.sendJson(data, 'emptyResult');
        }
    },

    parseSelectFields
};

const getOutputPortOptions = async (context, outputType, query) => {

    const properties = toSchemaProperties(parseSelectFields(query));

    if (outputType === 'object') {
        const options = Object.entries(properties).map(([key, schema]) => {
            const option = { label: key, value: key };
            if (schema.type === 'object') {
                option.schema = schema;
            }
            return option;
        });
        return context.sendJson(options, 'out');
    } else if (outputType === 'array') {
        return context.sendJson([{
            label: 'Result',
            value: 'result',
            schema: { type: 'array', items: { type: 'object', properties } }
        }], 'out');
    } else {
        // file
        return context.sendJson([{ label: 'File ID', value: 'fileId' }], 'out');
    }
};

// Functions whose result keeps the name of the field they wrap. Any other function (COUNT, SUM, MAX,
// CALENDAR_YEAR, ...) without an alias is returned by Salesforce as expr0, expr1, ...
const FIELD_NAMED_FUNCTIONS = ['tolabel', 'convertcurrency', 'format'];
const FIELD_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Split a string on a separator that is outside parentheses and quotes.
 * @param {string} text
 * @param {RegExp} separator - matched at each top-level position
 * @param {boolean} firstOnly - stop at the first match
 * @return {Array<string>}
 */
const splitTopLevel = (text, separator, firstOnly = false) => {

    const parts = [];
    let depth = 0;
    let quote = null;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quote) {
            if (char === '\\') {
                i++;
            } else if (char === quote) {
                quote = null;
            }
            continue;
        }
        if (char === '\'' || char === '"') {
            quote = char;
        } else if (char === '(') {
            depth++;
        } else if (char === ')') {
            depth--;
        } else if (depth === 0) {
            const match = text.slice(i).match(separator);
            if (match && (i === 0 || !/[A-Za-z0-9_]/.test(text[i - 1]) || match[0][0] === ',')) {
                parts.push(text.slice(start, i));
                start = i + match[0].length;
                i = start - 1;
                if (firstOnly) break;
            }
        }
    }
    parts.push(text.slice(start));
    return parts;
};

/**
 * Field paths of the records a SOQL query returns, read from its SELECT list:
 * 'Id', 'Account.Name' (relationship field), an alias, 'expr0' (unaliased aggregate),
 * the relationship name of a subquery. FIELDS(...) and anything that is not a plain
 * field path (e.g. a variable in the select list) give no field.
 * @param {string} query
 * @return {Array<string>}
 */
function parseSelectFields(query) {

    if (typeof query !== 'string') return [];
    const select = query.trim().match(/^select\s+([\s\S]*)$/i);
    if (!select) return [];
    const [selectList] = splitTopLevel(select[1], /^from\s/i, true);

    const fields = [];
    let exprIndex = 0;
    for (const raw of splitTopLevel(selectList, /^,/)) {
        const item = raw.trim().replace(/\s+/g, ' ');
        if (!item) continue;

        // Subquery: (SELECT ... FROM Contacts) is returned under the relationship name.
        if (item.startsWith('(')) {
            const relationship = item.match(/\bfrom\s+([A-Za-z_][A-Za-z0-9_]*)/i);
            if (relationship) fields.push(relationship[1]);
            continue;
        }

        // TYPEOF What WHEN ... END is returned under the polymorphic field name.
        const typeOf = item.match(/^typeof ([A-Za-z_][A-Za-z0-9_]*) /i);
        if (typeOf) {
            fields.push(typeOf[1]);
            continue;
        }

        // Function call, optionally aliased: COUNT(Id) cnt, toLabel(Status), MAX(Amount).
        const call = item.match(/^([A-Za-z_][A-Za-z0-9_]*)\s?\(([\s\S]*)\)(?: ([A-Za-z_][A-Za-z0-9_]*))?$/);
        if (call) {
            const [, fn, args, alias] = call;
            const name = fn.toLowerCase();
            if (name === 'fields') continue;
            if (alias) {
                fields.push(alias);
            } else if (FIELD_NAMED_FUNCTIONS.includes(name)) {
                const inner = args.trim();
                if (FIELD_PATH.test(inner)) fields.push(inner);
            } else {
                fields.push('expr' + exprIndex++);
            }
            continue;
        }

        // Plain field path, optionally aliased (aggregate queries).
        const [path, alias] = item.split(' ');
        if (alias && IDENTIFIER.test(alias) && FIELD_PATH.test(path)) {
            fields.push(alias);
        } else if (!alias && FIELD_PATH.test(path)) {
            fields.push(path);
        }
    }
    return [...new Set(fields)];
}

/**
 * Turn field paths into JSON schema properties. Relationship paths ('Account.Owner.Name')
 * become nested objects, the way Salesforce returns them; nested titles are prefixed
 * with the parent title.
 * @param {Array<string>} fields
 * @return {Object}
 */
const toSchemaProperties = (fields) => {

    const properties = {};
    for (const field of fields) {
        let level = properties;
        let title = '';
        const segments = field.split('.');
        segments.forEach((segment, index) => {
            title = title ? `${title}.${segment}` : segment;
            if (index === segments.length - 1) {
                if (!level[segment]) level[segment] = { title };
                return;
            }
            if (!level[segment] || level[segment].type !== 'object') {
                level[segment] = { type: 'object', title, properties: {} };
            }
            level = level[segment].properties;
        });
    }
    return properties;
};
