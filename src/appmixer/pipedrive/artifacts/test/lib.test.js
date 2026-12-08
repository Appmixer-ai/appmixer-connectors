const assert = require('assert');
const { normalizeMultiselectInput, resolveApiUrl } = require('../../lib');

// Mock context for testing
const mockContext = {
    CancelError: class extends Error {
        constructor(message) {
            super(message);
            this.name = 'CancelError';
        }
    }
};

describe('Pipedrive lib', () => {

    describe('resolveApiUrl', () => {

        it('resolves a relative path against https://api.pipedrive.com/v1', () => {
            assert.strictEqual(resolveApiUrl(mockContext, '/deals'), 'https://api.pipedrive.com/v1/deals');
            assert.strictEqual(resolveApiUrl(mockContext, 'deals?limit=1'), 'https://api.pipedrive.com/v1/deals?limit=1');
        });

        it('accepts a full URL on api.pipedrive.com', () => {
            assert.strictEqual(
                resolveApiUrl(mockContext, 'https://api.pipedrive.com/api/v2/deals'),
                'https://api.pipedrive.com/api/v2/deals'
            );
        });

        it('rejects other hosts, http, credentials and protocol-relative URLs', () => {
            [
                'https://evil.example/x',
                'http://api.pipedrive.com/v1/deals',
                'https://api.pipedrive.com.evil.example/v1/deals',
                'https://user:pass@api.pipedrive.com/v1/deals',
                '//evil.example/x',
                'javascript:alert(1)'
            ].forEach(url => {
                assert.throws(() => resolveApiUrl(mockContext, url), { name: 'CancelError' }, url);
            });
        });
    });

    describe('normalizeMultiselectInput', () => {

        it('should return array as-is when input is already an array', () => {
            const input = ['custom_fields', 'notes'];
            const result = normalizeMultiselectInput(input, mockContext, 'fields');
            assert.deepStrictEqual(result, ['custom_fields', 'notes']);
            assert.strictEqual(result, input); // Should be the same reference
        });

        it('should handle single string value or comma-separated string', () => {
            // Single value without commas
            assert.deepStrictEqual(
                normalizeMultiselectInput('custom_fields', mockContext, 'fields'),
                ['custom_fields']
            );
            assert.deepStrictEqual(
                normalizeMultiselectInput(' notes ', mockContext, 'fields'),
                ['notes']
            );
            assert.deepStrictEqual(
                normalizeMultiselectInput('title', mockContext, 'fields'),
                ['title']
            );

            // Comma-separated values
            assert.deepStrictEqual(
                normalizeMultiselectInput('custom_fields,notes', mockContext, 'fields'),
                ['custom_fields', 'notes']
            );
            assert.deepStrictEqual(
                normalizeMultiselectInput('custom_fields, notes, title', mockContext, 'fields'),
                ['custom_fields', 'notes', 'title']
            );
            assert.deepStrictEqual(
                normalizeMultiselectInput(' custom_fields , notes , title ', mockContext, 'fields'),
                ['custom_fields', 'notes', 'title']
            );
        });

        it('should filter out empty strings after splitting', () => {
            assert.deepStrictEqual(
                normalizeMultiselectInput('custom_fields,,notes', mockContext, 'fields'),
                ['custom_fields', 'notes']
            );
            assert.deepStrictEqual(
                normalizeMultiselectInput('custom_fields, , notes', mockContext, 'fields'),
                ['custom_fields', 'notes']
            );
            assert.deepStrictEqual(
                normalizeMultiselectInput(',', mockContext, 'fields'),
                []
            );
        });

        it('should throw error for invalid input types', () => {
            assert.throws(() => {
                normalizeMultiselectInput(123, mockContext, 'fields');
            }, /fields must be a string or an array/);

            assert.throws(() => {
                normalizeMultiselectInput(true, mockContext, 'fields');
            }, /fields must be a string or an array/);

            assert.throws(() => {
                normalizeMultiselectInput(null, mockContext, 'fields');
            }, /fields must be a string or an array/);
        });

        it('should handle edge cases', () => {
            assert.deepStrictEqual(
                normalizeMultiselectInput('   ', mockContext, 'fields'),
                []
            );
            assert.deepStrictEqual(
                normalizeMultiselectInput('custom_fields,', mockContext, 'fields'),
                ['custom_fields']
            );
            assert.deepStrictEqual(
                normalizeMultiselectInput(',notes', mockContext, 'fields'),
                ['notes']
            );
        });
    });
});
