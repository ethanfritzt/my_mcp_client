# Developer Handoff

## Current State

- `mmc` is implemented as a small Commander-based CLI.
- MCP servers are connected through `@modelcontextprotocol/client` using stdio, Streamable HTTP, or legacy SSE MCP transports.
- Config loading, validation, timeout handling, signal cancellation, and cleanup are wired.
- Tool calls are blocked by default when the tool name looks destructive.
- Human-readable errors remain the default; `--json-errors` emits stable, redacted error objects on stderr.
- Optional `--validate-args` preflights tool arguments against the selected tool's JSON Schema.

## Key Files

- `src/index.ts`: executable entrypoint.
- `src/cli.ts`: command parsing, signal handlers, JSON input/output, and error formatting.
- `src/config.ts`: config discovery and validation.
- `src/errors.ts`: stable error codes, typed errors, and sensitive-value redaction.
- `src/mcp-client.ts`: stdio/HTTP/SSE transports, remote header resolution, request cancellation, ping/list/call lifecycle, timeout, cleanup, and paginated calls.
- `src/pagination.ts`: reusable Linear `list_issues` cursor pagination, validation, max-page guard, and deterministic issue merging.
- `src/safety.ts`: write-like tool guard.

## Operational Notes

- Config lookup order is `--config`, `./server_config.json`, then `~/.config/my_mcp_client/server_config.json`.
- `servers` returns `{ name, transport }` for each configured server.
- `ping`, `tools`, `tool`, and `call` all open a fresh MCP client connection and close it after use.
- `--timeout-ms` wraps connect and request work. Timeout cancellation and signal cancellation both abort the MCP request before best-effort shutdown.
- `SIGINT` and `SIGTERM` are handled for the duration of a CLI invocation. Stdio child cleanup has a bounded wait and a SIGTERM/SIGKILL fallback.
- Cleanup failures are deliberately not allowed to replace the operation error.
- `--allow-write` only bypasses the tool-name safety gate; it does not change config validation.
- Stdio servers may set `cwd`; it is passed to the MCP transport as the child process working directory.
- Remote HTTP/SSE URLs are limited to `http:` and `https:`. Header values support `${ENV_VAR}` references, resolved from the client process environment when connecting.
- Missing remote header variables produce errors containing only the variable/header/server identifiers, never credential values.
- `--validate-args` is opt-in and performs an additional `tools/list` before `tools/call`; invalid arguments fail without invoking the tool.
- `call --all-pages` is limited to Linear `list_issues`, follows pages over one MCP connection, and stops with an error for invalid/repeated cursors or after 100 pages.

## Extension Points

- Add new CLI commands in `src/cli.ts`.
- Add config fields in `src/config.ts` and document them in `README.md`.
- Add stable error codes in `src/errors.ts` when introducing new user-visible failure classes.
- Adjust safety heuristics in `src/safety.ts` if the tool naming pattern changes.
- Extend JSON Schema validation behavior in `src/validation.ts` if the supported schema dialect or formats change.
- Extend transport handling in `src/mcp-client.ts` if additional MCP transports are added later.

## Known Limitations

- JSON config only.
- Safety is based on tool name heuristics, not tool schema introspection.
- Argument validation is opt-in, uses Ajv's draft-07 dialect, and does not enable format validators by default. Invalid or unsupported schemas fail closed when validation is requested.
- Validation requires an additional `tools/list` request and uses the schema returned by that request; schemas can change between invocations.
- Timeout and cleanup are operation-level, not per-RPC-stage.
- Redaction covers common credential formats; applications should still avoid putting secrets in server error messages.
