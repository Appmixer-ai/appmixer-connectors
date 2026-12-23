// Plugin configuration: plugins.entries.flow-bridge.config in the gateway config.
// Everything a flow may make the gateway do is decided here, by the gateway owner:
// which agents take free messages, which named tasks exist, and where results may be posted.

const AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const TASK_ID = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;
const PARAM_NAME = /^[a-z][a-z0-9_]{0,63}$/i;
// Placeholders the plugin fills itself; a task parameter cannot take these names
export const BUILTIN_PARAMS = ['jobId', 'reportToken'];
// A parameter without its own pattern: one line, no control characters, at most 500 characters
export const DEFAULT_PARAM_PATTERN = '[^\\u0000-\\u001f\\u007f]{0,500}';
export const DEFAULT_CALLBACK_ORIGINS = ['https://*.appmixer.cloud', 'https://*.appmixer.ai'];
export const DEFAULT_TIMEOUT_SECONDS = 600;
export const MAX_TIMEOUT_SECONDS = 24 * 60 * 60;
export const DEFAULT_MESSAGE_MAX_LENGTH = 20000;

function fail(message) {
    throw new Error(`flow-bridge plugin config: ${message}`);
}

function timeout(value, where) {
    if (value === undefined || value === null) return undefined;
    const seconds = Number(value);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_TIMEOUT_SECONDS) {
        fail(`${where}.timeoutSeconds must be a whole number of seconds between 1 and ${MAX_TIMEOUT_SECONDS}`);
    }
    return seconds;
}

/**
 * One allowed callback origin: `https://host[:port]`, where the host may start with `*.`
 * (any subdomain, not the bare domain). Plain http only for loopback hosts, for local tests.
 * @param {string} value
 * @returns {{ protocol: string, host: string, wildcard: boolean, port: string }}
 */
export function parseOriginPattern(value) {
    const text = String(value || '').trim();
    const match = /^(https?):\/\/(\*\.)?([a-z0-9.-]+|\[[0-9a-f:]+\])(?::(\d{1,5}))?\/?$/i.exec(text);
    if (!match) fail(`callbackOrigins entry "${text}" must look like https://api.example.com or https://*.example.com`);
    const [, protocol, star, host, port] = match;
    const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(host);
    if (protocol.toLowerCase() === 'http' && !(loopback && !star)) {
        fail(`callbackOrigins entry "${text}" must use https (http only for localhost)`);
    }
    if (star && host.split('.').length < 2) fail(`callbackOrigins entry "${text}" is too broad`);
    return { protocol: `${protocol.toLowerCase()}:`, host: host.toLowerCase(), wildcard: Boolean(star), port: port || '' };
}

function normalizeTask(id, raw) {
    const where = `tasks.${id}`;
    if (!TASK_ID.test(id)) fail(`task name "${id}" may contain letters, digits, ".", "-", "_"`);
    if (!raw || typeof raw !== 'object') fail(`${where} must be an object`);
    if (!AGENT_ID.test(String(raw.agent || ''))) fail(`${where}.agent must be an agent id`);
    if (typeof raw.message !== 'string' || !raw.message.trim()) fail(`${where}.message must be the instruction text`);
    const params = {};
    for (const [name, spec] of Object.entries(raw.params || {})) {
        if (!PARAM_NAME.test(name) || BUILTIN_PARAMS.includes(name)) fail(`${where}.params: "${name}" is not a usable parameter name`);
        const value = spec && typeof spec === 'object' ? spec : {};
        const pattern = value.pattern === undefined ? DEFAULT_PARAM_PATTERN : String(value.pattern);
        let regex;
        try {
            // Anchored, whatever the owner wrote: a value matches as a whole or not at all
            regex = new RegExp(`^(?:${pattern})$`, 'u');
        } catch (error) {
            fail(`${where}.params.${name}.pattern is not a valid regular expression: ${error.message}`);
        }
        params[name] = {
            pattern,
            regex,
            required: value.required !== false,
            description: value.description ? String(value.description) : ''
        };
    }
    for (const [, name] of raw.message.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) {
        if (!params[name] && !BUILTIN_PARAMS.includes(name)) fail(`${where}.message uses {{${name}}}, which is not in ${where}.params`);
    }
    // One session per value, e.g. "issue:{{issue}}": runs of the same issue continue one conversation
    const sessionKey = raw.sessionKey === undefined ? '' : String(raw.sessionKey);
    for (const [, name] of sessionKey.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) {
        if (!params[name]) fail(`${where}.sessionKey uses {{${name}}}, which is not in ${where}.params`);
    }
    const result = raw.result === undefined ? 'reply' : raw.result;
    if (result !== 'reply' && result !== 'report') fail(`${where}.result must be "reply" or "report"`);
    return {
        id,
        description: raw.description ? String(raw.description) : '',
        agent: String(raw.agent),
        message: raw.message,
        params,
        model: raw.model ? String(raw.model) : undefined,
        timeoutSeconds: timeout(raw.timeoutSeconds, where),
        sessionKey,
        result
    };
}

