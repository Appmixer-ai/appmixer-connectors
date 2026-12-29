// The adapter between the Flow Bridge service and the OpenClaw plugin runtime (2026.12 SDK).
//
// Every runtime call runs in api.lifecycle.runInBackgroundContext: a plugin-auth HTTP route runs
// with a request client that has no operator scopes, and subagent.run dispatches the `agent`
// method, which needs operator.write. Detached from the request, the call takes the plugin's
// own system identity instead.

export const TOOL_PROGRESS = 'flow_bridge_progress';
export const TOOL_RESULT = 'flow_bridge_result';

const SYSTEM_PROMPT = [
    'This run was started by an automation flow, and your final reply goes back to that flow as its result.',
    'Do the work, then reply with the answer only, without greetings or questions: nobody can answer a question here.',
    `On long work, call ${TOOL_PROGRESS} with a short status so the flow can show progress.`,
    `When the flow needs data it can process, call ${TOOL_RESULT} with a JSON object before your final reply.`
].join(' ');

function textOf(message) {
    if (!message || message.role !== 'assistant') return '';
    if (typeof message.content === 'string') return message.content;
    if (!Array.isArray(message.content)) return '';
    return message.content.filter(part => part && part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
}

/**
 * @param {object} api the plugin API given to register()
 * @returns {{ sessionKeyFor: Function, startRun: Function, waitForRun: Function, finalText: Function }}
 */
export function createRuntime(api) {
    const background = run => (api.lifecycle && typeof api.lifecycle.runInBackgroundContext === 'function'
        ? api.lifecycle.runInBackgroundContext(run)
        : run());
    const subagent = () => {
        if (!api.runtime || !api.runtime.subagent || typeof api.runtime.subagent.run !== 'function') {
            throw new Error('this OpenClaw version has no subagent runtime for plugins (2026.12 or later is needed)');
        }
        return api.runtime.subagent;
    };

    return {
        /** The agent's session for a job: agent:<agent>:flow-bridge:<scope> */
        sessionKeyFor(agent, scope) {
            return `agent:${agent}:flow-bridge:${scope}`;
        },

        async startRun({ agent, sessionScope, sessionKey, message, model, idempotencyKey }) {
            const params = {
                sessionKey: sessionKey || this.sessionKeyFor(agent, sessionScope),
                message,
                deliver: false,
                idempotencyKey,
                extraSystemPrompt: SYSTEM_PROMPT,
                toolsAlsoAllow: [TOOL_PROGRESS, TOOL_RESULT]
            };
            if (model) {
                const slash = model.indexOf('/');
                if (slash > 0) {
                    params.provider = model.slice(0, slash);
                    params.model = model.slice(slash + 1);
                } else {
                    params.model = model;
                }
            }
            const started = await background(() => subagent().run(params));
            if (!started || !started.runId) throw new Error('the gateway returned no run ID');
            return { runId: started.runId, sessionKey: started.sessionKey || params.sessionKey };
        },

        waitForRun({ runId, timeoutMs }) {
            return background(() => subagent().waitForRun({ runId, timeoutMs }));
        },

        /** The agent's final answer: the terminal reply of the wait, else the last assistant message */
        async finalText({ sessionKey, outcome }) {
            const reply = outcome && outcome.terminalReply;
            if (reply && reply.disposition === 'visible' && typeof reply.text === 'string') return reply.text;
            if (reply && reply.disposition !== 'visible') return '';
            const { messages } = await background(() => subagent().getSessionMessages({ sessionKey, limit: 20 }));
            const list = Array.isArray(messages) ? messages : [];
            for (let i = list.length - 1; i >= 0; i--) {
                const text = textOf(list[i]);
                if (text) return text;
            }
            return '';
        }
    };
}

/**
 * The job store backend: the plugin's keyed state on the gateway (survives restarts).
 * @param {object} api
 */
export async function openStateBackend(api) {
    const state = api.runtime && api.runtime.state;
    if (!state || typeof state.openKeyedStoreV2 !== 'function') return null;
    const store = await state.openKeyedStoreV2({
        namespace: 'jobs',
        maxEntries: 5000,
        defaultTtlMs: 2 * 24 * 60 * 60 * 1000
    });
    return {
        set: (id, job) => store.register(id, job),
        delete: id => store.delete(id),
        async all() {
            const entries = await store.entries();
            return (Array.isArray(entries) ? entries : []).map(entry => entry.value);
        }
    };
}
