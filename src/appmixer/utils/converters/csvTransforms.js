const { parse } = require('csv-parse');
const { Transform } = require('stream');

const PARSE_FLOAT_TEST = /^[-+]?\d+(?:\.\d*)?(?:[eE]\+\d+)?$|^(?:\d+)?\.\d+(?:e+\d+)?$|^[-+]?Infinity$|^[-+]?NaN$/;

/**
 * Turn a text cell into a boolean or a number when it reads as one; otherwise keep the text.
 * Shared by the CSV parser and the HTML table reader so both produce the same JSON types.
 */
function castValue(value) {
    const str = value?.toLowerCase();
    if (str === 'true') return true;
    if (str === 'false') return false;
    if (PARSE_FLOAT_TEST.test(value)) {
        return parseFloat(value);
    }
    return value;
}

const JSON_ARRAY_EXAMPLE = '[{"name":"Alice","age":30},{"name":"Bob","age":25}]';

function describeJsonValue(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'an array';
    if (typeof value === 'object') return 'an object';
    return `a ${typeof value}`;
}

/**
 * JSON2CSV reads the file with JSONStream.parse('*'), which also matches the values of a top-level
 * object, so an object (or a scalar) used to produce a CSV of empty or meaningless rows.
 * This guard looks at the first non-whitespace character of the file and fails when it is not '['.
 * @param {function(string): Error} createError builds the error to fail with (e.g. a CancelError)
 */
function jsonArrayGuard(createError) {
    return new Transform({
        transform(chunk, encoding, callback) {
            if (!this.checked) {
                const text = chunk.toString('utf8').replace(/^\uFEFF/, '').trimStart();
                if (text) {
                    this.checked = true;
                    if (text[0] !== '[') {
                        const found = text[0] === '{' ? 'a JSON object' : 'no JSON array';
                        return callback(createError(
                            `The file must contain a JSON array of objects, e.g. ${JSON_ARRAY_EXAMPLE}, ` +
                            `but it contains ${found}. To convert a single object, wrap it in [ ].`
                        ));
                    }
                }
            }
            callback(null, chunk);
        }
    });
}

/**
 * Fails when an item of the JSON array is not an object (e.g. [1, 2] or [["a", "b"]]),
 * which would otherwise produce empty CSV rows.
 * @param {function(string): Error} createError builds the error to fail with (e.g. a CancelError)
 */
function jsonObjectItemGuard(createError) {
    let index = 0;
    return new Transform({
        objectMode: true,
        transform(item, encoding, callback) {
            index += 1;
            if (item === null || typeof item !== 'object' || Array.isArray(item)) {
                return callback(createError(
                    `The file must contain a JSON array of objects, e.g. ${JSON_ARRAY_EXAMPLE}, ` +
                    `but item ${index} is ${describeJsonValue(item)}.`
                ));
            }
            callback(null, item);
        }
    });
}

module.exports = {
    castValue,
    jsonArrayGuard,
    jsonObjectItemGuard,
    getCSVReadStream: function() {
        return parse({
            bom: true,
            cast: castValue,
            trim: true,
            relax_column_count: true,
            cast_date: true,
            columns: function(header) {
                // convert header line back to string to prevent CSV_INVALID_COLUMN_DEFINITION exception
                return header.map(item => item + '');
            }
        });
    },
    csvToJsonTransform: function() {
        return new Transform({
            writableObjectMode: true,
            readableObjectMode: false,
            transform(chunk, encoding, callback) {
                try {
                    const prefix = this.firstCharWritten ? ',' : '[';
                    this.firstCharWritten = true;
                    this.push(`${prefix}${JSON.stringify(chunk, '\t', 4)}`);
                    callback();
                } catch (err) {
                    callback(new Error('Error transforming CSV to JSON: ' + err.message));
                }
            },
            final(callback) {
                if (!this.firstCharWritten) {
                    this.push('['); // empty csv file
                }
                this.push(']');
                callback();
            }
        });
    },

    jsonToCsvTransform: function(delimiter = ',') {
        return new Transform({
            writableObjectMode: true,
            readableObjectMode: false,
            transform(chunk, encoding, callback) {
                try {
                    if (!this.headerWritten) {

                        this.push(Object.keys(chunk).join(delimiter));
                        this.push('\n');
                        this.headerWritten = true;
                    }
                    this.push(Object.values(chunk).map(item => {
                        if (typeof item === 'string' && item.includes(delimiter)) {
                            return `"${item}"`;
                        }
                        return item;
                    }).join(delimiter));
                    this.push('\n');
                    callback();
                } catch (err) {
                    callback(new Error('Error transforming CSV to JSON: ' + err.message));
                }
            },
            final(callback) {
                if (this.headerWritten) {
                    this.push(']');
                }
                callback();
            }
        });
    }

};
