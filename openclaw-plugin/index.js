// Flow Bridge: an OpenClaw plugin that lets an automation flow run agents and named tasks on this
// gateway and get their results back by callback. See README.md.

import { readFileSync } from 'node:fs';
import { normalizeConfig } from './src/config.js';
import { JobStore } from './src/jobs.js';
import { FlowBridge } from './src/service.js';
import { createHandler, BASE_PATH } from './src/http.js';
import { createRuntime, openStateBackend, TOOL_PROGRESS, TOOL_RESULT } from './src/runtime.js';

const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

function toolText(result) {
    return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result };
}

function message(error) {
    return error && error.message ? error.message : String(error);
}

export default {
    id: 'flow-bridge',
    name: 'Flow Bridge',
    description: 'Run agents and named tasks from automation flows and post the results back by callback.',

    register(api) {
        const logger = api.logger || console;
        const config = normalizeConfig(api.pluginConfig);
        const store = new JobStore({ logger });
        const service = new FlowBridge({ config, runtime: createRuntime(api), store, logger, version: VERSION });

        // Jobs from before a restart live in the plugin's state store. It is opened on first use,
        // not in register(): register() also runs in a preparation worker whose runtime is gone
        // by the time an async open completes.
        let loading = null;
        const ensureLoaded = () => {
            if (!loading) {
                loading = openStateBackend(api).then(async backend => {
                    if (!backend) {
                        logger.warn('flow-bridge: no plugin state store; jobs do not survive a gateway restart');
                        return;
                    }
                    const known = new Set(store.jobs.keys());
                    store.load((await backend.all()).filter(job => job && !known.has(job.jobId)));
                    store.backend = backend;
                    // Jobs started before the store opened are written now
                    for (const id of known) store.update(id, {});
                    service.resume();
                }).catch(error => {
                    loading = null; // try again on the next request
                    logger.error(`flow-bridge: opening the job store failed: ${message(error)}`);
                });
            }
            return loading;
        };

        const handler = createHandler(service, logger);
        api.registerHttpRoute({
            path: BASE_PATH,
            auth: 'plugin',
            match: 'prefix',
            handler: async (req, res) => {
                await ensureLoaded();
                return handler(req, res);
            }
        });

        if (typeof api.on === 'function') {
            api.on('gateway_start', () => ensureLoaded());
            api.on('gateway_stop', () => service.close());
        }
        if (api.lifecycle && typeof api.lifecycle.onDispose === 'function') {
            api.lifecycle.onDispose(() => service.close());
        }

        // The tools exist only in runs this plugin started: the factory returns nothing for any
        // other session, so other agents never see them. direct-only keeps them out of the Tool
        // Search catalog, so the model sees them without searching.
        api.registerTool(ctx => {
            if (!ctx || !service.store.bySessionKey(ctx.sessionKey)) return null;
            return [
                {
                    name: TOOL_PROGRESS,
                    description: 'Report progress of the current job to the automation flow that started it.',
                    catalogMode: 'direct-only',
                    parameters: {
                        type: 'object',
                        properties: {
                            message: { type: 'string', description: 'A short status, e.g. "Read 12 of 40 records".' },
                            data: { type: 'object', description: 'Optional data for the flow.' }
                        },
                        required: ['message']
                    },
                    async execute(toolCallId, params) {
                        return toolText(await service.toolProgress(ctx.sessionKey, params.message, params.data));
                    }
                },
                {
                    name: TOOL_RESULT,
                    description: 'Set the structured result of the current job (a JSON object). It goes to the flow with your final reply.',
                    catalogMode: 'direct-only',
                    parameters: {
                        type: 'object',
                        properties: { result: { type: 'object', description: 'The result as a JSON object.' } },
                        required: ['result']
                    },
                    async execute(toolCallId, params) {
                        return toolText(service.toolResult(ctx.sessionKey, params.result));
                    }
                }
            ];
        }, { names: [TOOL_PROGRESS, TOOL_RESULT] });

        logger.info(`flow-bridge ${VERSION}: ${config.agents.length} agent(s), ${Object.keys(config.tasks).length} task(s) on ${BASE_PATH}`);
    }
};
