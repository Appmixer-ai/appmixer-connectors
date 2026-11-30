'use strict';

// The components run as a flow runs them: one context per message, each output feeding the
// next component's input, all against one fake Mailkube API.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sinon = require('sinon');
const { createMockContext } = require('../../../../../test/utils');
const createFakeMailkubeApi = require('./fakeMailkubeApi');

const ROOT = path.join(__dirname, '../..');
const auth = require(path.join(ROOT, 'auth.js'));
const COMPONENTS = fs.readdirSync(path.join(ROOT, 'core'));

const DAY = 86400000;
const inDays = days => new Date(Date.now() + days * DAY).toISOString();

// Runs one component on one message and returns what it sent, as [{ data, port }].
const createRunner = ({ api, config = {}, files = {} }) => async (name, input) => {

    const context = createMockContext({
        auth: { apiKey: 'mk_test' },
        config,
        httpRequest: api,
        messages: { in: { content: input } },
        getFileInfo: sinon.stub().callsFake(async fileId => files[fileId].info),
        loadFile: sinon.stub().callsFake(async fileId => files[fileId].content)
    });
    await require(path.join(ROOT, 'core', name, `${name}.js`)).receive(context);
    return context.sendJson.args.map(([data, port]) => ({ data, port }));
};

const scheduledChain = async ({ api, config }) => {

    const run = createRunner({ api, config });
    const batchId = `e2e-${Date.now()}`;

    const authContext = { apiKey: 'mk_test', httpRequest: api, config };
    assert.strictEqual(await auth.definition.validate(authContext), true);

    const [{ data: key }] = await run('GetApiKey', {});
    const address = `e2e@${key.domain.name}`;

    const send = () => run('SendEmail', {
        from: address, to: address, subject: 'E2E', text: 'Scheduled, then canceled.',
        scheduledAt: inDays(14), batchId
    });
    const [{ data: first }] = await send();
    const [{ data: second }] = await send();
    assert.strictEqual(first.status, 'scheduled');
    assert.strictEqual(second.batch_id, batchId);

    const [{ data: got }] = await run('GetScheduledEmail', { id: first.id });
    assert.strictEqual(got.batch_id, batchId);
    assert.strictEqual(got.recipients, address);

    const found = await run('FindScheduledEmails', { batchId, outputType: 'array' });
    assert.deepStrictEqual(found[0].data.result.map(email => email.id).sort(), [first.id, second.id].sort());

    const [{ data: updated }] = await run('UpdateScheduledEmail', { id: first.id, scheduledAt: inDays(15) });
    assert.deepStrictEqual(updated, {});
    const [{ data: firstFound }] = await run('FindScheduledEmails', { batchId, outputType: 'first' });
    assert.strictEqual(firstFound.id, first.id, 'latest scheduled first');

    const [{ data: batch }] = await run('UpdateScheduledEmailBatch', { batchId, scheduledAt: inDays(16) });
    assert.strictEqual(batch.rescheduled_count, 2);

    const [{ data: listed }] = await run('MakeApiCall', {
        url: '/scheduled-emails', method: 'GET', parameters: JSON.stringify({ batch_id: batchId })
    });
    assert.strictEqual(listed.statusCode, 200);
    assert.strictEqual(listed.body.pagination.total_count, 2);

    await run('CancelScheduledEmail', { id: first.id });
    const canceled = await run('FindScheduledEmails', { batchId, status: ['canceled'], outputType: 'object' });
    assert.deepStrictEqual(canceled.map(({ data }) => data.id), [first.id]);

    const [{ data: canceledBatch }] = await run('CancelScheduledEmailBatch', { batchId });
    assert.strictEqual(canceledBatch.canceled_count, 1);

    const [{ data: after }] = await run('GetScheduledEmail', { id: second.id });
    assert.strictEqual(after.status, 'canceled');

    const notFound = await run('FindScheduledEmails', { batchId, status: 'scheduled' });
    assert.deepStrictEqual(notFound, [{ data: { status: 'scheduled', batch_id: batchId }, port: 'notFound' }]);
};

describe('appmixer.mailkube flow', function() {

    afterEach(() => sinon.restore());

    it('schedules, finds, reschedules and cancels, one email and by batch', async function() {

        const api = createFakeMailkubeApi();

        await scheduledChain({ api });

        assert(api.requests.every(request => request.headers['User-Agent'] === 'appmixer-mailkube/1.0.0'));
    });

    it('sends the configured User-Agent on every request of the same chain', async function() {

        const api = createFakeMailkubeApi({ userAgent: 'acme-flows/2.0' });

        await scheduledChain({ api, config: { userAgent: 'acme-flows/2.0' } });

        assert(api.requests.length > 10);
    });

    it('sends now with an attachment, and the send stays out of the scheduled list', async function() {

        const api = createFakeMailkubeApi();
        const pdf = Buffer.from('%PDF-1.7\n%\xe2\xe3\n');
        const run = createRunner({
            api,
            files: { invoice: { info: { filename: 'INV-1.pdf', contentType: 'application/pdf', length: pdf.length }, content: pdf } }
        });

        const [{ data: sent, port }] = await run('SendEmail', {
            from: 'Acme <billing@example.com>', to: 'client@example.org', subject: 'Invoice INV-1',
            html: '<p>Your invoice</p>', attachments: { ADD: [{ fileId: 'invoice' }] }, idempotencyKey: 'INV-1'
        });

        assert.strictEqual(port, 'out');
        assert.deepStrictEqual(Object.keys(sent), ['id', 'message_id']);
        const [{ body }] = api.sent;
        assert.deepStrictEqual(body.attachments, [
            { filename: 'INV-1.pdf', content: pdf.toString('base64'), content_type: 'application/pdf' }
        ]);
        assert.strictEqual(api.requests[0].headers['Idempotency-Key'], 'INV-1');

        const found = await run('FindScheduledEmails', {});
        assert.strictEqual(found[0].port, 'notFound');
    });

    describe('every required input of component.json is asserted before any request', function() {

        // A valid value for each required input, so that only the one left out is missing.
        const VALID = {
            id: '8f1d2c3b-4a5e-6f70-8910-a1b2c3d4e5f6',
            batchId: 'b1',
            scheduledAt: inDays(2),
            from: 'hello@example.com',
            to: 'user@example.com',
            subject: 'Hi',
            url: '/scheduled-emails',
            method: 'GET'
        };

        COMPONENTS.forEach(name => {
            const component = require(path.join(ROOT, 'core', name, 'component.json'));
            const { required = [] } = component.inPorts[0].schema;
            const inputs = component.inPorts[0].inspector.inputs;

            required.forEach(input => {
                it(`${name}: ${inputs[input].label}`, async function() {

                    const api = createFakeMailkubeApi();
                    const content = Object.fromEntries(required
                        .filter(key => key !== input)
                        .map(key => [key, VALID[key]]));

                    await assert.rejects(createRunner({ api })(name, { text: 'Hi', ...content }),
                        { name: 'CancelError', message: `${inputs[input].label} is required!` });
                    assert.strictEqual(api.requests.length, 0);
                });
            });
        });
    });
});
