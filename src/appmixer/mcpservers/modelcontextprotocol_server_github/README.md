GitHub MCP Server
-------------------------------

GitHub repositories, issues, pull requests and code search for AI agents. Documentation: https://github.com/github/github-mcp-server

Remote MCP server
-----------------

The connector calls the official remote MCP server hosted by GitHub over Streamable HTTP:

    https://api.githubcopilot.com/mcp/

No MCP server runs next to the engine. The tools (`get_me`, `get_file_contents`, `create_or_update_file`, `issue_read`, `issue_write`, `pull_request_read`, `create_pull_request`, `search_code`, ... - the server's default toolsets, about 45 tools) come from the remote server; it is the hosted form of `github/github-mcp-server`. The reference server `@modelcontextprotocol/server-github`, which this connector bundled before, was archived in May 2025.

An AI agent pays for every tool definition in its context: select only the tools a flow needs in the **Tools** field of MCP - Github.

Authentication
--------------

`GITHUB_PERSONAL_ACCESS_TOKEN` - a GitHub personal access token (classic or fine-grained) with access to the repositories the flow works with. It is sent as `Authorization: Bearer <token>` to the MCP server only. Organisations that restrict personal access tokens or have the "MCP servers in Copilot" policy off may refuse the server.
