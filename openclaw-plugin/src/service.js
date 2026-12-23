// The Flow Bridge service: starts agent runs for a flow, follows them, and posts every job's
// result to the callback URL the flow gave, exactly once with "final": true.
// Runtime calls go through an adapter ({ startRun, waitForRun, finalText }), so this file has no
// OpenClaw SDK import and is tested with fakes.

import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { allowedCallbackUrl, renderTask, describe, MAX_TIMEOUT_SECONDS } from './config.js';
import { postCallback as defaultPostCallback } from './callback.js';
import { publicJob } from './jobs.js';

export const PLUGIN_ID = 'flow-bridge';
// One waitForRun call never blocks longer than this; the loop continues until the deadline
const WAIT_SLICE_MS = 60 * 1000;
const SESSION_KEY = /^[A-Za-z0-9_.:-]{1,100}$/;
const OUTPUT_MAX = 100 * 1000;
// /report answers after this even when the callback is still being retried (up to ~15 minutes)
export const REPORT_REPLY_MS = 10 * 1000;

function hmac(secret, value) {
    return createHmac('sha256', secret).update(value).digest('hex');
}

export function safeEqual(a, b) {
    const left = Buffer.from(String(a || ''));
    const right = Buffer.from(String(b || ''));
    return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function reply(status, body) {
    return { status, body };
}

function errorMessage(error) {
    return error && error.message ? error.message : String(error || 'unknown error');
}

export class FlowBridge {

    /**
     * @param {object} deps
     * @param {object} deps.config normalized config
     * @param {object} deps.runtime { startRun, waitForRun, finalText }
     * @param {import('./jobs.js').JobStore} deps.store
     * @param {object} [deps.logger]
     * @param {Function} [deps.postCallback]
     * @param {Function} [deps.now]
     * @param {string} [deps.version]
     * @param {number} [deps.replyMs] - how long /report waits for its callback before it answers
     */
    constructor({ config, runtime, store, logger, postCallback, now, version, replyMs }) {
        this.config = config;
        this.runtime = runtime;
        this.store = store;
        this.logger = logger || console;
        this.post = postCallback || ((url, body) => defaultPostCallback(url, body, { logger: this.logger }));
        this.now = now || Date.now;
        this.version = version || '';
        this.replyMs = replyMs === undefined ? REPORT_REPLY_MS : replyMs;
        this.timers = new Map();
        this.following = new Set();
        this.closed = false;
    }

    reportToken(jobId) {
        return hmac(this.config.secret, `report:${jobId}`);
    }

    info() {
        return reply(200, { ok: true, plugin: PLUGIN_ID, version: this.version, ...describe(this.config) });
    }

    getJob(jobId) {
        const job = this.store.get(String(jobId || ''));
        return job ? reply(200, { ok: true, job: publicJob(job) }) : reply(404, { ok: false, error: 'no such job' });
    }

    /**
     * POST /run: { agent, message, sessionKey?, model?, timeoutSeconds? } or { task, params },
     * plus callbackUrl and idempotencyKey?.
     */
    async run(body) {
        const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const callbackUrl = allowedCallbackUrl(this.config, input.callbackUrl);
        if (!input.callbackUrl) return reply(400, { ok: false, error: 'callbackUrl is required' });
        if (!callbackUrl) {
            return reply(403, { ok: false, error: 'callbackUrl is not on an allowed origin (callbackOrigins in the plugin config)' });
        }

        const idempotencyKey = input.idempotencyKey ? String(input.idempotencyKey).slice(0, 200) : '';
        const earlier = this.store.byIdempotencyKey(idempotencyKey);
        if (earlier) {
            return reply(200, { ok: true, replayed: true, jobId: earlier.jobId, runId: earlier.runId || '', sessionKey: earlier.sessionKey || '' });
        }

        const jobId = randomUUID();
        let plan;
        if (input.task !== undefined && input.task !== null && input.task !== '') {
            plan = this.planTask(input, jobId);
        } else {
            plan = this.planMessage(input, jobId);
        }
        if (plan.error) return plan.error;

        const createdAt = this.now();
        const job = {
            jobId,
            agent: plan.agent,
            task: plan.task || '',
            mode: plan.mode,
            callbackUrl,
            idempotencyKey,
            state: 'starting',
            createdAt,
            deadline: createdAt + plan.timeoutSeconds * 1000,
            // Known before the run starts: the agent's tools look the job up by it
            sessionKey: this.runtime.sessionKeyFor(plan.agent, plan.sessionScope),
            runId: ''
        };
        await this.store.add(job);

        let started;
        try {
            started = await this.runtime.startRun({
                agent: plan.agent,
                sessionScope: plan.sessionScope,
                sessionKey: job.sessionKey,
                message: plan.message,
                model: plan.model,
                timeoutSeconds: plan.timeoutSeconds,
                idempotencyKey: jobId
            });
        } catch (error) {
            // Nothing runs, so there is nothing to report later: the flow gets the error now
            this.store.update(jobId, { state: 'failed', finishedAt: this.now(), status: 'error', callback: 'not needed' });
            this.logger.warn(`flow-bridge: job ${jobId} for agent ${plan.agent} did not start: ${errorMessage(error)}`);
            return reply(502, { ok: false, error: `the agent run did not start: ${errorMessage(error)}` });
        }

        this.store.update(jobId, { state: 'running', runId: started.runId || '', sessionKey: started.sessionKey || job.sessionKey });
        this.follow(jobId);
        return reply(202, { ok: true, jobId, runId: started.runId || '', sessionKey: started.sessionKey || job.sessionKey });
    }

    planMessage(input, jobId) {
        const agent = String(input.agent || '').trim();
        if (!agent) return { error: reply(400, { ok: false, error: 'agent or task is required' }) };
        if (!this.config.agents.includes(agent)) {
            return { error: reply(403, { ok: false, error: `agent ${agent} does not take messages from flows (agents in the plugin config)` }) };
        }
        const message = typeof input.message === 'string' ? input.message : '';
        if (!message.trim()) return { error: reply(400, { ok: false, error: 'message is required' }) };
        if (message.length > this.config.messageMaxLength) {
            return { error: reply(413, { ok: false, error: `message is longer than ${this.config.messageMaxLength} characters` }) };
        }
        const model = input.model ? String(input.model).trim() : '';
        if (model && !this.config.allowModelOverride) {
            return { error: reply(400, { ok: false, error: 'this gateway does not allow choosing the model (allowModelOverride in the plugin config)' }) };
        }
        const timeoutSeconds = this.timeoutFrom(input.timeoutSeconds);
        if (!timeoutSeconds) {
            return { error: reply(400, { ok: false, error: `timeoutSeconds must be a whole number between 1 and ${MAX_TIMEOUT_SECONDS}` }) };
        }
        const key = input.sessionKey ? String(input.sessionKey).trim() : '';
        if (key && !SESSION_KEY.test(key)) {
            return { error: reply(400, { ok: false, error: 'sessionKey may contain letters, digits, ".", ":", "-", "_" (at most 100)' }) };
        }
        return {
            agent,
            mode: 'reply',
            message,
            model: model || undefined,
            timeoutSeconds,
            // A flow's session key continues one conversation; without one every job is alone
            sessionScope: key ? `s:${key}` : `job:${jobId}`
        };
    }

    planTask(input, jobId) {
        const name = String(input.task).trim();
        const task = this.config.tasks[name];
        if (!task) return { error: reply(404, { ok: false, error: `no task ${name} in the plugin config` }) };
        const rendered = renderTask(task, input.params, { jobId, reportToken: this.reportToken(jobId) });
        if (rendered.error) return { error: reply(400, { ok: false, error: rendered.error }) };
        if (rendered.sessionKey && !SESSION_KEY.test(rendered.sessionKey)) {
            return { error: reply(400, { ok: false, error: `the session key of task ${name} must match ${SESSION_KEY.source}` }) };
        }
        return {
            agent: task.agent,
            task: name,
            mode: task.result,
            message: rendered.message,
            model: task.model,
            timeoutSeconds: task.timeoutSeconds || this.config.defaultTimeoutSeconds,
            sessionScope: rendered.sessionKey ? `s:${rendered.sessionKey}` : `job:${jobId}`
        };
    }

    timeoutFrom(value) {
        if (value === undefined || value === null || value === '') return this.config.defaultTimeoutSeconds;
        const seconds = Number(value);
        return Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_TIMEOUT_SECONDS ? seconds : 0;
    }

    /**
     * Wait for the agent run of a job. A "reply" job ends with the run; a "report" job then waits
     * for POST /report until its deadline. A run that fails ends either kind with an error.
     */
    follow(jobId) {
        if (this.following.has(jobId)) return;
        this.following.add(jobId);
        this.followRun(jobId)
            .catch(error => this.finish(jobId, { status: 'error', error: `following the run failed: ${errorMessage(error)}` }))
            .finally(() => this.following.delete(jobId));
    }

    async followRun(jobId) {
        let job = this.store.get(jobId);
        while (job && !job.finishedAt && !this.closed) {
            const remaining = job.deadline - this.now();
            if (remaining <= 0) {
                return this.finish(jobId, { status: 'timeout', error: 'the job did not finish before its timeout' });
            }
            if (job.state === 'waiting-report') {
                return this.armDeadline(jobId);
            }
            const outcome = await this.runtime.waitForRun({ runId: job.runId, timeoutMs: Math.min(remaining, WAIT_SLICE_MS) });
            job = this.store.get(jobId);
            if (!job || job.finishedAt) return undefined;
            const status = outcome && outcome.status;
            if (status === 'pending' || status === 'timeout') continue; // only this wait slice ran out
            if (status !== 'ok') {
                return this.finish(jobId, { status: 'error', error: (outcome && outcome.error) || `the run ended with status ${status || 'unknown'}` });
            }
            if (job.mode === 'report') {
                this.store.update(jobId, { state: 'waiting-report' });
                return this.armDeadline(jobId);
            }
            let output = '';
            try {
                output = String(await this.runtime.finalText({ runId: job.runId, sessionKey: job.sessionKey, outcome }) || '');
            } catch (error) {
                this.logger.warn(`flow-bridge: job ${jobId}: reading the final answer failed: ${errorMessage(error)}`);
            }
            return this.finish(jobId, { status: 'ok', output, result: job.result });
        }
        return undefined;
    }

    armDeadline(jobId) {
        const job = this.store.get(jobId);
        if (!job || job.finishedAt || this.timers.has(jobId)) return;
        const delay = Math.max(0, job.deadline - this.now());
        // setTimeout takes at most ~24.8 days; deadlines are at most a day away
        const timer = setTimeout(() => {
            this.timers.delete(jobId);
            this.finish(jobId, { status: 'timeout', error: 'no result was reported before the job\'s timeout' });
        }, delay);
        if (timer.unref) timer.unref();
        this.timers.set(jobId, timer);
    }

    /** Post the final result of a job once. Later calls for the same job do nothing. */
    async finish(jobId, outcome) {
        const job = this.store.get(jobId);
        if (!job || job.finishedAt) return false;
        const timer = this.timers.get(jobId);
        if (timer) {
            clearTimeout(timer);
            this.timers.delete(jobId);
        }
        this.store.update(jobId, { finishedAt: this.now(), state: 'finished', status: outcome.status, callback: 'sending' });
        const body = {
            final: true,
            jobId,
            runId: job.runId || '',
            agent: job.agent,
            task: job.task || '',
            status: outcome.status,
            output: String(outcome.output || '').slice(0, OUTPUT_MAX),
            result: outcome.result === undefined ? null : outcome.result,
            error: outcome.error ? String(outcome.error).slice(0, 2000) : ''
        };
        const sent = await this.post(job.callbackUrl, body);
        this.store.update(jobId, { callback: sent.ok ? 'delivered' : `failed: ${sent.error}` });
        if (!sent.ok) this.logger.warn(`flow-bridge: job ${jobId}: the result could not be delivered (${sent.error})`);
        return true;
    }

    async progress(job, message, data) {
        const sent = await this.post(job.callbackUrl, {
            final: false,
            jobId: job.jobId,
            runId: job.runId || '',
            message: String(message || '').slice(0, 2000),
            data: data === undefined ? null : data
        });
        return sent.ok;
    }

    /**
     * POST /report from a script on the gateway: { jobId, token?, final?, status?, output?,
     * result?, error?, message?, data? }. Authorized by the plugin secret or the job's own
     * report token ({{reportToken}} in the task template).
     */
    async report(body, bearer) {
        const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const jobId = String(input.jobId || '');
        const job = this.store.get(jobId);
        const authorized = safeEqual(bearer, this.config.secret) || (job && safeEqual(input.token, this.reportToken(jobId)));
        if (!authorized) return reply(401, { ok: false, error: 'unauthorized' });
        if (!job) return reply(404, { ok: false, error: 'no such job' });
        if (job.finishedAt) return reply(409, { ok: false, error: 'the job already finished' });
        if (input.final === false) {
            const delivered = await this.settled(this.progress(job, input.message, input.data));
            return reply(200, { ok: true, delivered: delivered === undefined ? 'sending' : delivered });
        }
        const status = ['ok', 'error', 'timeout'].includes(input.status) ? input.status : 'ok';
        // Reported, so no later run outcome or timeout may overwrite it. finish() marks the job
        // finished before it posts, so a slow callback cannot let a second report through.
        await this.settled(this.finish(jobId, { status, output: input.output, result: input.result, error: input.error }));
        const finished = this.store.get(jobId);
        return reply(200, { ok: true, callback: finished.callback });
    }

    /** The progress tool of the agent: a job's run reporting along the way */
    async toolProgress(sessionKey, message, data) {
        const job = this.store.bySessionKey(sessionKey);
        if (!job) return { ok: false, error: 'this run was not started by a flow' };
        return { ok: await this.progress(job, message, data) };
    }

    /** The result tool of the agent: a structured result that goes out on Done with the answer */
    toolResult(sessionKey, result) {
        const job = this.store.bySessionKey(sessionKey);
        if (!job) return { ok: false, error: 'this run was not started by a flow' };
        this.store.update(job.jobId, { result });
        return { ok: true };
    }

    /** After a gateway restart: follow every job that has not reported yet */
    resume() {
        for (const job of this.store.unfinished()) {
            if (job.state === 'starting' || !job.runId) {
                this.finish(job.jobId, { status: 'error', error: 'the gateway restarted before the run started' });
            } else {
                this.follow(job.jobId);
            }
        }
    }

    /**
     * The value of a delivery that settles within replyMs, else undefined: the delivery goes on
     * (its retries take up to ~15 minutes), but the script that reported gets its answer now.
     */
    async settled(promise) {
        let timer;
        const late = new Promise(resolve => {
            timer = setTimeout(resolve, this.replyMs);
            if (timer.unref) timer.unref();
        });
        promise.catch(error => this.logger.warn(`flow-bridge: delivery failed: ${errorMessage(error)}`));
        try {
            return await Promise.race([promise, late]);
        } finally {
            clearTimeout(timer);
        }
    }

    close() {
        this.closed = true;
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
    }
}
