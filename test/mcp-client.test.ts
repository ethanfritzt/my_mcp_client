import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import type { MmcConfig } from '../src/config.js';
import { callTool, listTools, pingServer } from '../src/mcp-client.js';

test('pingServer succeeds against a stdio MCP server', async () => {
  await assert.doesNotReject(pingServer(createFakeConfig(), 'fake'));
});

test('listTools returns tools from a stdio MCP server', async () => {
  const tools = await listTools(createFakeConfig(), 'fake');

  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['echo', 'add', 'fail_tool', 'delete_issue']
  );
});

test('listTools follows paginated tools/list responses in order', async () => {
  const tools = await listTools(createFakeConfig({ MMC_FAKE_SERVER_TOOLS_PAGINATION: 'pages' }), 'fake');

  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['echo', 'add', 'fail_tool', 'delete_issue']
  );
});

test('listTools rejects repeated pagination cursors', async () => {
  await assert.rejects(
    listTools(createFakeConfig({ MMC_FAKE_SERVER_TOOLS_PAGINATION: 'repeat' }), 'fake'),
    /repeated pagination cursor: page-2/
  );
});

test('listTools rejects invalid pagination cursors', async () => {
  await assert.rejects(
    listTools(createFakeConfig({ MMC_FAKE_SERVER_TOOLS_PAGINATION: 'invalid' }), 'fake'),
    /invalid pagination cursor/
  );
});

test('callTool follows and merges Linear list_issues pages on one MCP connection', async () => {
  const logPath = await writeTempLogPath();
  const result = await callTool(
    createFakeConfig({
      MMC_FAKE_SERVER_ISSUES_PAGINATION: 'pages',
      MMC_FAKE_SERVER_LOG: logPath
    }),
    'fake',
    'list_issues',
    { assignee: 'me' },
    { allPages: true }
  ) as { structuredContent: { hasNextPage: boolean; cursor: string | null; issues: Array<{ identifier: string }> } };

  assert.deepEqual(result.structuredContent, {
    hasNextPage: false,
    cursor: null,
    issues: [
      { identifier: 'ISSUE-1' },
      { identifier: 'ISSUE-2' },
      { identifier: 'ISSUE-3' },
      { identifier: 'ISSUE-4' }
    ]
  });

  const lifecycle = await readFile(logPath, 'utf8');
  assert.equal((lifecycle.match(/started/g) ?? []).length, 1);
  assert.equal((lifecycle.match(/call:list_issues/g) ?? []).length, 2);
});

test('callTool rejects repeated Linear list_issues cursors', async () => {
  await assert.rejects(
    callTool(
      createFakeConfig({ MMC_FAKE_SERVER_ISSUES_PAGINATION: 'repeat' }),
      'fake',
      'list_issues',
      {},
      { allPages: true }
    ),
    /repeated pagination cursor: issue-2/
  );
});

test('callTool rejects invalid Linear list_issues cursors', async () => {
  await assert.rejects(
    callTool(
      createFakeConfig({ MMC_FAKE_SERVER_ISSUES_PAGINATION: 'invalid' }),
      'fake',
      'list_issues',
      {},
      { allPages: true }
    ),
    /invalid pagination cursor/
  );
});

test('callTool enforces the Linear list_issues max-page guard', async () => {
  await assert.rejects(
    callTool(
      createFakeConfig({ MMC_FAKE_SERVER_ISSUES_PAGINATION: 'many' }),
      'fake',
      'list_issues',
      {},
      { allPages: true, maxPages: 2 }
    ),
    /exceeded the maximum page limit of 2/
  );
});

test('callTool applies timeout across all Linear list_issues pages', async () => {
  await assert.rejects(
    callTool(
      createFakeConfig({
        MMC_FAKE_SERVER_ISSUES_PAGINATION: 'pages',
        MMC_FAKE_SERVER_ISSUES_HANG_CURSOR: 'issue-2'
      }),
      'fake',
      'list_issues',
      {},
      { allPages: true, timeoutMs: 50 }
    ),
    /MCP operation timed out after 50ms for server "fake"\./
  );
});

test('callTool propagates Linear list_issues page errors', async () => {
  await assert.rejects(
    callTool(
      createFakeConfig({
        MMC_FAKE_SERVER_ISSUES_PAGINATION: 'pages',
        MMC_FAKE_SERVER_ISSUES_ERROR_CURSOR: 'issue-2'
      }),
      'fake',
      'list_issues',
      {},
      { allPages: true }
    ),
    /Intentional issue page failure for cursor: issue-2/
  );
});

