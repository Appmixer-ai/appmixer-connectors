'use strict';

const lib = require('../lib');

module.exports = {

    receive: async function(context) {

        const action = context.messages.webhook?.content?.query?.action;

        const { url, headers } = context.properties;

        if (action === 'listTools') {
            const result = await lib.mcpCall(context, url, headers, 'listTools', []);
            const tools = result.tools || [];

            return context.response(tools, 200, { 'Content-Type': 'application/json' });

        } else if (action === 'callTool') {
            // AI Agent requested to call a tool.
            const data = context.messages.webhook?.content?.data;
            let output;
            // Errors are answered as text with status 200: the agent hands the answer to the model
            // as the tool result, so the model sees why the call failed. With an error status the
            // agent only gets "Request failed with status code 500". It also keeps Appmixer from
            // retrying the message.
            try {
                if (!data?.name) {
                    throw new Error('the request names no tool.');
                }
                const result = await lib.mcpCall(
                    context,
                    url,
                    headers,
                    'callTool',
                    [{ name: data.name, arguments: data.arguments }]
                );
                const text = result?.content?.[0]?.text;
                output = typeof text === 'string' ? text : JSON.stringify(text ?? result, null, 2);
            } catch (err) {
                output = 'Error calling tool: ' + err.message;
            }
            await context.response(output, 200, { 'Content-Type': 'text/plain' });
            // Useful so that other actions can take place in the flow to process the result of calling the tool.
            return context.sendJson({ output }, 'out');
        }
    }
};
