import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type JsonRpcRequest = {
  jsonrpc: '2.0';
  id?: string | number;
  method: string;
  params?: unknown;
};

type ResponseBehavior = {
  delayMs?: number;
  malformed?: boolean;
  status?: number;
  protocolError?: { code: number; message: string };
};

export type RemoteMcpServerOptions = {
  transport: 'http' | 'sse';
  connectStatus?: number;
  behaviors?: Partial<Record<string, ResponseBehavior>>;
};

export type RemoteRequest = {
  method: string;
  path: string;
  headers: Record<string, string>;
  rpcMethod?: string;
  aborted: boolean;
  completed: boolean;
};

export type RemoteMcpServer = {
  url: string;
  requests: RemoteRequest[];
  readonly activeSseConnections: number;
  close: () => Promise<void>;
  waitForIdle: () => Promise<void>;
};

type SseConnection = {
  response: ServerResponse;
  request: IncomingMessage;
};

export async function startRemoteMcpServer(options: RemoteMcpServerOptions): Promise<RemoteMcpServer> {
  const requests: RemoteRequest[] = [];
  const sseConnections = new Set<SseConnection>();
  const pendingResponses = new Set<RemoteRequest>();
  const server = createServer((request, response) => {
    void handleRequest(request, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'text/plain' });
      }
      response.end('fixture request failed');
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}${options.transport === 'sse' ? '/sse' : '/mcp'}`;

  return {
    url,
    requests,
    get activeSseConnections() {
      return sseConnections.size;
    },
    close: async () => {
      for (const connection of sseConnections) {
        connection.response.destroy();
        connection.request.socket?.destroy();
      }
      server.closeAllConnections();

      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
    waitForIdle: async () => {
      const deadline = Date.now() + 1_000;
      while ((sseConnections.size > 0 || pendingResponses.size > 0) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
  };

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const record: RemoteRequest = {
      method: request.method ?? '',
      path: request.url ?? '',
      headers: getHeaders(request),
      aborted: false,
      completed: false
    };
    requests.push(record);

    request.once('aborted', () => {
      record.aborted = true;
      pendingResponses.delete(record);
    });
    response.once('close', () => {
      if (!record.completed) {
        record.aborted = true;
        pendingResponses.delete(record);
      }
    });

    if (options.transport === 'sse' && request.method === 'GET') {
      handleSseConnect(request, response, record);
      return;
    }

    if (options.transport === 'sse' && request.method === 'POST') {
      await handleSseMessage(request, response, record);
      return;
    }

    if (options.transport === 'http' && request.method === 'DELETE') {
      sendJson(response, 200, {});
      record.completed = true;
      return;
    }

    if (options.transport !== 'http' || request.method !== 'POST') {
      response.writeHead(405, { 'content-type': 'text/plain' });
      response.end('method not allowed');
      record.completed = true;
      return;
    }

    const message = await readJson(request);
    if (!message) {
      sendJson(response, 400, { error: 'invalid request body' });
      record.completed = true;
      return;
    }

    record.rpcMethod = message.method;
    await respondToMessage(message, options.behaviors?.[message.method], response, record, 'http');
  }

  function handleSseConnect(request: IncomingMessage, response: ServerResponse, record: RemoteRequest): void {
    if (options.connectStatus !== undefined) {
      response.writeHead(options.connectStatus, { 'content-type': 'text/plain' });
      response.end('fixture connection failure');
      record.completed = true;
      return;
    }

    response.writeHead(200, {
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'content-type': 'text/event-stream'
    });
    response.write(`event: endpoint\ndata: /message\n\n`);
    const connection = { response, request };
    sseConnections.add(connection);
    request.once('close', () => sseConnections.delete(connection));
    response.once('close', () => sseConnections.delete(connection));
  }

  async function handleSseMessage(
    request: IncomingMessage,
    response: ServerResponse,
    record: RemoteRequest
  ): Promise<void> {
    const message = await readJson(request);
    if (!message) {
      response.writeHead(400, { 'content-type': 'text/plain' });
      response.end('invalid request body');
      record.completed = true;
      return;
    }

    record.rpcMethod = message.method;
    const behavior = options.behaviors?.[message.method];
    const delayMs = behavior?.delayMs ?? 0;
    pendingResponses.add(record);
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    pendingResponses.delete(record);

    if (record.aborted) {
      return;
    }

    if (behavior?.status !== undefined) {
      response.writeHead(behavior.status, { 'content-type': 'text/plain' });
      response.end('fixture status failure');
      record.completed = true;
      return;
    }

    response.writeHead(202);
    response.end();
    record.completed = true;

    if (message.id === undefined) {
      return;
    }

    const payload = behavior?.malformed ? '{malformed' : makeResponse(message, behavior);
    for (const connection of sseConnections) {
      connection.response.write(`data: ${payload}\n\n`);
    }
  }

  async function respondToMessage(
    message: JsonRpcRequest,
    behavior: ResponseBehavior | undefined,
    response: ServerResponse,
    record: RemoteRequest,
    transport: 'http' | 'sse'
  ): Promise<void> {
    const delayMs = behavior?.delayMs ?? 0;
    pendingResponses.add(record);
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    pendingResponses.delete(record);

    if (record.aborted || response.destroyed) {
      return;
    }

    if (behavior?.status !== undefined) {
      response.writeHead(behavior.status, { 'content-type': 'text/plain' });
      response.end('fixture status failure');
      record.completed = true;
      return;
    }

    if (message.id === undefined) {
      sendJson(response, 200, {});
      record.completed = true;
      return;
    }

    if (message.method === 'initialize') {
      response.setHeader('mcp-session-id', 'remote-fixture-session');
    }

    if (behavior?.malformed) {
      response.writeHead(200, { 'content-type': transport === 'http' ? 'application/json' : 'text/event-stream' });
      response.end('{malformed');
      record.completed = true;
      return;
    }

    sendJson(response, 200, JSON.parse(makeResponse(message, behavior)));
    record.completed = true;
  }

  function sendJson(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  }

  function makeResponse(message: JsonRpcRequest, behavior: ResponseBehavior | undefined): string {
    if (behavior?.protocolError) {
      return JSON.stringify({ jsonrpc: '2.0', id: message.id, error: behavior.protocolError });
    }

    switch (message.method) {
      case 'initialize':
        return JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: getRequestedProtocolVersion(message.params),
            capabilities: { tools: {} },
            serverInfo: { name: 'remote-fixture', version: '0.1.0' }
          }
        });
      case 'ping':
        return JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} });
      case 'tools/list':
        return JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: getTools() } });
      case 'tools/call':
        return JSON.stringify({ jsonrpc: '2.0', id: message.id, result: callTool(message.params) });
      default:
        return JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: `Method not found: ${message.method}` }
        });
    }
  }
}

async function readJson(request: IncomingMessage): Promise<JsonRpcRequest | undefined> {
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk));
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRpcRequest;
    return parsed && typeof parsed.method === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function getHeaders(request: IncomingMessage): Record<string, string> {
  return Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(',') : value ?? ''])
  );
}

function getRequestedProtocolVersion(params: unknown): string {
  if (params && typeof params === 'object' && 'protocolVersion' in params && typeof params.protocolVersion === 'string') {
    return params.protocolVersion;
  }

  return '2025-06-18';
}

function getTools(): unknown[] {
  return [
    {
      name: 'echo',
      description: 'Echo a message.',
      inputSchema: { type: 'object', properties: { message: { type: 'string' } } }
    },
    {
      name: 'add',
      description: 'Add two numbers.',
      inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } }
    }
  ];
}

function callTool(params: unknown): unknown {
  if (!params || typeof params !== 'object' || !('name' in params)) {
    return { isError: true, content: [{ type: 'text', text: 'Missing tool name' }] };
  }

  const name = String(params.name);
  const args = 'arguments' in params && params.arguments && typeof params.arguments === 'object'
    ? (params.arguments as Record<string, unknown>)
    : {};

  if (name === 'echo') {
    return {
      content: [{ type: 'text', text: String(args.message ?? '') }],
      structuredContent: { echoed: args.message ?? null }
    };
  }

  if (name === 'add') {
    const sum = Number(args.a ?? 0) + Number(args.b ?? 0);
    return { content: [{ type: 'text', text: String(sum) }], structuredContent: { sum } };
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
}
