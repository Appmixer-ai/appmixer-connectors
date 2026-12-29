Firecrawl MCP Server
-------------------------------

Turn websites into LLM-ready data. Documentation: https://docs.firecrawl.dev/mcp-server

Remote MCP server
-----------------

The connector calls the official remote MCP server hosted by Firecrawl over Streamable HTTP:

    https://mcp.firecrawl.dev/v2/mcp

No MCP server runs next to the engine. The tools (`firecrawl_scrape`, `firecrawl_search`, `firecrawl_map`, `firecrawl_crawl`, `firecrawl_agent`, ... - several dozen) come from the remote server. An AI agent pays for every tool definition in its context: select only the tools a flow needs in the **Tools** field of MCP - Firecrawl. MCP - Firecrawl also refuses a call for a tool left out of **Tools**.

Authentication
--------------

`FIRECRAWL_API_KEY` - the Firecrawl API key. It is sent as `Authorization: Bearer <key>`, never in the URL: to the MCP server and, when the account is connected, to the Firecrawl API (`/v2/team/credit-usage`), because the MCP server accepts any key until the first tool call.