test('listTools applies the timeout across all paginated requests', async () => {
  await assert.rejects(
    listTools(
      createFakeConfig({
        MMC_FAKE_SERVER_TOOLS_PAGINATION: 'pages',
        MMC_FAKE_SERVER_HANG_CURSOR: 'page-2'
      }),
      'fake',
      { timeoutMs: 50 }
    ),
    /MCP operation timed out after 50ms for server "fake"\./
  );
});

test('callTool returns a tool result from a stdio MCP server', async () => {
  const result = await callTool(createFakeConfig(), 'fake', 'echo', { message: 'hello' });

  assert.deepEqual(result, {
    content: [{ type: 'text', text: 'hello' }],
    structuredContent: { echoed: 'hello' }
  });
});

test('callTool surfaces tool-level errors returned by the server', async () => {
  const result = await callTool(createFakeConfig(), 'fake', 'fail_tool', {});

  assert.deepEqual(result, {
    isError: true,
    content: [{ type: 'text', text: 'Intentional fake tool failure' }]
  });
});

test('callTool rejects protocol errors from a stdio MCP server', async () => {
  await assert.rejects(callTool(createFakeConfig(), 'fake', 'missing_tool', {}), /Unknown tool: missing_tool/);
});

test('MCP client rejects missing server names before spawning', async () => {
  await assert.rejects(pingServer(createFakeConfig(), 'missing'), /Server not found in config: missing/);
});

test('pingServer times out when a stdio MCP server does not respond to ping', async () => {
  await assert.rejects(
    pingServer(createFakeConfig({ MMC_FAKE_SERVER_HANG_METHOD: 'ping' }), 'fake', { timeoutMs: 50 }),
    /MCP operation timed out after 50ms for server "fake"\./
  );
});

test('listTools times out when a stdio MCP server does not respond to tools\/list', async () => {
  await assert.rejects(
    listTools(createFakeConfig({ MMC_FAKE_SERVER_HANG_METHOD: 'tools/list' }), 'fake', { timeoutMs: 50 }),
    /MCP operation timed out after 50ms for server "fake"\./
  );
});

test('callTool times out when a stdio MCP server does not respond to tools\/call', async () => {
  await assert.rejects(
    callTool(createFakeConfig({ MMC_FAKE_SERVER_HANG_METHOD: 'tools/call' }), 'fake', 'echo', {}, { timeoutMs: 50 }),
    /MCP operation timed out after 50ms for server "fake"\./
  );
});

test('MCP client cancels and closes the stdio server after timeout', async () => {
  const logPath = await writeTempLogPath();

  await assert.rejects(
    pingServer(createFakeConfig({ MMC_FAKE_SERVER_HANG_METHOD: 'ping', MMC_FAKE_SERVER_LOG: logPath }), 'fake', {
      timeoutMs: 50
    }),
    /MCP operation timed out after 50ms for server "fake"\./
  );

  await waitForLifecycleEvent(logPath, 'closed');
});

test('MCP client aborts active work and closes the stdio server', async () => {
  const logPath = await writeTempLogPath();
  const controller = new AbortController();
  const operation = pingServer(
    createFakeConfig({ MMC_FAKE_SERVER_HANG_METHOD: 'ping', MMC_FAKE_SERVER_LOG: logPath }),
    'fake',
    { timeoutMs: 5_000, signal: controller.signal }
  );

  setTimeout(() => controller.abort(), 50);

  await assert.rejects(operation, /MCP operation cancelled/);
  await waitForLifecycleEvent(logPath, 'closed');
});

test('MCP client closes the stdio server after success', async () => {
  const logPath = await writeTempLogPath();

  await pingServer(createFakeConfig({ MMC_FAKE_SERVER_LOG: logPath }), 'fake');

  await waitForLifecycleEvent(logPath, 'closed');
});

test('MCP client terminates a stdio server when graceful close stalls', async () => {
  const logPath = await writeTempLogPath();

  await assert.rejects(
    pingServer(
      createFakeConfig({
        MMC_FAKE_SERVER_HANG_METHOD: 'ping',
        MMC_FAKE_SERVER_IGNORE_STDIN_END: '1',
        MMC_FAKE_SERVER_LOG: logPath
      }),
      'fake',
      { timeoutMs: 50 }
    ),
    /MCP operation timed out after 50ms for server "fake"\./
  );

  await waitForLifecycleEvent(logPath, 'closed');
});

