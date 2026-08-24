# my_mcp_client

`my_mcp_client` is a small shell-first MCP client for deterministic server discovery and tool invocation.

The CLI command is `mmc`.

```text
Pi -> mmc -> MCP servers
```

## What It Does

- List configured MCP servers.
- Ping a server.
- List and inspect MCP tools.
- Call MCP tools with explicit JSON arguments.
- Produce a Linear task report without changing generic MCP call behavior.
- Print JSON output suitable for scripts and `jq`.

## Requirements

- Node.js 20 or newer.
- A valid MCP server config file.

## Setup

```bash
npm install
```

Use the example config as a starting point:

```bash
cp examples/server_config.example.json server_config.json
```

Update any local paths in the config, then run:

```bash
npm run dev -- servers --config server_config.json
```

Build and test:

```bash
npm run build
npm test
```

Install the CLI locally if you want `mmc` on your PATH:

```bash
npm link
```

## Configuration

`mmc` supports local stdio MCP servers and remote Streamable HTTP/SSE MCP servers.

Stdio server config:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "cwd": "/tmp",
      "env": {
        "EXAMPLE": "value"
      }
    }
  }
}
```

Streamable HTTP server config:

```json
{
  "mcpServers": {
    "linear": {
      "transport": "http",
      "url": "https://mcp.linear.app/mcp",
      "headers": {
        "Authorization": "Bearer ${LINEAR_API_KEY}"
      }
    }
  }
}
```

Legacy SSE server config:

```json
{
  "mcpServers": {
    "legacy": {
      "transport": "sse",
      "url": "https://example.com/sse"
    }
  }
}
```

Lookup order:

```text
--config <path>
./server_config.json
~/.config/my_mcp_client/server_config.json
```

Validation rules:

- `mcpServers` must be an object.
- Each stdio server must have a non-empty `command`.
- Stdio `args`, if present, must be an array of strings.
- Stdio `cwd`, if present, must be a non-empty string and is used as the spawned server's working directory.
- Stdio `env`, if present, must be an object with string values.
- Remote servers must set `transport` to `http` or `sse` and include an `http:` or `https:` URL.
- Remote `headers`, if present, must be an object with string values.
- `safety.mode`, if present, must be `heuristic` or `allowlist`.
- `safety.allow`, if present, must be an array of exact `server:tool` names.

`env` is passed through to spawned stdio MCP server processes. `cwd` sets their working directory. `headers` is passed to remote MCP server requests. In remote header values, `${ENV_VAR}` references the corresponding process environment variable, so credentials do not need to be stored in the JSON file:

```json
"headers": {
  "Authorization": "Bearer ${MCP_API_TOKEN}"
}
```

References are resolved only when connecting to the remote server. If a referenced variable is not set, the operation fails with the variable and header name, but never the missing or resolved credential value.

## Command Reference

```bash
mmc servers
mmc ping <server>
mmc tools <server>
mmc tools <server> --names-only
mmc tools <server> --summary
mmc tool <server> <tool>
mmc report <server> [list_issues-json]
mmc report <server> [list_issues-json] --all-pages
mmc call <server> <tool> '<json>'
mmc call <server> <tool> --args-file <path>
mmc call <server> <tool> --output-file result.json
mmc call <server> <tool> --args-stdin
mmc call <server> list_issues '<json>' --all-pages
mmc --validate-args call <server> <tool> '<json>'
mmc report linear --view all
```

Global flags:

```bash
--config <path>
--timeout-ms <ms>
--allow-write
--validate-args
--json-errors
--compact             (`--compact-json` is an alias)
```

`--json-errors` is opt-in. On failure, it writes this shape to stderr and keeps stdout empty:

```json
{
  "error": {
    "code": "INVALID_TIMEOUT",
    "message": "--timeout-ms must be a positive integer."
  }
}
```

Error codes are stable identifiers. Current codes include `CONFIG_NOT_FOUND`, `CONFIG_READ_FAILED`, `CONFIG_INVALID`, `INVALID_ARGUMENTS`, `ARGUMENTS_READ_FAILED`, `CLI_USAGE`, `INVALID_TIMEOUT`, `INVALID_OUTPUT_OPTIONS`, `OUTPUT_SERIALIZATION_FAILED`, `OUTPUT_WRITE_FAILED`, `REPORT_INVALID_RESPONSE`, `SAFETY_BLOCKED`, `SERVER_NOT_FOUND`, `TOOL_NOT_FOUND`, `MCP_TIMEOUT`, `MCP_CANCELLED`, `MCP_ERROR`, and `INTERNAL_ERROR`. Error messages are redacted for common credentials, tokens, passwords, and URL credentials. The default human-readable stderr output is unchanged.

`--validate-args` opts into preflight validation of `call` arguments against the selected tool's server-provided `inputSchema`. It performs `tools/list`, and only sends `tools/call` when validation succeeds. Validation failures are reported on stderr and the tool is not invoked.

`tools` output options:

```text
--names-only       Print a JSON array of tool names (`--name-only` is an alias)
--summary          Print a JSON array of names and descriptions, without schemas
```

`call` argument and output options:

```text
--args-file <path>
--args-stdin
--output-file <path>  Write the complete call result to this file instead of stdout
--all-pages           Follow and merge all pages for Linear list_issues
```

`--output` is an alias for `--output-file`. Output files are overwritten when the call succeeds. No output is truncated. `--compact` removes indentation from JSON output (including output files); without it, existing pretty-printed output is unchanged.

`--all-pages` is available for the Linear `list_issues` tool. It follows the
`hasNextPage`/`cursor` response contract, merges `issues` in page order, and
uses one MCP connection for the complete operation. Pagination stops safely on
invalid or repeated cursors and has a 100-page maximum. Without `--all-pages`,
`call` remains a single MCP tool call and returns the raw result unchanged.

Examples:

```bash
mmc servers
mmc ping linear
mmc tools linear
mmc tool linear list_issues
mmc call linear list_issues '{"assignee":"me"}'
mmc call linear list_issues --args-file args.json
cat args.json | mmc call linear list_issues --args-stdin
mmc call linear list_issues '{"assignee":"me"}' --all-pages
```

Output shape:

- `servers` prints `[{ name, transport }]`, where transport is `stdio`, `http`, or `sse`.
- `ping` prints `{ ok: true, server }`.
- `tools` prints the tool list returned by the server. `--names-only` prints only a JSON array of names; `--summary` prints names and descriptions without `inputSchema`.
- `tool` prints the matching tool schema.
- `call` prints the raw MCP tool result, or writes that complete result to `--output-file` without printing it to stdout.
- `report` calls the configured server's read-only `list_issues` tool and prints a task report. The default `active` view excludes tasks marked archived; `--view all` includes every task returned by the tool. Both views include total/actionable/non-actionable counts and counts grouped by explicit status name.
- `report` treats only the explicit status names `Done`, `Canceled`, and `Duplicate` as non-actionable. In particular, a task named `UAT` remains actionable even when its `statusType` is `completed`.
- Archive metadata is preserved per task and summarized separately when the server returns `archived`, `isArchived`, or `archivedAt`. If the server omits archive metadata, the task remains in the active view and the report marks the archive state as unknown. The `all` view cannot include archived tasks that `list_issues` did not return.
- The report layer is intentionally separate from generic `call`; existing calls remain raw pass-through calls. Its optional positional JSON is passed to `list_issues` (default `{}`). It supports `--all-pages`, `--output-file`, and `--compact`.

All output modes remain valid JSON. The default output is unchanged, and large responses are never silently truncated.

## Safety

`mmc` applies a best-effort safety gate before tool calls. It is **not a security boundary**: tool names and MCP metadata are untrusted, and a server can perform writes through a tool with a harmless name. Keep credentials and server access restricted accordingly.

By default, the `heuristic` policy tokenizes tool names (including camelCase) and blocks names containing write-like words such as `delete`, `destroy`, `remove`, `create`, `update`, `write`, `publish`, or `shutdown`. This may produce false positives; configure exact exceptions when appropriate:

```json
{
  "mcpServers": {
    "linear": { "transport": "http", "url": "https://mcp.linear.app/mcp" }
  },
  "safety": {
    "allow": ["linear:create_issue"]
  }
}
```

For a strict policy, require every call to be explicitly listed:

```json
{
  "safety": {
    "mode": "allowlist",
    "allow": ["linear:list_issues", "linear:get_issue"]
  }
}
```

Entries are exact `server:tool` matches. An explicit `--allow-write` remains available as a per-invocation override:

```bash
mmc --allow-write call linear delete_issue '{"id":"LIN-123"}'
```

## Timeouts

`--timeout-ms` controls the full MCP operation timeout. The default is `30000`.

Tool arguments can be supplied as inline JSON, from a file, or from stdin. Exactly one source is required. File and stdin input must contain a JSON object, just like inline input.

`--validate-args` is disabled by default, preserving the existing pass-through behavior. When enabled, `mmc` validates against the tool's JSON Schema using Ajv's draft-07 dialect with all errors reported. Common object, array, scalar, enum, composition, and reference keywords are supported by Ajv; unsupported or invalid schemas fail closed with a clear error. Format validation is not enabled by default.

The value must be a positive integer.

## Cancellation and signals

`SIGINT` and `SIGTERM` cancel the active MCP operation. The client aborts the request, closes the transport, and terminates a local stdio child if cleanup does not finish promptly. The process exits with `130` for `SIGINT` and `143` for `SIGTERM`; cancellation errors use the `MCP_CANCELLED` JSON error code.

## Architecture

```text
src/index.ts      executable entrypoint
src/cli.ts        command parsing, JSON input parsing, JSON output
src/config.ts     config discovery and validation
src/safety.ts     write-like tool call guard
src/validation.ts JSON Schema tool-argument preflight validation
src/mcp-client.ts MCP server lookup, stdio/HTTP/SSE transports, timeout, cleanup, and calls
src/pagination.ts  safe Linear list_issues pagination and deterministic merging
src/linear-report.ts Linear task actionability and active/all reporting
```

## Developer Handoff

See `docs/developer-handoff.md` for the current implementation notes, extension points, and known limitations.
