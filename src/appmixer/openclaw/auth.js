'use strict';

const lib = require('./lib');

// The connector talks to the Flow Bridge plugin for OpenClaw (openclaw-flow-bridge), installed on the
// gateway. The plugin checks its own secret (plugins.entries.flow-bridge.config.secret), sent as
// `Authorization: Bearer <secret>`. It is not the gateway operator token and not the hook token:
// it can start only the agents and tasks the gateway owner listed in the plugin config.
module.exports = {

    name: 'appmixer:openclaw',

    type: 'apiKey',

    definition: {

        auth: {
            gatewayUrl: {
                type: 'text',
                name: 'Gateway URL',
                // eslint-disable-next-line max-len
                tooltip: 'The https address your OpenClaw gateway (or the reverse proxy in front of it) is reachable at, for example <i>https://openclaw.example.com</i>.'
            },
            secret: {
                type: 'password',
                name: 'Plugin Secret',
                // eslint-disable-next-line max-len
                tooltip: 'The <code>secret</code> of the Flow Bridge plugin in the gateway config (<code>plugins.entries.flow-bridge.config.secret</code>). Install the plugin first: <code>openclaw plugins install openclaw-flow-bridge</code>.'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: context => {

            // The plugin has no user to name the account after: the gateway host and the masked
            // secret. Pure, so a valid account is never blocked here.
            let host = 'OpenClaw gateway';
            try {
                host = new URL(lib.gatewayOrigin(context.gatewayUrl)).host;
            } catch (error) {
                // validate() reports a bad URL; the name falls back
            }
            const secret = context.secret || '';
            const masked = secret.length > 8 ? `${secret.slice(0, 4)}...${secret.slice(-4)}` : '****';
            return { name: `${host} (${masked})` };
        },

        validate: async context => {

            const url = lib.gatewayOrigin(context.gatewayUrl) + lib.PLUGIN_PATH + '/info';
            let response;
            try {
                response = await context.httpRequest({ method: 'GET', url, headers: lib.authHeaders(context) });
            } catch (error) {
                const status = error.response && error.response.status;
                if (status === 401) {
                    throw new Error('The Flow Bridge plugin on the gateway rejected the secret.');
                }
                if (status === 403 || status === 404 || status === 503) {
                    // 404/503 from a gateway without the plugin (503 while plugins start);
                    // 403 usually from a proxy that forwards only listed paths
                    // eslint-disable-next-line max-len
                    throw new Error(`No Flow Bridge plugin at ${url} (HTTP ${status}). Install and enable the openclaw-flow-bridge plugin, restart the gateway, and check that a reverse proxy forwards ${lib.PLUGIN_PATH}/.`);
                }
                throw error;
            }
            if (!response.data || response.data.plugin !== 'flow-bridge') {
                throw new Error(`${url} did not answer as the Flow Bridge plugin for OpenClaw.`);
            }
            return true;
        }
    }
};
