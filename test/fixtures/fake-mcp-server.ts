import { appendFileSync } from 'node:fs';

type JsonRpcRequest = {
  jsonrpc: '2.0';
  id?: string | number;
  method: string;
  params?: unknown;
};

type JsonRpcResponse = {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
  };
};

let buffer = '';

writeWorkingDirectory();
writeLifecycleEvent('started');

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;

  while (true) {
    const newlineIndex = buffer.indexOf('\n');
    if (newlineIndex === -1) {
      break;
    }

    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);

    if (line.length > 0) {
      handleLine(line);
    }
  }
});

process.stdin.on('end', () => {
  if (process.env.MMC_FAKE_SERVER_IGNORE_STDIN_END !== '1') {
    shutdown();
  }
});
if (process.env.MMC_FAKE_SERVER_IGNORE_STDIN_END === '1') {
  setInterval(() => {}, 1_000);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

let shuttingDown = false;

function shutdown(): void {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  writeLifecycleEvent('closed');
  process.exit(0);
}

function handleLine(line: string): void {
  let message: JsonRpcRequest;

  try {
    message = JSON.parse(line) as JsonRpcRequest;
  } catch {
    return;
  }

  if (message.id === undefined) {
    return;
  }

  if (process.env.MMC_FAKE_SERVER_HANG_METHOD === message.method) {
    return;
  }

  if (
    message.method === 'tools/list' &&
    process.env.MMC_FAKE_SERVER_HANG_CURSOR !== undefined &&
    process.env.MMC_FAKE_SERVER_HANG_CURSOR === getCursor(message.params)
  ) {
    return;
  }

  if (message.method === 'tools/call' && getToolName(message.params) === 'list_issues') {
    const cursor = getToolArgumentCursor(message.params);
    if (
      process.env.MMC_FAKE_SERVER_ISSUES_HANG_CURSOR !== undefined &&
      process.env.MMC_FAKE_SERVER_ISSUES_HANG_CURSOR === cursor
    ) {
      return;
    }
    if (
      process.env.MMC_FAKE_SERVER_ISSUES_ERROR_CURSOR !== undefined &&
      process.env.MMC_FAKE_SERVER_ISSUES_ERROR_CURSOR === cursor
    ) {
      sendError(message.id, -32603, `Intentional issue page failure for cursor: ${cursor}`);
      return;
    }
  }

  switch (message.method) {
    case 'initialize':
      sendResult(message.id, {
        protocolVersion: getRequestedProtocolVersion(message.params),
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-mcp-server', version: '0.1.0' }
      });
      break;
    case 'ping':
      sendResult(message.id, {});
      break;
    case 'tools/list': {
      const page = getToolsPage(message.params);
      sendResult(message.id, page);
      break;
    }
    case 'tools/call':
      handleToolCall(message.id, message.params);
      break;
    default:
      sendError(message.id, -32601, `Method not found: ${message.method}`);
  }
}

function handleToolCall(id: string | number, params: unknown): void {
  if (!params || typeof params !== 'object' || !('name' in params)) {
    sendError(id, -32602, 'Tool call params must include a tool name.');
    return;
  }

  const name = String(params.name);
  writeLifecycleEvent(`call:${name}`);
  const args = 'arguments' in params && params.arguments && typeof params.arguments === 'object'
    ? (params.arguments as Record<string, unknown>)
    : {};

  switch (name) {
    case 'echo':
      sendResult(id, {
        content: [{ type: 'text', text: String(args.message ?? '') }],
        structuredContent: { echoed: args.message ?? null }
      });
      break;
    case 'add':
      sendResult(id, {
        content: [{ type: 'text', text: String(Number(args.a ?? 0) + Number(args.b ?? 0)) }],
        structuredContent: { sum: Number(args.a ?? 0) + Number(args.b ?? 0) }
      });
      break;
    case 'fail_tool':
      sendResult(id, {
        isError: true,
        content: [{ type: 'text', text: 'Intentional fake tool failure' }]
      });
      break;
    case 'delete_issue':
      sendResult(id, {
        content: [{ type: 'text', text: 'deleted' }],
        structuredContent: { deleted: true }
      });
      break;
    case 'list_issues': {
      if (process.env.MMC_FAKE_SERVER_LINEAR_REPORT === '1') {
        sendResult(id, {
          structuredContent: {
            issues: [
              {
                id: '1',
                identifier: 'LIN-1',
                title: 'Verify release',
                status: { name: 'UAT', type: 'completed' },
                archived: false
              },
              {
                id: '2',
                identifier: 'LIN-2',
                title: 'Ship release',
                status: { name: 'Done', type: 'completed' },
                archived: false
              },
              {
                id: '3',
                identifier: 'LIN-3',
                title: 'Canceled experiment',
                status: { name: 'Canceled', type: 'canceled' },
                archived: false
              },
              {
                id: '4',
                identifier: 'LIN-4',
                title: 'Duplicate report',
                status: { name: 'Duplicate', type: 'completed' },
                archived: true
              },
              {
                id: '5',
                identifier: 'LIN-5',
                title: 'Build feature',
                status: { name: 'In Progress', type: 'started' },
                archived: false
              }
            ]
          }
        });
      } else {
        const page = getIssuesPage(args);
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify(page) }],
          structuredContent: page
        });
      }
      break;
    }
    default:
      sendError(id, -32602, `Unknown tool: ${name}`);
  }
}

