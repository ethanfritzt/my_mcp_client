import { readFile } from 'node:fs/promises';
import { Command } from 'commander';
import { getServerTransport, loadConfig } from './config.js';
import { callTool, DEFAULT_TIMEOUT_MS, listTools, pingServer } from './mcp-client.js';
import { assertSafeToolCall } from './safety.js';

type GlobalOptions = {
  config?: string;
  allowWrite?: boolean;
  timeoutMs?: string;
};

type ToolArgsOptions = {
  argsFile?: string;
  argsStdin?: boolean;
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
    .description('Call an MCP tool with JSON arguments')
    .argument('<server>', 'Configured server name')
    .argument('<tool>', 'Tool name')
    .argument('[json]', 'Tool arguments as a JSON object')
    .option('--args-file <path>', 'Read tool arguments from a JSON file')
    .option('--args-stdin', 'Read tool arguments as JSON from stdin')
    .action(async (
      server: string,
      tool: string,
      json: string | undefined,
      argsOptions: ToolArgsOptions,
      _command: Command
    ) => {
      const options = program.opts<GlobalOptions>();
      assertSafeToolCall(tool, Boolean(options.allowWrite));

      const args = await readToolArgs(json, argsOptions);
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

export async function readToolArgs(
  json: string | undefined,
  options: ToolArgsOptions = {},
  input: AsyncIterable<Uint8Array | string> = process.stdin
): Promise<Record<string, unknown>> {
  const sources = Number(json !== undefined) + Number(options.argsFile !== undefined) + Number(Boolean(options.argsStdin));

  if (sources !== 1) {
    throw new Error('Provide exactly one tool argument source: inline JSON, --args-file, or --args-stdin.');
  }

  const value = options.argsFile !== undefined
    ? await readFile(options.argsFile, 'utf8')
    : options.argsStdin
      ? await readStdin(input)
      : json as string;

  return parseToolArgs(value);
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

async function readStdin(input: AsyncIterable<Uint8Array | string>): Promise<string> {
  const chunks: string[] = [];

  for await (const chunk of input) {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
  }

  return chunks.join('');
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}
