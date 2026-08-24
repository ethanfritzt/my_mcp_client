import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { runCli } from '../src/cli.js';

type CliResult = {
  stdout: string;
  stderr: string;
  exitCode: string | number | undefined;
};

test('CLI servers prints configured MCP servers', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['servers', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout), [
    { name: 'fake', transport: 'stdio' },
    { name: 'remote', transport: 'http' }
  ]);
  assert.equal(result.stderr, '');
});

test('CLI ping succeeds against a stdio MCP server', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['ping', 'fake', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, server: 'fake' });
});

test('CLI tools lists tools from a stdio MCP server', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['tools', 'fake', '--config', configPath]);
  const tools = JSON.parse(result.stdout) as Array<{ name: string }>;

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['echo', 'add', 'fail_tool', 'delete_issue']
  );
});

test('CLI tools can print names only', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['tools', 'fake', '--names-only', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout), ['echo', 'add', 'fail_tool', 'delete_issue']);
});

test('CLI tools summary omits input schemas', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['tools', 'fake', '--summary', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout), [
    { name: 'echo', description: 'Echo a message.' },
    { name: 'add', description: 'Add two numbers.' },
    { name: 'fail_tool', description: 'Return a tool-level error.' },
    { name: 'delete_issue', description: 'Write-like tool for safety tests.' }
  ]);
  assert.doesNotMatch(result.stdout, /inputSchema/);
});

test('CLI compact output remains valid JSON without pretty-print whitespace', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['--compact', 'servers', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout), [
    { name: 'fake', transport: 'stdio' },
    { name: 'remote', transport: 'http' }
  ]);
  assert.equal(result.stdout.includes('\n'), false);
});

test('CLI tool prints one matching tool', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['tool', 'fake', 'echo', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.equal(JSON.parse(result.stdout).name, 'echo');
});

test('CLI tool fails clearly when a tool is missing', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['tool', 'fake', 'missing_tool', '--config', configPath]);

  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Tool not found: missing_tool/);
  assert.equal(result.stdout, '');
});

test('CLI report keeps UAT actionable and groups statuses', async () => {
  const configPath = await writeFakeConfig({ MMC_FAKE_SERVER_LINEAR_REPORT: '1' });
  const result = await runCliCaptured(['report', 'fake', '--config', configPath]);
  const report = JSON.parse(result.stdout);

  assert.equal(result.exitCode, undefined);
  assert.equal(report.view, 'active');
  assert.deepEqual(report.counts, {
    total: 4,
    actionable: 2,
    nonActionable: 2,
    byStatus: {
      UAT: { total: 1, actionable: 1, nonActionable: 0 },
      Done: { total: 1, actionable: 0, nonActionable: 1 },
      Canceled: { total: 1, actionable: 0, nonActionable: 1 },
      'In Progress': { total: 1, actionable: 1, nonActionable: 0 }
    }
  });
  assert.deepEqual(report.archived, { known: true, count: 1, unknown: 0 });
  assert.equal(report.tasks.find((task: { identifier: string }) => task.identifier === 'LIN-1').actionable, true);
});

test('CLI report all view includes archived tasks', async () => {
  const configPath = await writeFakeConfig({ MMC_FAKE_SERVER_LINEAR_REPORT: '1' });
  const result = await runCliCaptured(['report', 'fake', '--view', 'all', '--config', configPath]);
  const report = JSON.parse(result.stdout);

  assert.equal(result.exitCode, undefined);
  assert.equal(report.view, 'all');
  assert.equal(report.counts.total, 5);
  assert.equal(report.counts.actionable, 2);
  assert.equal(report.tasks.find((task: { identifier: string }) => task.identifier === 'LIN-4').archived, true);
});

test('CLI report can follow all Linear issue pages', async () => {
  const configPath = await writeFakeConfig({ MMC_FAKE_SERVER_ISSUES_PAGINATION: 'pages' });
  const result = await runCliCaptured([
    'report',
    'fake',
    '{}',
    '--all-pages',
    '--config',
    configPath
  ]);
  const report = JSON.parse(result.stdout);

  assert.equal(result.exitCode, undefined);
  assert.equal(report.counts.total, 4);
});

test('CLI call invokes a stdio MCP tool', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['call', 'fake', 'echo', '{"message":"hello"}', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout), {
    content: [{ type: 'text', text: 'hello' }],
    structuredContent: { echoed: 'hello' }
  });
});

