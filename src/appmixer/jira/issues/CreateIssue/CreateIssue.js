'use strict';

const commons = require('../../jira-commons');

function toLabelList(value) {

    if (value === undefined || value === null || value === '') {
        return [];
    }
    const items = Array.isArray(value) ? value : String(value).split(',');
    return items
        .map(item => (typeof item === 'string' ? item.trim() : item))
        .filter(item => item !== undefined && item !== null && item !== '');
}

// Merge Additional Labels (a comma-separated string, labels that may not exist in Jira yet)
// into the `labels` field. `labels` may arrive as an array or a comma-separated string
// from a variable.
function mergeLabels(issueInfo) {

    const { additionalLabels } = issueInfo;
    delete issueInfo.additionalLabels;

    if (issueInfo.labels === undefined && toLabelList(additionalLabels).length === 0) {
        return issueInfo;
    }

    const labels = [...new Set([...toLabelList(issueInfo.labels), ...toLabelList(additionalLabels)])];
    if (labels.length > 0) {
        issueInfo.labels = labels;
    } else {
        delete issueInfo.labels;
    }
    return issueInfo;
}

function buildIssue(issueInfo) {

    const {
        parent,
        issuetype,
        components,
        project,
        description,
        reporter,
        fixVersions,
        priority,
        security,
        environment,
        versions,
        assignee
    } = issueInfo;

    if (parent) {
        issueInfo.parent = { key: parent };
    }

    if (issuetype) {
        issueInfo.issuetype = { id: issuetype };
    }

    if (Array.isArray(components)) {
        issueInfo.components = components.map(component => ({ id: component }));
    }

    if (project) {
        issueInfo.project = { id: project };
    }

    if (description) {
        issueInfo.description = commons.buildDocType(description);
    }

    if (reporter) {
        issueInfo.reporter = { id: reporter };
    }

    if (Array.isArray(fixVersions)) {
        issueInfo.fixVersions = fixVersions.map(fixVersion => ({ id: fixVersion }));
    }

    if (priority) {
        issueInfo.priority = { id: priority };
    }

    if (security) {
        issueInfo.security = { id: security };
    }

    if (environment) {
        issueInfo.environment = commons.buildDocType(environment);
    }

    if (Array.isArray(versions)) {
        issueInfo.versions = versions.map(version => ({ id: version }));
    }

    if (assignee) {
        issueInfo.assignee = { id: assignee };
    }

    return {
        fields: issueInfo
    };
}

module.exports = {
    async receive(context) {

        const { profileInfo: { apiUrl } } = context;
        const { project, issueType } = context.properties;

        const issue = context.messages.in.content;
        issue.project = project;
        issue.issuetype = issueType;

        const hasCustomFields = Object.keys(issue).some(key => key.startsWith('customfield_'));
        if (hasCustomFields) {
            try {
                const fields = await commons.pager({
                    endpoint: `${apiUrl}issue/createmeta/${project}/issuetypes/${issueType}`,
                    context,
                    key: 'fields',
                    params: { maxResults: 100 }
                });
                if (fields && fields.length > 0) {
                    const fieldMeta = fields.reduce((acc, field) => {
                        acc[field.fieldId] = field;
                        return acc;
                    }, {});
                    commons.formatCustomFields(issue, fieldMeta);
                }
            } catch (e) {
                // If metadata fetch fails, custom fields will be passed as-is
            }
        }

        mergeLabels(issue);

        const result = await commons.post(`${apiUrl}issue`, context, buildIssue(issue));
        return context.sendJson(result, 'out');
    },

    mergeLabels
};
