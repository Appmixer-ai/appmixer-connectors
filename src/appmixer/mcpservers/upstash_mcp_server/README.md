Upstash MCP Server
-------------------------------

Upstash is a serverless data platform: Redis, QStash and Workflow, Vector and Search, Box and Blob. Documentation: https://upstash.com/docs/agent-resources/mcp

Remote MCP server
-----------------

The connector calls the official remote MCP server hosted by Upstash over Streamable HTTP:

    https://mcp.upstash.com/mcp

No MCP server runs next to the engine. The tools (`redis_*`, `qstash_*`, `workflow_*`, `index_*`, `vector_*`, `search_*`, `box_*`, `blob_*`, `console_*` - close to 80) come from the remote server. An AI agent pays for every tool definition in its context: select only the tools a flow needs in the **Tools** field of MCP - Upstash.

Authentication
--------------

`UPSTASH_EMAIL` and `UPSTASH_API_KEY` - the account email and a developer API key from the Upstash console. They are sent as `Authorization: Bearer <email>:<api key>` to the MCP server. Connecting an account checks them against the Upstash developer API (`GET https://api.upstash.com/v2/redis/databases`, basic auth), because the MCP server accepts any key until a tool is called.
