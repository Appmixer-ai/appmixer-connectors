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

export default {
    id: 'flow-bridge',
    name: 'Flow Bridge',
    description: 'Run agents and named tasks from automation flows and post the results back by callback.',

    register(api) {
        const logger = api.logger || console;
        const config = normalizeConfig(api.pluginConfig);
        const store = new JobStore({ logger });
        const service = new FlowBridge({ config, runtime: createRuntime(api), store, logger, version: VERSION });

        api.registerHttpRoute({ path: BASE_PATH, auth: 'plugin', match: 'prefix', handler: createHandler(service, logger) });

        // Tools exist only in runs this plugin started: the factory returns nothing for any
        // other session, so other agents never see them.
        api.registerTool(ctx => {
            if (!ctx || !service.store.bySessionKey(ctx.sessionKey)) return null;
            return [
                {
                    name: TOOL_PROGRESS,
                    description: 'Report progress of the current job to the automation flow that started it.',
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

        // Jobs from before a restart: load them, then follow or report each unfinished one
        const ready = openStateBackend(api)
            .then(async backend => {
                if (!backend) {
                    logger.warn('flow-bridge: no plugin state store; jobs do not survive a gateway restart');
                    return;
                }
                store.load(await backend.all());
                store.backend = backend;
                service.resume();
            })
            .catch(error => logger.error(`flow-bridge: loading jobs failed: ${error && error.message ? error.message : error}`));
        if (api.lifecycle && typeof api.lifecycle.runInBackgroundContext === 'function') {
            api.lifecycle.runInBackgroundContext(() => ready);
        }
        if (api.lifecycle && typeof api.lifecycle.onDispose === 'function') {
            api.lifecycle.onDispose(() => service.close());
        }

        logger.info(`flow-bridge ${VERSION}: ${config.agents.length} agent(s), ${Object.keys(config.tasks).length} task(s) on ${BASE_PATH}`);
    }
};
