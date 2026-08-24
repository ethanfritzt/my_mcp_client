import { Client, SSEClientTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { Transport } from '@modelcontextprotocol/client';
import type { HttpServerConfig, MmcConfig, ServerConfig, SseServerConfig } from './config.js';
import { errorMessage, MmcError } from './errors.js';
import {
  DEFAULT_MAX_PAGES,
  paginateLinearIssues,
  type LinearIssuesPage
} from './pagination.js';

export type MmcTool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
};

export const DEFAULT_TIMEOUT_MS = 30_000;
const CLEANUP_TIMEOUT_MS = 1_000;
const CHILD_TERM_GRACE_MS = 100;

export type McpClientOptions = {
  timeoutMs?: number;
  /** Cancels the active connection and request when the caller is shutting down. */
  signal?: AbortSignal;
  /** Follow Linear list_issues pages and merge their issues in server order. */
  allPages?: boolean;
  /** Internal/test override for the safety page guard. */
  maxPages?: number;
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
  if (options.allPages && toolName !== 'list_issues') {
    throw new MmcError('INVALID_ARGUMENTS', '--all-pages is only supported for the Linear list_issues tool.');
  }

  return withMcpClient(config, serverName, options, async (client) => {
    if (!options.allPages) {
      return client.callTool(toolName, args);
    }

    let firstResponse: unknown;
    let hasFirstResponse = false;
    const mergedPage = await paginateLinearIssues(
      async (cursor) => {
        const pageArgs = cursor === undefined ? args : { ...args, cursor };
        const response = await client.callTool(toolName, pageArgs);
        if (!hasFirstResponse) {
          firstResponse = response;
          hasFirstResponse = true;
        }
        return extractLinearIssuesPage(response).page;
      },
      { maxPages: options.maxPages ?? DEFAULT_MAX_PAGES }
    );

    return mergeLinearIssuesPage(firstResponse, mergedPage);
  });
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
  let transport: Transport | undefined;

  try {
    transport = createTransport(server, serverName);
    return await withTimeout(
      async (signal) => {
        await client.connect(transport as Transport, { signal });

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
      new MmcError('MCP_TIMEOUT', `MCP operation timed out after ${timeoutMs}ms for server "${serverName}".`),
      options.signal
    );
  } catch (error) {
    if (error instanceof MmcError) {
      throw error;
    }

    if (options.signal?.aborted) {
      throw cancellationError(options.signal);
    }

    throw new MmcError('MCP_ERROR', errorMessage(error), { cause: error });
  } finally {
    await closeClient(client, transport);
  }
}

type ExtractedLinearIssuesPage = {
  page: LinearIssuesPage;
};

function extractLinearIssuesPage(value: unknown): ExtractedLinearIssuesPage {
  if (isLinearIssuesPage(value)) {
    return { page: value };
  }

  if (isRecord(value) && isLinearIssuesPage(value.structuredContent)) {
    return { page: value.structuredContent };
  }

  if (isRecord(value) && Array.isArray(value.content)) {
    for (const item of value.content) {
      if (!isRecord(item) || typeof item.text !== 'string') {
        continue;
      }

      try {
        const parsed = JSON.parse(item.text) as unknown;
        if (isLinearIssuesPage(parsed)) {
          return { page: parsed };
        }
      } catch {
        // Try the next text block. The normal MCP result may contain other text.
      }
    }
  }

  throw new Error('Linear list_issues returned an invalid paginated response.');
}

function mergeLinearIssuesPage(value: unknown, page: LinearIssuesPage): unknown {
  if (isLinearIssuesPage(value)) {
    return { ...value, ...page };
  }

  if (!isRecord(value)) {
    throw new Error('Linear list_issues returned an invalid paginated response.');
  }

  let merged: Record<string, unknown> = value;
  let foundPage = false;

  if (isLinearIssuesPage(value.structuredContent)) {
    merged = { ...merged, structuredContent: { ...value.structuredContent, ...page } };
    foundPage = true;
  }

  if (Array.isArray(value.content)) {
    const content = value.content.map((item) => {
      if (!isRecord(item) || typeof item.text !== 'string') {
        return item;
      }

      try {
        const parsed = JSON.parse(item.text) as unknown;
        if (!isLinearIssuesPage(parsed)) {
          return item;
        }

        foundPage = true;
        return { ...item, text: JSON.stringify({ ...parsed, ...page }) };
      } catch {
        return item;
      }
    });
    merged = { ...merged, content };
  }

  if (!foundPage) {
    throw new Error('Linear list_issues returned an invalid paginated response.');
  }

  return merged;
}

function isLinearIssuesPage(value: unknown): value is LinearIssuesPage {
  return Boolean(
    isRecord(value) &&
      typeof value.hasNextPage === 'boolean' &&
      Array.isArray(value.issues)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  timeoutError: MmcError,
  externalSignal?: AbortSignal
): Promise<T> {
  if (externalSignal?.aborted) {
    throw cancellationError(externalSignal);
  }

  const controller = new AbortController();
  let timeout: NodeJS.Timeout | undefined;
  let removeExternalListener: (() => void) | undefined;

  try {
    const operationPromise = operation(controller.signal);
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        controller.abort(timeoutError);
        reject(timeoutError);
      }, timeoutMs);
    });
    const cancellationPromise = externalSignal
      ? new Promise<never>((_, reject) => {
          const onAbort = () => {
            const reason = cancellationError(externalSignal);
            controller.abort(reason);
            reject(reason);
          };
          if (externalSignal.aborted) {
            onAbort();
          } else {
            externalSignal.addEventListener('abort', onAbort, { once: true });
            removeExternalListener = () => externalSignal.removeEventListener('abort', onAbort);
          }
        })
      : undefined;

    const pending = [operationPromise, timeoutPromise];
    if (cancellationPromise) {
      pending.push(cancellationPromise);
    }

    return await Promise.race(pending);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
    removeExternalListener?.();
    controller.abort();
  }
}

