# Developer Handoff

## Current State

- `mmc` is implemented as a small Commander-based CLI.
- MCP servers are connected through `@modelcontextprotocol/client` using stdio, Streamable HTTP, or legacy SSE transports.
- Config loading, validation, timeout handling, and cleanup are all wired.
- Tool calls are blocked by default when the tool name looks destructive.

## Key Files

- `src/index.ts`: executable entrypoint.
- `src/cli.ts`: command parsing and JSON output.
- `src/config.ts`: config discovery and validation.
- `src/mcp-client.ts`: stdio/HTTP/SSE transports, remote header resolution, ping/list/call lifecycle, timeout wrapper.
- `src/safety.ts`: write-like tool guard.

## Operational Notes

- Config lookup order is `--config`, `./server_config.json`, then `~/.config/my_mcp_client/server_config.json`.
- `servers` returns `{ name, transport }` for each configured server.
- `ping`, `tools`, `tool`, and `call` all open a fresh MCP client connection and close it after use.
- `--timeout-ms` wraps connect, request, and cleanup with best-effort shutdown.
- `--allow-write` only bypasses the tool-name safety gate; it does not change config validation.
- Stdio servers may set `cwd`; it is passed to the MCP transport as the child process working directory.
- Remote HTTP/SSE URLs are limited to `http:` and `https:`. Header values support `${ENV_VAR}` references, resolved from the client process environment when connecting.
- Missing remote header variables produce errors containing only the variable/header/server identifiers, never credential values.

## Extension Points

- Add new CLI commands in `src/cli.ts`.
- Add config fields in `src/config.ts` and document them in `README.md`.
- Adjust safety heuristics in `src/safety.ts` if the tool naming pattern changes.
- Extend transport handling in `src/mcp-client.ts` if additional MCP transports are added later.

## Known Limitations

- JSON config only.
- Safety is based on tool name heuristics, not tool schema introspection.
- Timeout and cleanup are operation-level, not per-RPC-stage.
