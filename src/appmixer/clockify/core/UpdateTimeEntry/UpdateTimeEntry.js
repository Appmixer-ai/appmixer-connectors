'use strict';

const lib = require('../../lib');

// PUT /time-entries/{id} replaces the time entry: a field left out of the body is cleared. The
// component reads the entry first and sends its current values for every field the user left empty.
function buildBody(context, current, content) {

    const interval = current.timeInterval || {};
    const body = {
        start: lib.toClockifyDate(context, content.start, 'Start') || interval.start,
        billable: current.billable,
        description: current.description,
        projectId: current.projectId,
        taskId: current.taskId,
        tagIds: current.tagIds || []
    };
    const end = lib.toClockifyDate(context, content.end, 'End') || interval.end;
    if (end) {
        body.end = end;
    }
    if (current.type === 'REGULAR' || current.type === 'BREAK') {
        body.type = current.type;
    }
    if (content.description) {
        body.description = content.description;
    }
    if (content.projectId) {
        body.projectId = content.projectId;
    }
    if (content.taskId) {
        body.taskId = content.taskId;
    }
    if (content.tagIds) {
        const tags = lib.normalizeMultiselectInput(content.tagIds, context, 'Tags');
        if (tags.length) {
            body.tagIds = tags;
        }
    }
    const billable = lib.toOptionalBoolean(content.billable);
    if (billable !== undefined) {
        body.billable = billable;
    }
    for (const key of Object.keys(body)) {
        if (body[key] === undefined || body[key] === null) {
            delete body[key];
        }
    }
    return body;
}

module.exports = {

    buildBody,

    async receive(context) {

        const content = context.messages.in.content;
        if (!content.timeEntryId) {
            throw new context.CancelError('Time Entry ID is required!');
        }

        const workspaceId = await lib.resolveWorkspaceId(context, content.workspaceId);
        const path = lib.workspacePath(workspaceId, 'time-entries', content.timeEntryId);
        const { data: current } = await lib.apiRequest(context, { path });

        await lib.apiRequest(context, { method: 'PUT', path, data: buildBody(context, current || {}, content) });
        return context.sendJson({}, 'out');
    }
};
