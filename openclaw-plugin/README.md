# Flow Bridge: an OpenClaw plugin for automation flows

Flow Bridge lets an automation flow run an agent on your OpenClaw gateway and get the answer back.
The flow calls the plugin and gets a job ID right away. When the run ends, the plugin posts the
result to the flow's callback URL. You configure what a flow may do. No hook transforms or scripts
are needed.

- **Run Agent:** a free message to an agent you listed.
- **Run Task:** a named task you defined. A task is a fixed instruction for one agent. It can take
  parameters, and the plugin checks each one with a regular expression before the agent sees it.
- **Progress:** the agent can report along the way with the `flow_bridge_progress` tool, and set
  a structured result with `flow_bridge_result`. Only runs that the plugin started get these tools.
- **Late results:** a task can end with a script that keeps running after the agent turn is over.
  That script posts the result to `/report`.
- **Always a final result:** every job ends with exactly one result: `ok`, `error` or `timeout`.
  This holds across gateway restarts too.

Requires OpenClaw 2026.12.4 or later.

## Install

Add the plugin config first (below, with `enabled: true`), then install the plugin from this folder:

```bash
cd openclaw-plugin
openclaw plugins install "npm-pack:$(pwd)/$(npm pack --silent)" --accept-capabilities
```

The gateway loads the plugin without a restart. To update it, run the same command with `--force`.
The plugin is not published to npm.

## Configure

Put the plugin config in `plugins.entries.flow-bridge.config` in `openclaw.json`:

```json5
{
  plugins: {
    entries: {
      "flow-bridge": {
        enabled: true,
        config: {
          // The flow's account sends this as "Authorization: Bearer <secret>". At least 24 characters.
          secret: { source: "env", provider: "default", id: "FLOW_BRIDGE_SECRET" },

          // Agents that accept free messages (Run Agent). Leave it empty to allow tasks only.
          agents: ["main"],

          // Named tasks (Run Task).
          tasks: {
            "summarize-ticket": {
              agent: "support",
              description: "Summarize a support ticket",
              message: "Summarize ticket #{{ticket}} in the helpdesk and list the customer's requests.",
              params: {
                ticket: { pattern: "\\d{1,8}", description: "Ticket number" }
              },
              timeoutSeconds: 600
            },
            "nightly-report": {
              agent: "ops",
              message: "Start ./report.sh {{jobId}} {{reportToken}} and reply when it is running.",
              result: "report",          // the result comes from the script, see /report
              timeoutSeconds: 3600
            }
          },

          // Where results may be posted. The default is https://*.appmixer.cloud and https://*.appmixer.ai.
          callbackOrigins: ["https://*.appmixer.cloud"],

          defaultTimeoutSeconds: 600,      // jobs without their own timeout
          allowModelOverride: false        // let a flow pick the model (also see below)
        }
      }
    }
  }
}
```

### Tasks

- `message` is the instruction. `{{name}}` stands for a parameter. `{{jobId}}` and `{{reportToken}}`
  are always available.
- `params.<name>.pattern` is a regular expression. A value must match it as a whole, so `^` and `$`
  are implied. A parameter without a pattern accepts one line of up to 500 characters with no
  control characters.
- `params.<name>.required` defaults to `true`.
- `result`:
  - `"reply"` (the default): the agent's final reply is the result.
  - `"report"`: the job waits for `POST /plugins/flow-bridge/report` until its timeout.
- `model` (optional): the model for this task.
- `sessionKey` (optional): a template such as `"issue:{{issue}}"`. Runs with the same value share one
  agent session and remember earlier runs. Only task parameters may be used, and the result must
  match `[A-Za-z0-9_.:-]{1,100}`. Without it, every job gets a fresh session.
- `timeoutSeconds` is the job's deadline. The plugin cannot stop an agent turn, so the turn itself
  runs until the agent's own timeout (`agents.defaults.timeoutSeconds`, or the agent's
  `timeoutSeconds`). Set that for agents that run long tasks.

### Model choice from a flow

For a flow to choose the model, set both of these:

- `allowModelOverride: true` in the plugin config,
- `plugins.entries.flow-bridge.subagent.allowModelOverride: true`. This is OpenClaw's own gate.
  You can narrow it with `allowedModels`.

## Expose the routes

All routes are under `/plugins/flow-bridge/` on the gateway's HTTP port. Make them reachable over
https for your automation platform.

- If a reverse proxy forwards only listed paths, add this prefix.
- Do not expose the rest of the gateway for this.

nginx:

```nginx
location /plugins/flow-bridge/ {
    proxy_pass http://127.0.0.1:18789;
    proxy_set_header Host $host;
    client_max_body_size 300k;
}
```

## HTTP API

Every route except `/report` needs `Authorization: Bearer <secret>`.

**`GET /plugins/flow-bridge/info`**

Returns the agents and tasks a flow may use, with their parameter names and patterns. Templates are
not included.

**`POST /plugins/flow-bridge/run`**

The body is one of these:

- `{ agent, message, sessionKey?, model?, timeoutSeconds?, callbackUrl, idempotencyKey? }`
- `{ task, params, callbackUrl, idempotencyKey? }`

Responses:

- `202 { jobId, runId, sessionKey }`
- `400` / `403` / `404` / `413` `{ ok: false, error }`. Nothing ran.
- `502` when the agent run did not start.

A repeated `idempotencyKey` within 24 hours returns the same job with `200`.

**`POST /plugins/flow-bridge/report`**

The body is `{ jobId, token, final?, status?, output?, result?, error?, message?, data? }`.

- `token` is the job's `{{reportToken}}`. The plugin secret in the `Authorization` header works too.
- `final: false` posts progress.
- Anything else finishes the job. A job that already finished returns `409`.
- The answer comes within about 10 seconds. If the callback is still being retried then, the answer
  says `"callback": "sending"` (or `"delivered": "sending"` for progress) and delivery goes on.

**`GET /plugins/flow-bridge/jobs/<jobId>`**

Returns the state of a job.

### Callbacks

The plugin POSTs JSON to the job's callback URL. A progress callback looks like this:

```json
{ "final": false, "jobId": "…", "runId": "…", "message": "Read 12 of 40 records", "data": { "done": 12 } }
```

The final callback is posted once:

```json
{ "final": true, "jobId": "…", "runId": "…", "agent": "main", "task": "", "status": "ok",
  "output": "the agent's final reply", "result": { "from": "flow_bridge_result" }, "error": "" }
```

Delivery is retried for about 15 minutes on network errors, `408`, `429` and `5xx`. Any other `4xx`
is final.

## Security

- The secret allows only what you configure: messages to the listed agents, and the listed tasks.
  It is not the gateway operator token or the hook token.
- Task parameters are checked against their patterns before they reach the agent. Prefer tasks
  over free messages when an agent has powerful tools.
- Results go only to `callbackOrigins`. Plain http is allowed only for `localhost` and `127.0.0.1`,
  for local tests. A callback URL can never make the gateway POST to an arbitrary address.
- Callback URLs are never logged or returned by `/jobs`.
- Runs are started under the plugin's identity. Their session keys are
  `agent:<agent>:flow-bridge:job:<jobId>`, or `agent:<agent>:flow-bridge:s:<key>` when the flow
  passes a session key.

## Develop

```bash
npm test                                            # unit tests, no gateway needed
openclaw plugins install --link ./openclaw-plugin   # a linked install loads from this directory
openclaw plugins reload flow-bridge                 # after an edit
```
