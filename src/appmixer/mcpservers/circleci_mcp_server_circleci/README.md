CircleCI MCP Server
-------------------------------

CircleCI pipelines for AI agents: runs, workflows, jobs, logs, tests, artifacts, deploys. Documentation: https://circleci.com/docs/guides/toolkit/circleci-mcp-overview/

Remote MCP server
-----------------

The connector calls the official remote MCP server hosted by CircleCI over Streamable HTTP:

    https://mcp.circleci.com/v1/mcp

No MCP server runs next to the engine. The tools (`get_me`, `list_runs`, `get_run`, `list_workflow_jobs`, `get_job_logs`, `rerun_workflow`, `trigger_run`, ... - about 30) come from the remote server. CircleCI deprecated the local `@circleci/mcp-server-circleci` package this connector used before.

CircleCI cloud only: the remote server does not work with a self-hosted CircleCI Server.

Authentication
--------------

`CIRCLECI_TOKEN` - a CircleCI personal API token. It is sent as `Authorization: Bearer <token>` to the MCP server. Connecting an account checks it once against the CircleCI API (`GET https://circleci.com/api/v2/me`), which rejects a wrong token.