function getToolsPage(params: unknown): { tools: unknown[]; nextCursor?: unknown } {
  const tools = getTools();
  const mode = process.env.MMC_FAKE_SERVER_TOOLS_PAGINATION;
  const cursor = getCursor(params);

  if (!mode) {
    return { tools };
  }

  if (cursor === undefined) {
    if (mode === 'invalid') {
      return { tools: tools.slice(0, 2), nextCursor: '' };
    }

    return { tools: tools.slice(0, 2), nextCursor: 'page-2' };
  }

  if (cursor === 'page-2') {
    return {
      tools: tools.slice(2),
      ...(mode === 'repeat' ? { nextCursor: 'page-2' } : {})
    };
  }

  return { tools: [] };
}

type FakeIssuesPage = {
  hasNextPage: boolean;
  cursor: string | null;
  issues: Array<{ identifier: string }>;
};

function getIssuesPage(args: Record<string, unknown>): FakeIssuesPage {
  const cursor = typeof args.cursor === 'string' ? args.cursor : undefined;
  const mode = process.env.MMC_FAKE_SERVER_ISSUES_PAGINATION;
  const issues = (start: number, end: number) => Array.from(
    { length: end - start + 1 },
    (_, index) => ({ identifier: `ISSUE-${start + index}` })
  );

  if (mode === 'invalid') {
    return { hasNextPage: true, cursor: '', issues: issues(1, 2) };
  }

  if (cursor === undefined) {
    return mode === 'many'
      ? { hasNextPage: true, cursor: 'issue-2', issues: issues(1, 2) }
      : { hasNextPage: true, cursor: 'issue-2', issues: issues(1, 2) };
  }

  const pageNumber = Number(cursor.replace('issue-', ''));
  if (!Number.isSafeInteger(pageNumber) || pageNumber < 2) {
    return { hasNextPage: false, cursor: null, issues: [] };
  }

  if (mode === 'repeat') {
    return { hasNextPage: true, cursor, issues: issues(pageNumber + 1, pageNumber + 2) };
  }

  if (mode === 'many' && pageNumber < 105) {
    return { hasNextPage: true, cursor: `issue-${pageNumber + 1}`, issues: issues(pageNumber + 1, pageNumber + 2) };
  }

  return { hasNextPage: false, cursor: null, issues: issues(pageNumber + 1, pageNumber + 2) };
}

function getToolName(params: unknown): string | undefined {
  return params && typeof params === 'object' && 'name' in params && typeof params.name === 'string'
    ? params.name
    : undefined;
}

function getToolArgumentCursor(params: unknown): string | undefined {
  if (!params || typeof params !== 'object' || !('arguments' in params)) {
    return undefined;
  }

  const args = params.arguments;
  return args && typeof args === 'object' && 'cursor' in args && typeof args.cursor === 'string'
    ? args.cursor
    : undefined;
}

function getCursor(params: unknown): string | undefined {
  if (params && typeof params === 'object' && 'cursor' in params && typeof params.cursor === 'string') {
    return params.cursor;
  }

  return undefined;
}

function getTools(): unknown[] {
  const tools = [
    {
      name: 'echo',
      description: 'Echo a message.',
      inputSchema: {
        type: 'object',
        properties: { message: { type: 'string' } },
        required: ['message']
      }
    },
    {
      name: 'add',
      description: 'Add two numbers.',
      inputSchema: {
        type: 'object',
        properties: { a: { type: 'number' }, b: { type: 'number' } },
        required: ['a', 'b'],
        additionalProperties: false
      }
    },
    {
      name: 'fail_tool',
      description: 'Return a tool-level error.',
      inputSchema: { type: 'object' }
    },
    {
      name: 'delete_issue',
      description: 'Write-like tool for safety tests.',
      inputSchema: { type: 'object' }
    }
  ];

  if (process.env.MMC_FAKE_SERVER_LINEAR_REPORT === '1') {
    tools.push({
      name: 'list_issues',
      description: 'Return fake Linear issues for report tests.',
      inputSchema: { type: 'object' }
    });
  }

  return tools;
}

function getRequestedProtocolVersion(params: unknown): string {
  if (params && typeof params === 'object' && 'protocolVersion' in params && typeof params.protocolVersion === 'string') {
    return params.protocolVersion;
  }

  return '2025-06-18';
}

function sendResult(id: string | number, result: unknown): void {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id: string | number, code: number, message: string): void {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function send(message: JsonRpcResponse): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function writeWorkingDirectory(): void {
  const logPath = process.env.MMC_FAKE_SERVER_CWD_LOG;

  if (logPath) {
    appendFileSync(logPath, `${process.cwd()}\n`, 'utf8');
  }
}

function writeLifecycleEvent(event: string): void {
  const logPath = process.env.MMC_FAKE_SERVER_LOG;

  if (!logPath) {
    return;
  }

  appendFileSync(logPath, `${event}\n`, 'utf8');
}
