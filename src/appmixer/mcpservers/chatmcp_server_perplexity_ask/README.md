Perplexity MCP Server
-------------------------------

Web search, answers, research and reasoning by Perplexity. Documentation: https://docs.perplexity.ai/docs/getting-started/integrations/mcp-server

Remote MCP server
-----------------

The connector calls the official remote MCP server hosted by Perplexity over Streamable HTTP:

    https://api.perplexity.ai/mcp

No MCP server runs next to the engine. The tools (`perplexity_search`, `perplexity_ask`, `perplexity_research`, `perplexity_reason`, `perplexity_context`) come from the remote server. Calls are billed at the Perplexity API rates.

The directory is still named after the community package the connector started with (`@chatmcp/server-perplexity-ask`); renaming it would break saved flows.

Authentication
--------------

`PERPLEXITY_API_KEY` - the Perplexity API key. It is sent as `Authorization: Bearer <key>` to the MCP server only.
