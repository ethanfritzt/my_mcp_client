import { Command } from 'commander';
import { getServerTransport, loadConfig } from './config.js';
import { callTool, DEFAULT_TIMEOUT_MS, listTools, pingServer } from './mcp-client.js';
import { assertSafeToolCall } from './safety.js';

type GlobalOptions = {
  config?: string;
  allowWrite?: boolean;
  timeoutMs?: string;
};

export async function runCli(argv: string[]): Promise<void> {
  const program = new Command();

  program
    .name('mmc')
    .description('A small shell-first MCP client for deterministic tool discovery and invocation.')
    .option('--config <path>', 'Path to an MCP server_config.json file')
    .option('--allow-write', 'Allow likely destructive tool calls')
    .option('--timeout-ms <ms>', 'MCP operation timeout in milliseconds', String(DEFAULT_TIMEOUT_MS));

  program
    .command('servers')
    .description('List configured MCP servers')
    .action(async () => {
      const options = program.opts<GlobalOptions>();
      const config = await loadConfig(options.config);
      const servers = Object.entries(config.mcpServers).map(([name, server]) => ({
        name,
        transport: getServerTransport(server)
      }));
      printJson(servers);
    });

  program
    .command('ping')
    .description('Connect to an MCP server and verify it initializes')
    .argument('<server>', 'Configured server name')
    .action(async (server: string) => {
      const options = program.opts<GlobalOptions>();
      const config = await loadConfig(options.config);
      await pingServer(config, server, { timeoutMs: parseTimeoutMs(options.timeoutMs) });
      printJson({ ok: true, server });
    });

  program
    .command('tools')
    .description('List tools exposed by an MCP server')
    .argument('<server>', 'Configured server name')
    .action(async (server: string) => {
      const options = program.opts<GlobalOptions>();
      const config = await loadConfig(options.config);
      const tools = await listTools(config, server, { timeoutMs: parseTimeoutMs(options.timeoutMs) });
      printJson(tools);
    });

  program
    .command('tool')
    .description('Show one MCP tool schema')
    .argument('<server>', 'Configured server name')
    .argument('<tool>', 'Tool name')
    .action(async (server: string, tool: string) => {
      const options = program.opts<GlobalOptions>();
      const config = await loadConfig(options.config);
      const tools = await listTools(config, server, { timeoutMs: parseTimeoutMs(options.timeoutMs) });
      const match = tools.find((candidate) => candidate.name === tool);

      if (!match) {
        throw new Error(`Tool not found: ${tool}`);
      }

      printJson(match);
    });

  program
    .command('call')
    .description('Call an MCP tool with explicit JSON arguments')
    .argument('<server>', 'Configured server name')
    .argument('<tool>', 'Tool name')
    .argument('<json>', 'Tool arguments as a JSON object')
    .action(async (server: string, tool: string, json: string) => {
      const options = program.opts<GlobalOptions>();
      const args = parseToolArgs(json);
      const config = await loadConfig(options.config);
      assertSafeToolCall(tool, Boolean(options.allowWrite), server, config.safety);
      const result = await callTool(config, server, tool, args, { timeoutMs: parseTimeoutMs(options.timeoutMs) });
      printJson(result);
    });

  try {
    await program.parseAsync(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}

export function parseToolArgs(value: string): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(value) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Tool arguments must be valid JSON: ${message}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Tool arguments must be a JSON object.');
  }

  return parsed as Record<string, unknown>;
}

export function parseTimeoutMs(value = String(DEFAULT_TIMEOUT_MS)): number {
  if (!/^\d+$/.test(value)) {
    throw new Error('--timeout-ms must be a positive integer.');
  }

  const timeoutMs = Number(value);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error('--timeout-ms must be a positive integer.');
  }

  return timeoutMs;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}
