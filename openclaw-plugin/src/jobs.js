// Jobs the plugin started for a flow, kept until their result went out and a day after that
// (for idempotency keys and GET /jobs/<id>). Every change is written through an injected backend
// (the plugin's keyed state store on the gateway), one entry per job, so a gateway restart does
// not leave a flow waiting forever: unfinished jobs are followed again or reported as failed.

export const KEEP_FINISHED_MS = 24 * 60 * 60 * 1000;

export class JobStore {

    /**
     * @param {object} [options]
     * @param {object} [options.backend] { set(id, job), delete(id) } — async, errors are logged
     * @param {object} [options.logger]
     * @param {Function} [options.now]
     */
    constructor({ backend, logger, now } = {}) {
        this.jobs = new Map();
        this.backend = backend || { set: async () => {}, delete: async () => {} };
        this.logger = logger || console;
        this.now = now || Date.now;
        // Writes of one job are chained so the last state wins on disk too
        this.writes = new Map();
    }

    load(list) {
        for (const job of Array.isArray(list) ? list : []) {
            if (job && typeof job.jobId === 'string') this.jobs.set(job.jobId, { ...job });
        }
        this.prune();
    }

    write(jobId, action) {
        const previous = this.writes.get(jobId) || Promise.resolve();
        const next = previous.then(action).catch(error => {
            this.logger.warn(`flow-bridge: saving job ${jobId} failed: ${error && error.message ? error.message : error}`);
        });
        this.writes.set(jobId, next);
        next.then(() => {
            if (this.writes.get(jobId) === next) this.writes.delete(jobId);
        });
        return next;
    }

    prune() {
        const cutoff = this.now() - KEEP_FINISHED_MS;
        for (const [id, job] of this.jobs) {
            if (job.finishedAt && job.finishedAt < cutoff) {
                this.jobs.delete(id);
                this.write(id, () => this.backend.delete(id));
            }
        }
    }

    add(job) {
        this.prune();
        this.jobs.set(job.jobId, job);
        const copy = { ...job };
        return this.write(job.jobId, () => this.backend.set(job.jobId, copy));
    }

    get(jobId) {
        return this.jobs.get(jobId);
    }

    byIdempotencyKey(key) {
        if (!key) return undefined;
        const cutoff = this.now() - KEEP_FINISHED_MS;
        return [...this.jobs.values()].find(job => job.idempotencyKey === key && job.createdAt >= cutoff);
    }

    /** The running job whose agent run uses this session, for the progress and result tools */
    bySessionKey(sessionKey) {
        if (!sessionKey) return undefined;
        return [...this.jobs.values()].find(job => !job.finishedAt && job.sessionKey === sessionKey);
    }

    update(jobId, changes) {
        const job = this.jobs.get(jobId);
        if (!job) return undefined;
        Object.assign(job, changes);
        const copy = { ...job };
        this.write(jobId, () => this.backend.set(jobId, copy));
        return job;
    }

    unfinished() {
        return [...this.jobs.values()].filter(job => !job.finishedAt);
    }

    /** Resolves when every pending write is done (tests, shutdown) */
    flush() {
        return Promise.all([...this.writes.values()]);
    }
}

/** What GET /jobs/<id> shows: no callback URL (it carries the component's signature) */
export function publicJob(job) {
    return {
        jobId: job.jobId,
        agent: job.agent,
        task: job.task || '',
        runId: job.runId || '',
        sessionKey: job.sessionKey || '',
        state: job.finishedAt ? 'finished' : job.state,
        status: job.status || '',
        createdAt: new Date(job.createdAt).toISOString(),
        deadline: new Date(job.deadline).toISOString(),
        finishedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : '',
        callback: job.callback || ''
    };
}
