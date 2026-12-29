'use strict';

const lib = require('../lib');

module.exports = {

    receive: async function(context) {

        if (context.properties.generateInspector) {

            const inspector = await this.generateInspectorForToolInputSchema(context);
            return context.sendJson(inspector, 'out');
        }

        const { url, headers, tool: toolName } = context.properties;
        // One connection for both requests.
        const result = await lib.withClient(context, { url, headers }, async call => {
            // The inspector gives array and object parameters a text field; convert their
            // values to the types the tool's input schema asks for.
            const { tools = [] } = await call('listTools', []);
            const tool = tools.find(item => item.name === toolName);
            if (!tool) {
                // The server would answer "MCP error -32602: Tool … not found", which the engine
                // retries in vain.
                throw new context.CancelError(`The MCP server at ${lib.originOf(url)} offers no tool ${toolName}.`);
            }
            const args = lib.coerceArguments(context.messages.in.content, tool?.inputSchema, context);
            return call('callTool', [{ name: toolName, arguments: args }]);
        });
        const content = result?.content?.[0];
        const output = typeof content?.text === 'string'
            ? content.text
            : JSON.stringify(content?.text ?? result, null, 2);
        if (result?.isError) {
            // A rate limit comes back as a tool error too. It passes, so let the engine retry
            // the message instead of dropping it.
            if (lib.isRateLimited(output)) {
                throw new Error(`Tool ${toolName} hit the rate limit of the MCP server at ${lib.originOf(url)}: ${output}`);
            }
            // Any other failed tool answers isError with the reason as its text; sending it on
            // `out` would pass it off as a result.
            throw new context.CancelError(`Tool ${toolName} failed: ${output}`);
        }
        return context.sendJson({ output }, 'out');
    },

    generateInspectorForToolInputSchema: async function(context) {

        const { url, headers } = context.properties;

        const result = await lib.mcpCall(context, url, headers, 'listTools', []);
        const tools = result.tools || [];

        const inputs = {};
        tools.forEach(tool => {
            if (tool.name === context.properties.tool && tool.inputSchema?.properties) {
                let index = 1;
                Object.keys(tool.inputSchema.properties).forEach(property => {
                    const propertySchema = tool.inputSchema.properties[property];
                    const inspectorType = ({
                        'string': 'text',
                        'number': 'number',
                        'integer': 'number',
                        'boolean': 'toggle',
                        'array': 'text',
                        'object': 'text'
                    })[propertySchema.type] || 'text';

                    inputs[property] = {
                        type: inspectorType,
                        label: property,
                        tooltip: [propertySchema.description, this.formatHint(propertySchema)]
                            .filter(Boolean).join(' '),
                        defaultValue: propertySchema.default,
                        index: index++
                    };
                });
            }
        });
        return { inputs };
    },

    /**
     * How to type an array or object parameter into its text field.
     * @param {object} propertySchema
     * @returns {string|undefined}
     */
    formatHint: function(propertySchema) {

        if (propertySchema.type === 'array') {
            return (propertySchema.items?.type || 'string') === 'string'
                ? 'Enter a comma-separated list or a JSON array.'
                : 'Enter a JSON array.';
        }
        if (propertySchema.type === 'object') {
            return 'Enter a JSON object.';
        }
    }
};
