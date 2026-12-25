'use strict';

const assert = require('assert');
const path = require('path');
const { createMockContext } = require('../utils');

const Assert = require(path.join(__dirname, '../../src/appmixer/utils/test/Assert/Assert.js'));

describe('utils.test.Assert', function() {

    let context;

    beforeEach(function() {
        context = createMockContext();
        context.sendJson = (data, port) => ({ data, port });
    });

    const run = (rows) => {
        context.messages = { in: { content: { expression: { AND: rows } } } };
        return Assert.receive(context).data;
    };

    it('reports a missing assertion type instead of a TypeError', function() {

        const result = run([{ field: 'abc', type: 'string' }]);

        assert.deepStrictEqual(result.success, []);
        assert.deepStrictEqual(result.error, ['Assertion type is not selected for field abc']);
    });

    it('still checks equal and expected type', function() {

        const result = run([{ field: 'abc', assertion: 'equal', expected: 'abc', type: 'string' }]);

        assert.deepStrictEqual(result.error, []);
        assert.deepStrictEqual(result.success, ['abc equals abc', 'abc is type of string']);
    });
});
