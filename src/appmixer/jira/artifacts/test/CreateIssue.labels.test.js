'use strict';

const assert = require('assert');
const CreateIssue = require('../../issues/CreateIssue/CreateIssue');
const IssueMetadata = require('../../issues/IssueMetadata/IssueMetadata');

function createContext(content) {

    const calls = [];
    const sent = [];
    return {
        calls,
        sent,
        auth: { accessToken: 'token-123' },
        profileInfo: { apiUrl: 'https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/' },
        properties: { project: '10000', issueType: '10002' },
        messages: { in: { content } },
        httpRequest: async (options) => {
            calls.push(options);
            return { data: { id: '10100', key: 'PROJ-1' } };
        },
        sendJson: async (data, port) => {
            sent.push({ data, port });
        }
    };
}

describe('jira CreateIssue labels', () => {

    it('sends Additional Labels (labels not yet in Jira) together with the selected labels', async () => {

        const context = createContext({
            summary: 'Customer request',
            labels: ['Urgent'],
            additionalLabels: 'customer-request, new-label ,Urgent,'
        });

        await CreateIssue.receive(context);

        assert.strictEqual(context.calls.length, 1);
        const { fields } = context.calls[0].data;
        assert.deepStrictEqual(fields.labels, ['Urgent', 'customer-request', 'new-label']);
        assert.strictEqual(fields.additionalLabels, undefined);
        assert.deepStrictEqual(context.sent[0], { data: { id: '10100', key: 'PROJ-1' }, port: 'out' });
    });

    it('accepts Additional Labels without selected labels and labels as a comma-separated string', () => {

        assert.deepStrictEqual(
            CreateIssue.mergeLabels({ additionalLabels: 'a,b' }),
            { labels: ['a', 'b'] }
        );
        assert.deepStrictEqual(
            CreateIssue.mergeLabels({ labels: 'a, b', additionalLabels: 'c' }),
            { labels: ['a', 'b', 'c'] }
        );
    });

    it('leaves the issue unchanged when no Additional Labels are given', () => {

        assert.deepStrictEqual(CreateIssue.mergeLabels({ summary: 'x' }), { summary: 'x' });
        assert.deepStrictEqual(CreateIssue.mergeLabels({ labels: ['a'], additionalLabels: '' }), { labels: ['a'] });
    });
});

describe('jira IssueMetadata createMetaToInspector', () => {

    const summary = { name: 'Summary', required: true, schema: { type: 'string' } };
    const labels = {
        name: 'Labels',
        required: false,
        schema: { type: 'array', items: 'string' },
        autoCompleteUrl: 'https://example.atlassian.net/rest/api/1.0/labels/suggest?query='
    };

    it('adds Additional Labels right after Labels when the issue type has labels', () => {

        const inspector = IssueMetadata.createMetaToInspector({ summary, labels });

        assert.strictEqual(inspector.inputs.labels.type, 'multiselect');
        assert.strictEqual(inspector.inputs.additionalLabels.type, 'text');
        assert.strictEqual(inspector.inputs.additionalLabels.index, inspector.inputs.labels.index + 0.5);
        assert.deepStrictEqual(inspector.schema.properties.additionalLabels, { type: 'string' });
        assert.ok(!inspector.schema.required.includes('additionalLabels'));
    });

    it('does not add Additional Labels when the issue type has no labels field', () => {

        const inspector = IssueMetadata.createMetaToInspector({ summary });

        assert.strictEqual(inspector.inputs.additionalLabels, undefined);
        assert.strictEqual(inspector.schema.properties.additionalLabels, undefined);
    });
});
