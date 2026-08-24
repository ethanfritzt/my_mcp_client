import { Client, SSEClientTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { Transport } from '@modelcontextprotocol/client';
import type { HttpServerConfig, MmcConfig, ServerConfig, SseServerConfig } from './config.js';

export type MmcTool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
};

export const DEFAULT_TIMEOUT_MS = 30_000;
const CLEANUP_TIMEOUT_MS = 1_000;

export type McpClientOptions = {
  timeoutMs?: number;
};

type ConnectedMcpClient = {
  ping: () => Promise<void>;
  listTools: () => Promise<MmcTool[]>;
  callTool: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
};

export async function pingServer(config: MmcConfig, serverName: string, options: McpClientOptions = {}): Promise<void> {
  await withMcpClient(config, serverName, options, async (client) => client.ping());
}

export async function listTools(config: MmcConfig, serverName: string, options: McpClientOptions = {}): Promise<MmcTool[]> {
  return withMcpClient(config, serverName, options, async (client) => client.listTools());
}

export async function callTool(
  config: MmcConfig,
  serverName: string,
  toolName: string,
  args: Record<string, unknown>,
  options: McpClientOptions = {}
): Promise<unknown> {
  return withMcpClient(config, serverName, options, async (client) => client.callTool(toolName, args));
}

async function withMcpClient<T>(
  config: MmcConfig,
  serverName: string,
  options: McpClientOptions,
  callback: (client: ConnectedMcpClient) => Promise<T>
): Promise<T> {
  const server = getServer(config, serverName);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const client = new Client({ name: 'my_mcp_client', version: '0.1.0' });
  const transport = createTransport(server, serverName);

  try {
    return await withTimeout(
      async (signal) => {
        await client.connect(transport, { signal });

        return callback({
          ping: async () => {
            await client.ping({ signal });
          },
          listTools: async () => {
            const tools: MmcTool[] = [];
            const seenCursors = new Set<string>();
            let cursor: string | undefined;

            while (true) {
              const result = await client.request(
                {
                  method: 'tools/list',
                  params: cursor === undefined ? undefined : { cursor }
                },
                { signal }
              );
              tools.push(...result.tools);

              const nextCursor = result.nextCursor;
              if (nextCursor === undefined) {
                return tools;
              }

              if (typeof nextCursor !== 'string' || nextCursor.length === 0) {
                throw new Error('MCP tools/list returned an invalid pagination cursor.');
              }

              if (seenCursors.has(nextCursor)) {
                throw new Error(`MCP tools/list returned a repeated pagination cursor: ${nextCursor}`);
              }

              seenCursors.add(nextCursor);
              cursor = nextCursor;
            }
          },
          callTool: async (toolName, args) => client.callTool({ name: toolName, arguments: args }, { signal })
        });
      },
      timeoutMs,
      `MCP operation timed out after ${timeoutMs}ms for server "${serverName}".`
    );
  } finally {
    await closeClient(client);
  }
}

async function withTimeout<T>(operation: (signal: AbortSignal) => Promise<T>, timeoutMs: number, message: string): Promise<T> {
  const controller = new AbortController();
  let timeout: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new Error(message));
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }

    controller.abort();
  }
}

async function closeClient(client: Client): Promise<void> {
  try {
    await withTimeout(
      () => client.close(),
      CLEANUP_TIMEOUT_MS,
      `MCP client cleanup timed out after ${CLEANUP_TIMEOUT_MS}ms.`
    );
  } catch {
    // Cleanup is best-effort and should not mask the operation failure.
  }
}

function createTransport(server: ServerConfig, serverName: string): Transport {
  if (server.transport === undefined || server.transport === 'stdio') {
    return new StdioClientTransport({
      command: server.command,
      args: server.args,
      cwd: server.cwd,
      env: server.env,
      stderr: 'inherit'
    });
  }

  const remoteServer = server as HttpServerConfig | SseServerConfig;
  const headers = remoteServer.headers
    ? resolveRemoteHeaders(remoteServer.headers, serverName)
    : undefined;
  const requestInit = headers ? { headers } : undefined;

  if (remoteServer.transport === 'http') {
    return new StreamableHTTPClientTransport(new URL(remoteServer.url), { requestInit });
  }

  return new SSEClientTransport(new URL(remoteServer.url), { requestInit });
}

function resolveRemoteHeaders(headers: Record<string, string>, serverName: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name, resolveHeaderValue(value, name, serverName)])
  );
}

function resolveHeaderValue(value: string, headerName: string, serverName: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_reference, variableName: string) => {
    const secret = process.env[variableName];

    if (secret === undefined) {
      throw new Error(
        `Missing environment variable "${variableName}" required by remote header "${headerName}" on server "${serverName}".`
      );
    }

    return secret;
  });
}

function getServer(config: MmcConfig, serverName: string): ServerConfig {
  const server = config.mcpServers[serverName];

  if (!server) {
    throw new Error(`Server not found in config: ${serverName}`);
  }

  return server;
}
