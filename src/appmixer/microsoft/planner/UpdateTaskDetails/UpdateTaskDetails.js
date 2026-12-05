'use strict';

const crypto = require('crypto');
const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { taskId, description, previewType, checklistItems, referenceUrls } = context.messages.in.content;

        if (!taskId) {
            throw new context.CancelError('Task ID is required!');
        }

        const body = {};
        if (description) {
            body.description = description;
        }
        if (previewType) {
            body.previewType = previewType;
        }

        // checklist and references are open types: the client picks the keys
        // (a GUID per checklist item, the encoded URL per reference).
        const checklist = {};
        for (const itemTitle of lib.splitLines(checklistItems)) {
            checklist[crypto.randomUUID()] = {
                '@odata.type': 'microsoft.graph.plannerChecklistItem',
                title: itemTitle,
                isChecked: false
            };
        }
        if (Object.keys(checklist).length) {
            body.checklist = checklist;
        }

        const references = {};
        for (const url of lib.splitLines(referenceUrls)) {
            let parsed;
            try {
                parsed = new URL(url);
            } catch (err) {
                throw new context.CancelError(`Reference URL is not a valid URL: ${url}`);
            }
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                throw new context.CancelError(`Reference URL must be an http or https URL: ${url}`);
            }
            references[lib.encodeReferenceKey(url)] = {
                '@odata.type': 'microsoft.graph.plannerExternalReference',
                alias: url,
                type: 'Other'
            };
        }
        if (Object.keys(references).length) {
            body.references = references;
        }

        if (Object.keys(body).length === 0) {
            throw new context.CancelError('Provide at least one field to update.');
        }

        await lib.patchWithEtag(context, `/planner/tasks/${encodeURIComponent(taskId)}/details`, body);

        return context.sendJson({}, 'out');
    }
};
