Octagon MCP Server
-------------------------------

Real-time market intelligence for AI. Documentation: https://github.com/OctagonAI/octagon-mcp-server

Remote MCP server
-----------------

The connector calls the official remote MCP server hosted by Octagon over Streamable HTTP:

    https://mcp.octagonagents.com/mcp

No MCP server runs next to the engine. The tools (`octagon-agent`, `octagon-deep-research-agent`, `octagon-podcasts-agent`, `octagon-prediction-markets-agent`, `prediction_markets_history`) come from the remote server.

Authentication
--------------

`OCTAGON_API_KEY` - the Octagon API key. It is sent as `Authorization: Bearer <key>` to the MCP server only.
