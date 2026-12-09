'use strict';

const lib = require('../lib');

module.exports = {

    receive: async function(context) {

        const action = context.messages.webhook?.content?.query?.action;

        if (action === 'listTools') {
            const result = await lib.mcpCall(context, context.auth, 'listTools', []);
            // Filter out tools that are not checked by the user.
            const selectedTools = this.getSelectedTools(context);
            let tools = result.tools || [];
            if (selectedTools.length > 0) {
                tools = tools.filter(tool => selectedTools.includes(tool.name));
            }

            return context.response(tools, 200, { 'Content-Type': 'application/json' });

        } else if (action === 'callTool') {
            // AI Agent requested to call a tool.
            const data = context.messages.webhook?.content?.data;
            const selectedTools = this.getSelectedTools(context);
            let output;
            // Errors are answered as text with status 200: the agent hands the answer to the model
            // as the tool result, so the model sees why the call failed. With an error status the
            // agent only gets "Request failed with status code 500". It also keeps Appmixer from
            // retrying the message.
            try {
                if (!data?.name) {
                    throw new Error('the request names no tool.');
                }
                // The webhook is reachable without credentials, so a tool left out of the Tools
                // selection must not run even when someone asks for it by name.
                if (selectedTools.length > 0 && !selectedTools.includes(data.name)) {
                    throw new Error(`the tool ${data.name} is not enabled on this MCP server. Enabled: ${selectedTools.join(', ')}.`);
                }
                const result = await lib.mcpCall(
                    context,
                    context.auth,
                    'callTool',
                    [{ name: data.name, arguments: data.arguments }]
                );
                const text = result?.content?.[0]?.text;
                output = typeof text === 'string' ? text : JSON.stringify(text, null, 2);
                // CircleCI puts a one-line summary in content[0] ("Authenticated as …",
                // "Found 3 run(s)") and the data in structuredContent; the model needs the data.
                if (result?.structuredContent && !result.isError) {
                    output = `${output}\n${JSON.stringify(result.structuredContent, null, 2)}`;
                }
            } catch (err) {
                output = 'Error calling tool: ' + err.message;
            }
            await context.response(output, 200, { 'Content-Type': 'text/plain' });
            // Useful so that other actions can take place in the flow to process the result of calling the tool.
            return context.sendJson({ output }, 'out');
        }
    },

    /**
     * The tools checked in the Tools property; empty when all tools are allowed.
     * @param {object} context
     * @returns {string[]}
     */
    getSelectedTools: function(context) {

        return context.properties.tools
            ? lib.normalizeMultiselectInput(context.properties.tools, context, 'Tools')
            : [];
    }
};
