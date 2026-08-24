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

  assert.match(await readFile(logPath, 'utf8'), /closed/);
});

test('MCP client closes the stdio server after success', async () => {
  const logPath = await writeTempLogPath();

  await pingServer(createFakeConfig({ MMC_FAKE_SERVER_LOG: logPath }), 'fake');

  assert.match(await readFile(logPath, 'utf8'), /closed/);
});

test('MCP client closes the stdio server after failure', async () => {
  const logPath = await writeTempLogPath();

  await assert.rejects(
    callTool(createFakeConfig({ MMC_FAKE_SERVER_LOG: logPath }), 'fake', 'missing_tool', {}),
    /Unknown tool: missing_tool/
  );

  assert.match(await readFile(logPath, 'utf8'), /closed/);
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

async function writeTempLogPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'mmc-fake-server-'));
  after(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  return join(directory, 'lifecycle.log');
}