test('CLI call writes the complete result to an explicit output file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mmc-output-test-'));
  const outputPath = join(directory, 'result.json');
  after(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  const configPath = await writeFakeConfig();
  const result = await runCliCaptured([
    '--compact',
    'call',
    'fake',
    'echo',
    '{"message":"hello"}',
    '--output-file',
    outputPath,
    '--config',
    configPath
  ]);

  assert.equal(result.exitCode, undefined);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(await readFile(outputPath, 'utf8')), {
    content: [{ type: 'text', text: 'hello' }],
    structuredContent: { echoed: 'hello' }
  });
});

test('CLI reports a stable error when output file aliases conflict', async () => {
  const result = await runCliCaptured([
    '--json-errors',
    'call',
    'fake',
    'echo',
    '{}',
    '--output-file',
    '/tmp/result-a.json',
    '--output',
    '/tmp/result-b.json'
  ]);

  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stderr).error, {
    code: 'INVALID_OUTPUT_OPTIONS',
    message: 'Specify only one of --output-file or --output.'
  });
  assert.equal(result.stdout, '');
});

test('CLI reports a stable error when an output file cannot be written', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mmc-output-error-test-'));
  after(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  const configPath = await writeFakeConfig();
  const result = await runCliCaptured([
    '--json-errors',
    'call',
    'fake',
    'echo',
    '{}',
    '--output-file',
    join(directory, 'missing', 'result.json'),
    '--config',
    configPath
  ]);

  assert.equal(result.exitCode, 1);
  assert.equal(JSON.parse(result.stderr).error.code, 'OUTPUT_WRITE_FAILED');
  assert.equal(result.stdout, '');
});

test('CLI call --all-pages merges Linear list_issues pages', async () => {
  const configPath = await writeFakeConfig({ MMC_FAKE_SERVER_ISSUES_PAGINATION: 'pages' });
  const result = await runCliCaptured([
    'call',
    'fake',
    'list_issues',
    '{"assignee":"me"}',
    '--all-pages',
    '--config',
    configPath
  ]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout).structuredContent, {
    hasNextPage: false,
    cursor: null,
    issues: [
      { identifier: 'ISSUE-1' },
      { identifier: 'ISSUE-2' },
      { identifier: 'ISSUE-3' },
      { identifier: 'ISSUE-4' }
    ]
  });
});

test('CLI call remains single-page by default', async () => {
  const configPath = await writeFakeConfig({ MMC_FAKE_SERVER_ISSUES_PAGINATION: 'pages' });
  const result = await runCliCaptured([
    'call',
    'fake',
    'list_issues',
    '{}',
    '--config',
    configPath
  ]);

  assert.equal(result.exitCode, undefined);
  assert.equal(JSON.parse(result.stdout).structuredContent.issues.length, 2);
  assert.equal(JSON.parse(result.stdout).structuredContent.hasNextPage, true);
});

test('CLI validates arguments when explicitly enabled', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured([
    '--validate-args',
    'call',
    'fake',
    'echo',
    '{"message":"hello"}',
    '--config',
    configPath
  ]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout), {
    content: [{ type: 'text', text: 'hello' }],
    structuredContent: { echoed: 'hello' }
  });
});

test('CLI rejects invalid tool arguments before tools/call when validation is enabled', async () => {
  const logDirectory = await mkdtemp(join(tmpdir(), 'mmc-validation-test-'));
  const logPath = join(logDirectory, 'lifecycle.log');
  after(async () => {
    await rm(logDirectory, { force: true, recursive: true });
  });

  const configPath = await writeFakeConfig({ MMC_FAKE_SERVER_LOG: logPath });
  const result = await runCliCaptured([
    '--validate-args',
    'call',
    'fake',
    'echo',
    '{"message":42}',
    '--config',
    configPath
  ]);

  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Tool arguments failed validation for "echo": \/message must be string/);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(await readFile(logPath, 'utf8'), /call:echo/);
});

test('CLI preserves unvalidated tool arguments by default', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['call', 'fake', 'echo', '{"message":42}', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.equal(JSON.parse(result.stdout).structuredContent.echoed, 42);
});

test('CLI invalid config path exits with failure', async () => {
  const result = await runCliCaptured(['servers', '--config', '/tmp/mmc-missing-config.json']);

  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOENT/);
  assert.equal(result.stdout, '');
});

test('CLI invalid JSON arguments fail before calling MCP', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['call', 'fake', 'echo', '{', '--config', configPath]);

  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Tool arguments must be valid JSON/);
  assert.equal(result.stdout, '');
});

test('CLI call blocks write-like tool names without allow-write', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['call', 'fake', 'delete_issue', '{}', '--config', configPath]);

  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Refusing likely destructive tool "delete_issue"/);
  assert.equal(result.stdout, '');
});

test('CLI call allows write-like tool names with allow-write', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['--allow-write', 'call', 'fake', 'delete_issue', '{}', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout), {
    content: [{ type: 'text', text: 'deleted' }],
    structuredContent: { deleted: true }
  });
});

