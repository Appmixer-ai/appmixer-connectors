Context7 MCP Server
-------------------------------

Up-to-date code documentation for any prompt. Documentation: https://github.com/upstash/context7

Remote MCP server
-----------------

The connector calls the official remote MCP server hosted by Context7 over Streamable HTTP:

    https://mcp.context7.com/mcp

No MCP server runs next to the engine. The tools (`resolve-library-id`, `query-docs`) come from the remote server.

Authentication
--------------

None. Context7 works without an API key (with lower rate limits).
