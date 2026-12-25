'use strict';

const commons = require('../../jira-commons');

const excludeFields = ['components', 'issuetype', 'attachment', 'issuelinks', 'project'];

function createMetaToInspector(fields) {

    const inspector = commons.toInspector(fields, excludeFields);

    // The Labels multiselect offers only labels that already exist in Jira.
    // Additional Labels takes new ones too; CreateIssue merges both into `labels`.
    if (inspector.inputs.labels) {
        inspector.schema.properties.additionalLabels = { type: 'string' };
        inspector.inputs.additionalLabels = {
            label: 'Additional Labels',
            type: 'text',
            index: inspector.inputs.labels.index + 0.5,
            tooltip: 'Comma-separated labels to add to the issue, including labels that do not exist ' +
                'in Jira yet, e.g. <code>customer-request, urgent</code>. They are added to the labels ' +
                'selected in Labels.'
        };
    }

    return inspector;
}

function updateMetaToInspector(fields) {

    const inspector = commons.toInspector(fields, excludeFields, 2);

    inspector.schema.properties['id'] = { type: 'string' };
    inspector.schema.properties['status'] = { type: 'string' };
    inspector.schema.required = ['id'];
    inspector.inputs.id = {
        label: 'Issue Key or ID',
        type: 'text',
        tooltip: 'The Key or ID of the issue',
        index: 0
    };

    inspector.inputs.status = {
        label: 'Status',
        type: 'text',
        tooltip: 'The status can only be selected from the list of available options after entering the Issue ID or Key, as the status is dependent on the specific issue. Alternatively, you may directly enter the status ID.',
        index: 1,
        source: {
            url: '/component/appmixer/jira/issues/GetIssueTransitions?outPort=out',
            data: {
                messages: {
                    'in/id': 'inputs/in/id'
                },
                properties: {
                    variablesFetch: true
                },
                transform: './GetIssueTransitions#transitionsToSelectArray'
            }
        }
    };

    return inspector;
}

module.exports = {

    async receive(context) {

        const { profileInfo: { apiUrl } } = context;

        let { project, issueType } = context.messages.in.content;

        if (!project) {
            const projects = await commons.pager({
                endpoint: `${apiUrl}project/search`,
                context,
                key: 'values',
                params: { maxResults: 100 }
            });

            return context.sendJson(projects, 'out');
        }

        if (!issueType) {
            const issueTypes = await commons.pager({
                endpoint: `${apiUrl}issue/createmeta/${project}/issuetypes`,
                context,
                key: 'issueTypes',
                params: { maxResults: 100 }
            });

            return context.sendJson(issueTypes || [], 'out');
        }

        const fields = await commons.pager({
            endpoint: `${apiUrl}issue/createmeta/${project}/issuetypes/${issueType}`,
            context,
            key: 'fields',
            params: { maxResults: 100 }
        });

        if (!fields || fields.length === 0) {
            return context.sendJson([], 'out');
        }

        const fieldsModified = fields.reduce((acc, field) => {
            const { fieldId, ...rest } = field;
            acc[fieldId] = rest;
            return acc;
        }, {});

        return context.sendJson(fieldsModified, 'out');
    },

    projectsToSelectArray(projects) {

        if (Array.isArray(projects)) {
            return projects.map(p => ({ label: p.name, value: p.id }));
        }

        return [];
    },

    issueTypesToSelectArray(issueTypes) {

        if (Array.isArray(issueTypes)) {
            return issueTypes.map(it => ({ content: it.name, value: it.id }));
        }

        return [];
    },

    createMetaToInspector,
    updateMetaToInspector
};