/**
 * Validate and normalize the raw plugin config. Throws on anything the owner must fix, so a
 * broken config fails loudly at startup instead of exposing a half-working endpoint.
 * @param {object} raw
 * @returns {object}
 */
export function normalizeConfig(raw) {
    const config = raw && typeof raw === 'object' ? raw : {};
    const secret = typeof config.secret === 'string' ? config.secret : '';
    if (secret.length < 24) fail('secret must be a string of at least 24 characters (a SecretRef resolved to one)');

    const agents = config.agents === undefined ? [] : config.agents;
    if (!Array.isArray(agents) || !agents.every(id => AGENT_ID.test(String(id)))) fail('agents must be a list of agent ids');

    const tasks = {};
    for (const [id, task] of Object.entries(config.tasks || {})) tasks[id] = normalizeTask(id, task);

    const origins = config.callbackOrigins === undefined ? DEFAULT_CALLBACK_ORIGINS : config.callbackOrigins;
    if (!Array.isArray(origins) || !origins.length) fail('callbackOrigins must be a non-empty list');

    return {
        secret,
        agents: agents.map(String),
        tasks,
        callbackOrigins: origins.map(parseOriginPattern),
        defaultTimeoutSeconds: timeout(config.defaultTimeoutSeconds, 'config') || DEFAULT_TIMEOUT_SECONDS,
        messageMaxLength: Number.isInteger(config.messageMaxLength) && config.messageMaxLength > 0
            ? config.messageMaxLength
            : DEFAULT_MESSAGE_MAX_LENGTH,
        allowModelOverride: config.allowModelOverride === true
    };
}

/**
 * Whether results may be posted to this URL: an allowed origin, no credentials in it.
 * @param {object} config normalized config
 * @param {string} value
 * @returns {string} the URL, or '' when it is not allowed
 */
export function allowedCallbackUrl(config, value) {
    let url;
    try {
        url = new URL(String(value || ''));
    } catch (error) {
        return '';
    }
    if (url.username || url.password) return '';
    const host = url.hostname.toLowerCase();
    const allowed = config.callbackOrigins.some(origin => {
        if (url.protocol !== origin.protocol) return false;
        if (origin.port ? url.port !== origin.port : url.port !== '') return false;
        return origin.wildcard ? host.endsWith(`.${origin.host}`) : host === origin.host;
    });
    return allowed ? url.toString() : '';
}

/**
 * The instruction for a task run: every parameter checked against its pattern, then put into
 * the owner's template. Values never reach the agent unchecked.
 * @param {object} task normalized task
 * @param {object} values parameter values from the request
 * @param {object} builtins jobId, reportToken
 * @returns {{ message?: string, error?: string }}
 */
export function renderTask(task, values, builtins) {
    const input = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
    const unknown = Object.keys(input).filter(name => !task.params[name]);
    if (unknown.length) return { error: `unknown parameter(s) for task ${task.id}: ${unknown.join(', ')}` };
    const checked = {};
    for (const [name, spec] of Object.entries(task.params)) {
        const raw = input[name];
        const value = raw === undefined || raw === null ? '' : String(raw);
        if (!value && spec.required) return { error: `parameter ${name} is required for task ${task.id}` };
        if (value && !spec.regex.test(value)) return { error: `parameter ${name} does not match ${spec.pattern}` };
        checked[name] = value;
    }
    const all = { ...checked, ...builtins };
    const fill = (template, values) => template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, name) => values[name] ?? '');
    return { message: fill(task.message, all), sessionKey: task.sessionKey ? fill(task.sessionKey, checked) : '' };
}

/**
 * What /info tells the connector: agents for free messages and tasks with their parameters.
 * Patterns are not secrets, they help a flow author send a valid value.
 */
export function describe(config) {
    return {
        agents: config.agents,
        tasks: Object.values(config.tasks).map(task => ({
            name: task.id,
            description: task.description,
            agent: task.agent,
            result: task.result,
            params: Object.entries(task.params).map(([name, spec]) => ({
                name,
                required: spec.required,
                pattern: spec.pattern,
                description: spec.description
            }))
        }))
    };
}