test('MCP client passes stdio cwd to the transport', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mmc-cwd-test-'));
  const logPath = join(directory, 'cwd.log');
  after(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  await pingServer({
    mcpServers: {
      fake: {
        command: process.execPath,
        args: [fakeServerPath()],
        cwd: directory,
        env: { MMC_FAKE_SERVER_CWD_LOG: logPath }
      }
    }
  }, 'fake');

  assert.equal((await readFile(logPath, 'utf8')).trim(), directory);
});

test('MCP client resolves remote header environment references without exposing them', async () => {
  const variableName = 'MMC_TEST_REMOTE_TOKEN';
  const secret = 'remote-secret-value-that-must-not-appear-in-errors';
  const previous = process.env[variableName];
  process.env[variableName] = secret;
  const remote = await startHttpMcpServer();

  try {
    await pingServer({
      mcpServers: {
        remote: {
          transport: 'http',
          url: remote.url,
          headers: { Authorization: `Bearer \${${variableName}}` }
        }
      }
    }, 'remote');

    assert.equal(remote.authorization, `Bearer ${secret}`);
  } finally {
    await remote.close();
    restoreEnvironmentVariable(variableName, previous);
  }
});

test('MCP client reports missing remote header variables without exposing values', async () => {
  const variableName = 'MMC_TEST_MISSING_REMOTE_TOKEN';
  const secret = 'value-that-must-not-be-echoed';
  const previous = process.env[variableName];
  delete process.env[variableName];

  try {
    await assert.rejects(
      pingServer({
        mcpServers: {
          remote: {
            transport: 'http',
            url: 'https://example.com/mcp',
            headers: { Authorization: `Bearer \${${variableName}}` }
          }
        }
      }, 'remote'),
      (error: unknown) => {
        assert(error instanceof Error);
        assert.match(error.message, new RegExp(`Missing environment variable "${variableName}"`));
        assert.match(error.message, /remote header "Authorization" on server "remote"/);
        assert.doesNotMatch(error.message, new RegExp(secret));
        return true;
      }
    );
  } finally {
    restoreEnvironmentVariable(variableName, previous);
  }
});

test('MCP client closes the stdio server after failure', async () => {
  const logPath = await writeTempLogPath();

  await assert.rejects(
    callTool(createFakeConfig({ MMC_FAKE_SERVER_LOG: logPath }), 'fake', 'missing_tool', {}),
    /Unknown tool: missing_tool/
  );

  await waitForLifecycleEvent(logPath, 'closed');
});

function createFakeConfig(env?: Record<string, string>): MmcConfig {
  return {
    mcpServers: {
      fake: {
        command: process.execPath,
        args: [fakeServerPath()],
        env
      }
    }
  };
}

function fakeServerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-mcp-server.js');
}

type HttpMcpServer = {
  url: string;
  authorization: string | undefined;
  close: () => Promise<void>;
};

async function startHttpMcpServer(): Promise<HttpMcpServer> {
  let authorization: string | undefined;
  const server = createServer(async (request, response) => {
    if (request.method === 'DELETE') {
      response.statusCode = 200;
      response.end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    const body = Buffer.concat(chunks).toString('utf8');
    if (body.length === 0) {
      response.statusCode = 202;
      response.end();
      return;
    }

    const message = JSON.parse(body) as { id?: string | number; method?: string };
    authorization = request.headers.authorization;

    if (message.method === 'initialize' || message.method === 'ping') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        result: message.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'http-test', version: '1.0.0' } }
          : {}
      }));
      return;
    }

    response.statusCode = 202;
    response.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  assert(address && typeof address !== 'string');

  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    get authorization() {
      return authorization;
    },
    close: () => closeHttpServer(server)
  };
}

async function closeHttpServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

function restoreEnvironmentVariable(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

async function waitForLifecycleEvent(logPath: string, event: string): Promise<void> {
  const deadline = Date.now() + 2_000;

  while (Date.now() < deadline) {
    try {
      const events = (await readFile(logPath, 'utf8')).split(/\r?\n/);
      if (events.includes(event)) {
        return;
      }
    } catch {
      // The server may not have created the log before the first read.
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.fail(`Timed out waiting for fake MCP server lifecycle event: ${event}`);
}

async function writeTempLogPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'mmc-fake-server-'));
  after(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  return join(directory, 'lifecycle.log');
}