test('CLI call honors a server-scoped safety allowlist exception', async () => {
  const configPath = await writeFakeConfig(undefined, { allow: ['fake:delete_issue'] });
  const result = await runCliCaptured(['call', 'fake', 'delete_issue', '{}', '--config', configPath]);

  assert.equal(result.exitCode, undefined);
  assert.deepEqual(JSON.parse(result.stdout), {
    content: [{ type: 'text', text: 'deleted' }],
    structuredContent: { deleted: true }
  });
});

test('CLI call enforces strict server-scoped safety allowlists', async () => {
  const configPath = await writeFakeConfig(undefined, {
    mode: 'allowlist',
    allow: ['fake:echo']
  });
  const allowed = await runCliCaptured(['call', 'fake', 'echo', '{}', '--config', configPath]);
  const denied = await runCliCaptured(['call', 'fake', 'add', '{}', '--config', configPath]);

  assert.equal(allowed.exitCode, undefined);
  assert.equal(denied.exitCode, 1);
  assert.match(denied.stderr, /not in the configured safety allowlist/);
});

test('CLI exits clearly when an MCP operation times out', async () => {
  const configPath = await writeFakeConfig({ MMC_FAKE_SERVER_HANG_METHOD: 'tools/list' });
  const result = await runCliCaptured(['--timeout-ms', '50', 'tools', 'fake', '--config', configPath]);

  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /MCP operation timed out after 50ms for server "fake"\./);
  assert.equal(result.stdout, '');
});

test('CLI invalid timeout value fails before connecting to MCP', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['--timeout-ms', '0', 'tools', 'fake', '--config', configPath]);

  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /--timeout-ms must be a positive integer/);
  assert.equal(result.stdout, '');
});

test('CLI emits stable JSON errors when requested', async () => {
  const configPath = await writeFakeConfig();
  const result = await runCliCaptured(['--json-errors', '--timeout-ms', '0', 'tools', 'fake', '--config', configPath]);

  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stderr), {
    error: {
      code: 'INVALID_TIMEOUT',
      message: '--timeout-ms must be a positive integer.'
    }
  });
  assert.equal(result.stdout, '');
});

test('CLI formats parser failures as JSON when requested', async () => {
  const result = await runCliCaptured(['--json-errors', 'not-a-command']);

  assert.equal(result.exitCode, 1);
  assert.deepEqual(JSON.parse(result.stderr).error.code, 'CLI_USAGE');
  assert.equal(result.stdout, '');
});

test('CLI handles SIGINT by cancelling MCP work and cleaning up', async () => {
  const configPath = await writeFakeConfig({ MMC_FAKE_SERVER_HANG_METHOD: 'tools/list' });
  const result = await runCliCaptured(
    ['--json-errors', '--timeout-ms', '5000', 'tools', 'fake', '--config', configPath],
    { signal: 'SIGINT', delayMs: 50 }
  );

  assert.equal(result.exitCode, 130);
  assert.deepEqual(JSON.parse(result.stderr).error.code, 'MCP_CANCELLED');
  assert.equal(result.stdout, '');
});

async function runCliCaptured(
  args: string[],
  signalOptions?: { signal: NodeJS.Signals; delayMs: number }
): Promise<CliResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  const originalExitCode = process.exitCode;

  process.exitCode = undefined;
  console.log = (value?: unknown) => {
    stdout.push(String(value));
  };
  console.error = (value?: unknown) => {
    stderr.push(String(value));
  };

  const signalTimer = signalOptions
    ? setTimeout(() => process.emit(signalOptions.signal), signalOptions.delayMs)
    : undefined;

  try {
    await runCli(['node', 'mmc', ...args]);

    return {
      stdout: stdout.join('\n'),
      stderr: stderr.join('\n'),
      exitCode: process.exitCode
    };
  } finally {
    if (signalTimer) {
      clearTimeout(signalTimer);
    }
    console.log = originalLog;
    console.error = originalError;
    process.exitCode = originalExitCode;
  }
}

async function writeFakeConfig(
  env?: Record<string, string>,
  safety?: { mode?: 'heuristic' | 'allowlist'; allow?: string[] }
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'mmc-cli-test-'));
  const path = join(directory, 'server_config.json');

  await writeFile(
    path,
    JSON.stringify({
      mcpServers: {
        fake: {
          command: process.execPath,
          args: [fakeServerPath()],
          env
        },
        remote: {
          transport: 'http',
          url: 'https://example.com/mcp'
        }
      },
      ...(safety ? { safety } : {})
    }),
    'utf8'
  );

  after(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  return path;
}

function fakeServerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-mcp-server.js');
}
