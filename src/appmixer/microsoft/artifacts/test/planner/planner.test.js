'use strict';

const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../../test/utils.js');

const lib = require('../../../planner/lib.js');
const CreateTask = require('../../../planner/CreateTask/CreateTask.js');
const UpdateTask = require('../../../planner/UpdateTask/UpdateTask.js');
const UpdateTaskDetails = require('../../../planner/UpdateTaskDetails/UpdateTaskDetails.js');
const DeleteTask = require('../../../planner/DeleteTask/DeleteTask.js');
const FindTasks = require('../../../planner/FindTasks/FindTasks.js');
const GetTask = require('../../../planner/GetTask/GetTask.js');
const NewTask = require('../../../planner/NewTask/NewTask.js');
const TaskCompleted = require('../../../planner/TaskCompleted/TaskCompleted.js');
const MakeApiCall = require('../../../planner/MakeApiCall/MakeApiCall.js');
const ListBuckets = require('../../../planner/ListBuckets/ListBuckets.js');

const BASE = 'https://graph.microsoft.com/v1.0';

function graphError(status, code) {
    const error = new Error('Request failed with status code ' + status);
    error.response = { status, data: { error: { code, message: code + ' message' } }, headers: { 'request-id': 'req-1' } };
    return error;
}

describe('microsoft.planner', function() {

    let context;

    beforeEach(function() {
        context = testUtils.createMockContext();
        context.auth = { accessToken: 'token-1' };
        context.state = {};
        context.messages = { in: { content: {} } };
    });

    describe('lib.resolveApiUrl', function() {

        it('resolves relative paths against /v1.0 and keeps /v1.0 and /beta paths', function() {
            assert.equal(lib.resolveApiUrl(context, '/planner/plans/p1'), BASE + '/planner/plans/p1');
            assert.equal(lib.resolveApiUrl(context, 'me/planner/tasks'), BASE + '/me/planner/tasks');
            assert.equal(lib.resolveApiUrl(context, '/v1.0/me'), BASE + '/me');
            assert.equal(lib.resolveApiUrl(context, '/beta/me'), 'https://graph.microsoft.com/beta/me');
            assert.equal(lib.resolveApiUrl(context, 'https://graph.microsoft.com/v1.0/me'), BASE + '/me');
        });

        it('rejects other origins, protocol-relative input and credentials', function() {
            assert.throws(() => lib.resolveApiUrl(context, 'https://evil.example.com/v1.0/me'), /must target/);
            assert.throws(() => lib.resolveApiUrl(context, '//evil.example.com/x'), /must target/);
            assert.throws(() => lib.resolveApiUrl(context, 'https://graph.microsoft.com.evil.com/me'), /must target/);
            assert.throws(() => lib.resolveApiUrl(context, 'https://user:pw@graph.microsoft.com/v1.0/me'), /credentials/);
        });
    });

    describe('lib helpers', function() {

        it('kvToObject parses the Designer JSON object string and the row array', function() {
            assert.deepEqual(lib.kvToObject('{"If-Match":"W/\\"x\\""}'), { 'If-Match': 'W/"x"' });
            assert.deepEqual(lib.kvToObject([{ key: 'a', value: '1' }]), { a: '1' });
            assert.deepEqual(lib.kvToObject(''), {});
        });

        it('encodes reference keys the way Planner open types require', function() {
            assert.equal(
                lib.encodeReferenceKey('https://developer.microsoft.com/en-us/graph/graph-explorer'),
                'https%3A//developer%2Emicrosoft%2Ecom/en-us/graph/graph-explorer'
            );
            assert.equal(lib.encodeReferenceKey('http://a.b/c?x=1%20#top@'), 'http%3A//a%2Eb/c?x=1%2520%23top%40');
        });

        it('buildAssignments assigns and unassigns user IDs', function() {
            assert.equal(lib.buildAssignments('', undefined), undefined);
            assert.deepEqual(lib.buildAssignments('u1, u2\nu3', 'u4'), {
                u4: null,
                u1: { '@odata.type': '#microsoft.graph.plannerAssignment', orderHint: ' !' },
                u2: { '@odata.type': '#microsoft.graph.plannerAssignment', orderHint: ' !' },
                u3: { '@odata.type': '#microsoft.graph.plannerAssignment', orderHint: ' !' }
            });
        });

        it('mapTask drops @odata annotations and adds etag and assigneeIds', function() {
            const task = lib.mapTask({ '@odata.etag': 'W/"1"', '@odata.context': 'x', id: 't1', assignments: { u1: {}, u2: {} } });
            assert.deepEqual(task, { id: 't1', assignments: { u1: {}, u2: {} }, etag: 'W/"1"', assigneeIds: ['u1', 'u2'] });
        });

        it('surfaces the Graph error code and request id', async function() {
            context.httpRequest.rejects(graphError(403, 'Forbidden'));
            await assert.rejects(lib.request(context, { path: '/me' }), /Microsoft Graph error Forbidden: Forbidden message \(request-id: req-1\)/);
        });
    });

    describe('CreateTask', function() {

        it('requires Plan and Title', async function() {
            context.messages.in.content = { title: 'x' };
            await assert.rejects(CreateTask.receive(context), /Plan is required/);
            context.messages.in.content = { planId: 'p1' };
            await assert.rejects(CreateTask.receive(context), /Title is required/);
            assert.equal(context.httpRequest.callCount, 0);
        });

        it('posts the task with priority, dates and assignments', async function() {
            context.messages.in.content = {
                planId: 'p1', bucketId: 'b1', title: 'Write report', priority: 'important',
                dueDateTime: '2026-12-14T17:00:00Z', assigneeIds: 'u1,u2'
            };
            context.httpRequest.resolves({ data: { '@odata.etag': 'W/"1"', id: 't1', title: 'Write report', assignments: { u1: {}, u2: {} } } });

            await CreateTask.receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.equal(request.method, 'POST');
            assert.equal(request.url, BASE + '/planner/tasks');
            assert.equal(request.headers.Authorization, 'Bearer token-1');
            assert.equal(request.data.priority, 3);
            assert.equal(request.data.bucketId, 'b1');
            assert.equal(request.data.dueDateTime, '2026-12-14T17:00:00.000Z');
            assert.deepEqual(Object.keys(request.data.assignments), ['u1', 'u2']);
            assert.equal(context.httpRequest.callCount, 1);
            const output = context.sendJson.firstCall.args[0];
            assert.equal(output.id, 't1');
            assert.equal(output.etag, 'W/"1"');
            assert.deepEqual(output.assigneeIds, ['u1', 'u2']);
        });

        it('writes the description into the task details with the details ETag', async function() {
            context.messages.in.content = { planId: 'p1', title: 'Write report', description: 'Notes' };
            context.httpRequest.onCall(0).resolves({ data: { '@odata.etag': 'W/"1"', id: 't1' } });
            context.httpRequest.onCall(1).resolves({ data: { '@odata.etag': 'W/"d1"', id: 't1' } });
            context.httpRequest.onCall(2).resolves({ status: 204, data: '' });
            context.httpRequest.onCall(3).resolves({ data: { '@odata.etag': 'W/"2"', id: 't1', hasDescription: true } });

            await CreateTask.receive(context);

            const patch = context.httpRequest.getCall(2).args[0];
            assert.equal(patch.method, 'PATCH');
            assert.equal(patch.url, BASE + '/planner/tasks/t1/details');
            assert.equal(patch.headers['If-Match'], 'W/"d1"');
            assert.deepEqual(patch.data, { description: 'Notes' });
            assert.equal(context.sendJson.firstCall.args[0].hasDescription, true);
        });

        it('rejects an unknown priority', async function() {
            context.messages.in.content = { planId: 'p1', title: 'x', priority: 'critical' };
            await assert.rejects(CreateTask.receive(context), /Priority must be one of/);
        });
    });

    describe('UpdateTask', function() {

        it('needs at least one field', async function() {
            context.messages.in.content = { taskId: 't1' };
            await assert.rejects(UpdateTask.receive(context), /at least one field/);
        });

        it('patches with If-Match and retries once on 412', async function() {
            context.messages.in.content = { taskId: 't1', percentComplete: 100, unassignIds: 'u9' };
            context.httpRequest.onCall(0).resolves({ data: { '@odata.etag': 'W/"1"' } });
            context.httpRequest.onCall(1).rejects(graphError(412, 'PreconditionFailed'));
            context.httpRequest.onCall(2).resolves({ data: { '@odata.etag': 'W/"2"' } });
            context.httpRequest.onCall(3).resolves({ status: 204, data: '' });

            await UpdateTask.receive(context);

            assert.equal(context.httpRequest.getCall(1).args[0].headers['If-Match'], 'W/"1"');
            const retry = context.httpRequest.getCall(3).args[0];
            assert.equal(retry.method, 'PATCH');
            assert.equal(retry.headers['If-Match'], 'W/"2"');
            assert.deepEqual(retry.data, { percentComplete: 100, assignments: { u9: null } });
            assert.deepEqual(context.sendJson.firstCall.args, [{}, 'out']);
        });

        it('rejects a percent complete outside 0-100', async function() {
            context.messages.in.content = { taskId: 't1', percentComplete: 150 };
            await assert.rejects(UpdateTask.receive(context), /from 0 to 100/);
        });
    });

    describe('UpdateTaskDetails', function() {

        it('adds checklist items and references to the details', async function() {
            context.messages.in.content = {
                taskId: 't1',
                checklistItems: 'First\n\n Second ',
                referenceUrls: 'https://contoso.com/a.docx'
            };
            context.httpRequest.onCall(0).resolves({ data: { '@odata.etag': 'W/"d1"' } });
            context.httpRequest.onCall(1).resolves({ status: 204, data: '' });

            await UpdateTaskDetails.receive(context);

            const patch = context.httpRequest.getCall(1).args[0];
            assert.equal(patch.url, BASE + '/planner/tasks/t1/details');
            const items = Object.values(patch.data.checklist);
            assert.deepEqual(items.map(item => item.title), ['First', 'Second']);
            assert.ok(Object.keys(patch.data.checklist).every(key => /^[0-9a-f-]{36}$/.test(key)));
            assert.deepEqual(patch.data.references, {
                'https%3A//contoso%2Ecom/a%2Edocx': {
                    '@odata.type': 'microsoft.graph.plannerExternalReference',
                    alias: 'https://contoso.com/a.docx',
                    type: 'Other'
                }
            });
        });

        it('rejects a reference that is not http(s)', async function() {
            context.messages.in.content = { taskId: 't1', referenceUrls: 'ftp://x.y/z' };
            await assert.rejects(UpdateTaskDetails.receive(context), /http or https/);
        });
    });

    describe('DeleteTask', function() {

        it('deletes with the current ETag and returns an empty object', async function() {
            context.messages.in.content = { taskId: 't1' };
            context.httpRequest.onCall(0).resolves({ data: { '@odata.etag': 'W/"1"' } });
            context.httpRequest.onCall(1).resolves({ status: 204, data: '' });

            await DeleteTask.receive(context);

            const request = context.httpRequest.getCall(1).args[0];
            assert.equal(request.method, 'DELETE');
            assert.equal(request.headers['If-Match'], 'W/"1"');
            assert.deepEqual(context.sendJson.firstCall.args, [{}, 'out']);
        });
    });

    describe('GetTask', function() {

        it('adds the details when asked', async function() {
            context.messages.in.content = { taskId: 't1', includeDetails: true };
            context.httpRequest.onCall(0).resolves({ data: { '@odata.etag': 'W/"1"', id: 't1', assignments: {} } });
            context.httpRequest.onCall(1).resolves({ data: { '@odata.etag': 'W/"d1"', id: 't1', description: 'Notes' } });

            await GetTask.receive(context);

            assert.equal(context.httpRequest.getCall(1).args[0].url, BASE + '/planner/tasks/t1/details');
            const output = context.sendJson.firstCall.args[0];
            assert.equal(output.details.description, 'Notes');
            assert.equal(output.details.etag, 'W/"d1"');
        });
    });

    describe('FindTasks', function() {

        const tasks = [
            { id: 't1', title: 'Write report', percentComplete: 100, assignments: {} },
            { id: 't2', title: 'Review report', percentComplete: 50, assignments: {} },
            { id: 't3', title: 'Other', percentComplete: 0, assignments: {} }
        ];

        it('reads the tasks assigned to me without a plan or bucket', async function() {
            context.messages.in.content = { outputType: 'array' };
            context.httpRequest.resolves({ data: { value: tasks } });
            await FindTasks.receive(context);
            assert.equal(context.httpRequest.firstCall.args[0].url, BASE + '/me/planner/tasks');
            assert.equal(context.sendJson.firstCall.args[0].count, 3);
        });

        it('prefers the bucket over the plan and filters by title and status', async function() {
            context.messages.in.content = { planId: 'p1', bucketId: 'b1', title: 'REPORT', status: 'open', outputType: 'array' };
            context.httpRequest.resolves({ data: { value: tasks } });
            await FindTasks.receive(context);
            assert.equal(context.httpRequest.firstCall.args[0].url, BASE + '/planner/buckets/b1/tasks');
            assert.deepEqual(context.sendJson.firstCall.args[0].result.map(task => task.id), ['t2']);
        });

        it('uses the plan endpoint and sends notFound when nothing matches', async function() {
            context.messages.in.content = { planId: 'p1', status: 'completed', title: 'other', outputType: 'array' };
            context.httpRequest.resolves({ data: { value: tasks } });
            await FindTasks.receive(context);
            assert.equal(context.httpRequest.firstCall.args[0].url, BASE + '/planner/plans/p1/tasks');
            assert.deepEqual(context.sendJson.firstCall.args, [{}, 'notFound']);
        });

        it('returns at most 100 items', async function() {
            context.messages.in.content = { planId: 'p1', outputType: 'array' };
            const many = Array.from({ length: 150 }, (v, i) => ({ id: 't' + i, title: 'T', percentComplete: 0 }));
            context.httpRequest.resolves({ data: { value: many } });
            await FindTasks.receive(context);
            assert.equal(context.sendJson.firstCall.args[0].count, 100);
        });
    });

    describe('ListBuckets', function() {

        it('returns no items without a plan and swallows errors as a dynamic source', async function() {
            await ListBuckets.receive(context);
            assert.deepEqual(context.sendJson.firstCall.args, [{ items: [] }, 'out']);

            context.messages.in.content = { planId: 'p1' };
            context.properties = { variableFetch: true };
            context.config = { listCacheTTL: 1 };
            context.httpRequest.rejects(graphError(403, 'Forbidden'));
            await ListBuckets.receive(context);
            assert.deepEqual(context.sendJson.secondCall.args, [{ items: [] }, 'out']);
        });
    });

    describe('NewTask', function() {

        const task = (id, created) => ({ id, title: id, createdDateTime: created, assignments: {} });

        it('records a baseline on the first tick and emits only tasks created later', async function() {
            context.properties = { planId: 'p1' };
            context.httpRequest.resolves({ data: { value: [task('t1', '2026-12-01T00:00:00Z')] } });
            await NewTask.tick(context);
            assert.equal(context.httpRequest.firstCall.args[0].url, BASE + '/planner/plans/p1/tasks');
            assert.equal(context.sendJson.callCount, 0);
            assert.deepEqual(context.saveState.firstCall.args[0], { known: ['t1'], floor: null });

            context.state = context.saveState.firstCall.args[0];
            context.httpRequest.resolves({ data: { value: [task('t3', '2026-12-03T00:00:00Z'), task('t1', '2026-12-01T00:00:00Z'), task('t2', '2026-12-02T00:00:00Z')] } });
            await NewTask.tick(context);
            assert.deepEqual(context.sendJson.getCalls().map(call => call.args[0].id), ['t2', 't3']);
            assert.equal(context.sendJson.firstCall.args[1], 'out');
        });

        it('watches the tasks assigned to me without a plan and follows nextLink', async function() {
            context.properties = {};
            context.httpRequest.onCall(0).resolves({ data: { value: [task('t1', '2026-12-01T00:00:00Z')], '@odata.nextLink': BASE + '/me/planner/tasks?$skiptoken=x' } });
            context.httpRequest.onCall(1).resolves({ data: { value: [task('t2', '2026-12-02T00:00:00Z')] } });
            await NewTask.tick(context);
            assert.equal(context.httpRequest.firstCall.args[0].url, BASE + '/me/planner/tasks');
            assert.equal(context.httpRequest.secondCall.args[0].url, BASE + '/me/planner/tasks?$skiptoken=x');
            assert.deepEqual(context.saveState.firstCall.args[0].known, ['t1', 't2']);
        });

        it('keeps the state when the answer is empty while tasks are known', async function() {
            context.properties = { planId: 'p1' };
            context.state = { known: ['t1', 't2'] };
            context.httpRequest.resolves({ data: { value: [] } });
            await NewTask.tick(context);
            assert.equal(context.saveState.callCount, 0);
            assert.equal(context.sendJson.callCount, 0);
        });

        it('does not fire old tasks reached after a truncated read', async function() {
            context.properties = { planId: 'p1' };
            context.state = { known: ['t5'] };
            const pages = lib.MAX_TRIGGER_PAGES;
            for (let i = 0; i < pages; i++) {
                context.httpRequest.onCall(i).resolves({ data: { value: i === 0 ? [task('t5', '2026-12-05T00:00:00Z')] : [], '@odata.nextLink': BASE + '/next' + i } });
            }
            await NewTask.tick(context);
            assert.deepEqual(context.saveState.firstCall.args[0], { known: ['t5'], floor: '2026-12-05T00:00:00Z' });

            context.state = context.saveState.firstCall.args[0];
            context.httpRequest.reset();
            context.httpRequest.resolves({ data: { value: [task('t5', '2026-12-05T00:00:00Z'), task('old', '2026-01-01T00:00:00Z'), task('new', '2026-12-06T00:00:00Z')] } });
            await NewTask.tick(context);
            assert.deepEqual(context.sendJson.getCalls().map(call => call.args[0].id), ['new']);
        });

        it('test() emits the newest task without writing state', async function() {
            context.properties = { planId: 'p1' };
            context.httpRequest.resolves({ data: { value: [task('t1', '2026-12-01T00:00:00Z'), task('t2', '2026-12-02T00:00:00Z')] } });
            await NewTask.test(context);
            assert.equal(context.sendJson.firstCall.args[0].id, 't2');
            assert.equal(context.saveState.callCount, 0);

            context.httpRequest.resolves({ data: { value: [] } });
            await assert.rejects(NewTask.test(context), /no tasks/);
        });
    });

    describe('TaskCompleted', function() {

        const task = (id, percent, completed) => ({
            id,
            percentComplete: percent,
            completedDateTime: completed,
            assignments: {}
        });

        it('emits tasks that became completed since the last tick', async function() {
            context.properties = { planId: 'p1' };
            context.httpRequest.resolves({ data: { value: [task('t1', 100, '2026-12-01T00:00:00Z'), task('t2', 50)] } });
            await TaskCompleted.tick(context);
            assert.equal(context.sendJson.callCount, 0);
            assert.deepEqual(context.saveState.firstCall.args[0], { completed: ['t1'], floor: null });

            context.state = context.saveState.firstCall.args[0];
            context.httpRequest.resolves({ data: { value: [task('t1', 100, '2026-12-01T00:00:00Z'), task('t2', 100, '2026-12-02T00:00:00Z')] } });
            await TaskCompleted.tick(context);
            assert.deepEqual(context.sendJson.getCalls().map(call => call.args[0].id), ['t2']);
            assert.deepEqual(context.saveState.secondCall.args[0].completed, ['t1', 't2']);
        });

        it('keeps the state when the answer is empty', async function() {
            context.properties = {};
            context.state = { completed: ['t1'] };
            context.httpRequest.resolves({ data: { value: [] } });
            await TaskCompleted.tick(context);
            assert.equal(context.saveState.callCount, 0);
        });

        it('test() emits the most recently completed task', async function() {
            context.properties = {};
            context.httpRequest.resolves({ data: { value: [task('t1', 100, '2026-12-02T00:00:00Z'), task('t2', 100, '2026-12-01T00:00:00Z'), task('t3', 0)] } });
            await TaskCompleted.test(context);
            assert.equal(context.sendJson.firstCall.args[0].id, 't1');
        });
    });

    describe('MakeApiCall', function() {

        it('sends headers and query parameters from the Designer JSON strings to Graph only', async function() {
            context.messages.in.content = {
                url: '/planner/tasks/t1',
                method: 'PATCH',
                headers: '{"If-Match":"W/\\"1\\"","Authorization":"Bearer stolen"}',
                parameters: '{"$select":"id"}',
                body: '{"title":"x"}'
            };
            context.httpRequest.resolves({ status: 200, headers: { a: 'b' }, data: { id: 't1' } });

            await MakeApiCall.receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.equal(request.url, BASE + '/planner/tasks/t1');
            assert.equal(request.headers['If-Match'], 'W/"1"');
            assert.equal(request.headers.Authorization, 'Bearer token-1');
            assert.deepEqual(request.params, { '$select': 'id' });
            assert.deepEqual(request.data, { title: 'x' });
            assert.deepEqual(context.sendJson.firstCall.args[0], { statusCode: 200, headers: { a: 'b' }, body: { id: 't1' } });
        });

        it('refuses a foreign host before any request', async function() {
            context.messages.in.content = { url: 'https://example.com/steal', method: 'GET' };
            await assert.rejects(MakeApiCall.receive(context), /must target/);
            assert.equal(context.httpRequest.callCount, 0);
        });
    });

    after(function() {
        sinon.restore();
    });
});
