Lara Translate MCP Server
-------------------------------

Translation with language detection, context-aware translations, translation memories and glossaries. Documentation: https://github.com/translated/lara-mcp

Remote MCP server
-----------------

The connector calls the official remote MCP server hosted by Translated over Streamable HTTP:

    https://mcp.laratranslate.com/v1

No MCP server runs next to the engine. The 22 tools (`translate`, `detect_language`, `list_languages`, translation memories, glossaries) come from the remote server; they are the tools of `@translated/lara-mcp`.

Authentication
--------------

`LARA_ACCESS_KEY_ID` and `LARA_ACCESS_KEY_SECRET` - the Lara access key. They are sent as the `x-lara-access-key-id` and `x-lara-access-key-secret` headers to the MCP server only.
