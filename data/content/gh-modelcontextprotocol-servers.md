# Model Context Protocol (MCP) Reference Servers

Reference server implementations demonstrating how **Model Context Protocol (MCP)** gives AI agents standardized, auditable access to filesystems, Git repositories, web fetchers, memory graphs, and structured reasoning tools.

## Architecture Principles

- Clean JSON-RPC 2.0 transport over stdio or Streamable HTTP.
- Explicit tool schemas and permission boundaries so host applications can enforce workspace isolation and human-in-the-loop approval.
