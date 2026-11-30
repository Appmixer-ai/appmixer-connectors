'use strict';

module.exports = {

    type: 'apiKey',

    definition: () => {

        return {
            auth: {
                'LARA_ACCESS_KEY_ID': {
                    'type': 'text',
                    'name': 'LARA_ACCESS_KEY_ID'
                },
                'LARA_ACCESS_KEY_SECRET': {
                    'type': 'text',
                    'name': 'LARA_ACCESS_KEY_SECRET'
                }
            },

            validate: async (context) => {
                if (!context['LARA_ACCESS_KEY_ID'] || !context['LARA_ACCESS_KEY_SECRET']) {
                    throw new Error('Invalid credentials.');
                }
                // The MCP server answers initialize and tools/list for any access key and only
                // refuses a wrong one when a tool is called, so validate calls a cheap tool.
                // lib.js is loaded here, not at the top, so that the MCP SDK is needed only
                // when an account is being connected.
                const lib = require('./lib');
                const result = await lib.mcpCall(context, {
                    LARA_ACCESS_KEY_ID: context['LARA_ACCESS_KEY_ID'],
                    LARA_ACCESS_KEY_SECRET: context['LARA_ACCESS_KEY_SECRET']
                }, 'callTool', [{ name: 'list_languages', arguments: {} }]);
                if (result?.isError) {
                    throw new Error(result.content?.[0]?.text || 'Lara Translate did not accept the access key.');
                }
            },

            accountNameFromProfileInfo: (context) => {
                const name = context['LARA_ACCESS_KEY_ID'];
                return name.substring(0, 3) + '...' + name.slice(-3);
            }
        };
    }
};