async function closeClient(client: Client, transport?: Transport): Promise<void> {
  const stdioTransport = transport instanceof StdioClientTransport ? transport : undefined;
  // StdioClientTransport clears its pid as soon as close() starts, so capture it
  // before asking the SDK to shut down.
  const pid = stdioTransport?.pid ?? null;
  const processClosed = stdioTransport ? observeTransportClose(stdioTransport) : undefined;
  const closePromise = Promise.resolve()
    .then(() => client.close())
    .catch(() => {
      // Cleanup is best-effort, but a failed close still gets the child fallback below.
    });

  await Promise.race([closePromise, delay(CLEANUP_TIMEOUT_MS)]);

  // The transport's close() has its own timeout and can resolve while the
  // child is still running. Check the captured process in either case.
  if (pid !== null && isProcessAlive(pid)) {
    await terminateStdioProcess(pid, processClosed);
  }
}

function observeTransportClose(transport: StdioClientTransport): Promise<void> {
  return new Promise((resolve) => {
    const onclose = transport.onclose;
    transport.onclose = () => {
      try {
        onclose?.();
      } finally {
        resolve();
      }
    };
  });
}

async function terminateStdioProcess(pid: number, processClosed?: Promise<void>): Promise<void> {
  if (!isProcessAlive(pid)) {
    return;
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }

  if (await waitForProcessShutdown(pid, processClosed, CHILD_TERM_GRACE_MS)) {
    return;
  }

  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // The process may have exited between the liveness check and kill.
  }

  await waitForProcessShutdown(pid, processClosed, CLEANUP_TIMEOUT_MS);
}

async function waitForProcessShutdown(
  pid: number,
  processClosed: Promise<void> | undefined,
  timeoutMs: number
): Promise<boolean> {
  const processExit = waitForProcessExit(pid, timeoutMs);
  if (!processClosed) {
    return processExit;
  }

  return Promise.race([processClosed.then(() => true), processExit]);
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (isProcessAlive(pid)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return false;
    }

    await delay(Math.min(10, remaining));
  }

  return true;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    timer.unref();
  });
}

function cancellationError(signal: AbortSignal): MmcError {
  const reason = signal.reason;
  return reason instanceof MmcError && reason.code === 'MCP_CANCELLED'
    ? reason
    : new MmcError('MCP_CANCELLED', 'MCP operation cancelled.');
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
    throw new MmcError('SERVER_NOT_FOUND', `Server not found in config: ${serverName}`);
  }

  return server;
}
