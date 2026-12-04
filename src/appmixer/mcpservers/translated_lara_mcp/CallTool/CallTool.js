'use strict';

const lib = require('../lib');

module.exports = {

    receive: async function(context) {

        if (context.properties.generateInspector) {

            const inspector = await this.generateInspectorForToolInputSchema(context);
            return context.sendJson(inspector, 'out');
        }
        const toolName = context.properties.tool;
        // One connection for both requests.
        const result = await lib.withClient(context, context.auth, async call => {
            // The inspector gives array, object and number parameters a text field; convert their
            // values to the types the tool's input schema asks for.
            const { tools = [] } = await call('listTools', []);
            const tool = tools.find(item => item.name === toolName);
            const args = lib.coerceArguments(context.messages.in.content, tool?.inputSchema, context);
            return call('callTool', [{ name: toolName, arguments: args }]);
        });
        const text = result?.content?.[0]?.text;
        const output = typeof text === 'string' ? text : JSON.stringify(text, null, 2);
        if (result?.isError) {
            // A rate limit comes back as a tool error too. It passes, so let the engine retry
            // the message instead of dropping it.
            if (lib.isRateLimited(output)) {
                throw new Error(`Tool ${toolName} hit the Lara Translate rate limit: ${output}`);
            }
            // Any other failed tool (also an access key Lara does not accept) answers isError
            // with the reason as its text; sending it on `out` would pass it off as a result.
            throw new context.CancelError(`Tool ${toolName} failed: ${output}`);
        }
        // Lara puts a one-line summary in content[0] and the data in structuredContent.
        if (result?.structuredContent) {
            return context.sendJson({ output: JSON.stringify(result.structuredContent, null, 2) }, 'out');
        }
        return context.sendJson({ output }, 'out');
    },

    generateInspectorForToolInputSchema: async function(context) {

        const result = await lib.mcpCall(context, context.auth, 'listTools', []);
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
                        tooltip: [propertySchema.description, this.formatHint(property, propertySchema)]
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
     * @param {string} property
     * @param {object} propertySchema
     * @returns {string|undefined}
     */
    formatHint: function(property, propertySchema) {

        if (propertySchema.type === 'array') {
            if ((propertySchema.items?.type || 'string') === 'string') {
                return 'Enter a comma-separated list or a JSON array.';
            }
            return property === 'text'
                ? 'Enter a JSON array, for example [{"text": "Hello world", "translatable": true}].'
                : 'Enter a JSON array.';
        }
        if (propertySchema.type === 'object') {
            return 'Enter a JSON object.';
        }
    }
};
