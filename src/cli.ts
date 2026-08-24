import { readFile, writeFile } from 'node:fs/promises';
import { Command } from 'commander';
import { getServerTransport, loadConfig } from './config.js';
import { asMmcError, errorMessage, MmcError } from './errors.js';
import { callTool, DEFAULT_TIMEOUT_MS, listTools, pingServer } from './mcp-client.js';
import type { MmcTool } from './mcp-client.js';
import { assertSafeToolCall } from './safety.js';
import { buildLinearTaskReport, parseLinearReportView } from './linear-report.js';
import { validateToolArgs } from './validation.js';

type GlobalOptions = {
  config?: string;
  allowWrite?: boolean;
  validateArgs?: boolean;
  timeoutMs?: string;
  jsonErrors?: boolean;
  compact?: boolean;
  compactJson?: boolean;
};

type ToolArgsOptions = {
  argsFile?: string;
  argsStdin?: boolean;
  outputFile?: string;
  output?: string;
  allPages?: boolean;
};

type ToolListOptions = {
  namesOnly?: boolean;
  nameOnly?: boolean;
  summary?: boolean;
};

type ReportOptions = {
  view?: string;
  allPages?: boolean;
  outputFile?: string;
  output?: string;
};

type Shutdown = {
  signal: AbortSignal;
  received?: NodeJS.Signals;
  dispose: () => void;
};

export async function runCli(argv: string[]): Promise<void> {
  const program = new Command();
  const shutdown = installSignalHandlers();

  program
    .name('mmc')
    .description('A small shell-first MCP client for deterministic tool discovery and invocation.')
    .option('--config <path>', 'Path to an MCP server_config.json file')
    .option('--allow-write', 'Allow likely destructive tool calls')
    .option('--validate-args', 'Validate tool arguments against the server-provided JSON Schema before calling')
    .option('--timeout-ms <ms>', 'MCP operation timeout in milliseconds', String(DEFAULT_TIMEOUT_MS))
    .option('--json-errors', 'Print failures as machine-readable JSON on stderr')
    .option('--compact', 'Print JSON without indentation')
    .option('--compact-json', 'Alias for --compact');
  program.exitOverride();
  // Commander otherwise writes parser failures before the catch block, which would
  // make --json-errors produce a mixed human/JSON stderr stream.
  program.configureOutput({ writeErr: () => {} });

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
      printJson(servers, isCompactJson(options));
    });

  program
    .command('ping')
    .description('Connect to an MCP server and verify it initializes')
    .argument('<server>', 'Configured server name')
    .action(async (server: string) => {
      const options = program.opts<GlobalOptions>();
      const config = await loadConfig(options.config);
      await pingServer(config, server, { timeoutMs: parseTimeoutMs(options.timeoutMs), signal: shutdown.signal });
      printJson({ ok: true, server }, isCompactJson(options));
    });

  program
    .command('tools')
    .description('List tools exposed by an MCP server')
    .argument('<server>', 'Configured server name')
    .option('--names-only', 'Print only tool names')
    .option('--name-only', 'Alias for --names-only')
    .option('--summary', 'Print tool names and descriptions without input schemas')
    .action(async (server: string, toolOptions: ToolListOptions) => {
      validateToolOutputOptions(toolOptions);
      const options = program.opts<GlobalOptions>();
      const config = await loadConfig(options.config);
      const tools = await listTools(config, server, { timeoutMs: parseTimeoutMs(options.timeoutMs), signal: shutdown.signal });
      printJson(formatTools(tools, toolOptions), isCompactJson(options));
    });

  program
    .command('tool')
    .description('Show one MCP tool schema')
    .argument('<server>', 'Configured server name')
    .argument('<tool>', 'Tool name')
    .action(async (server: string, tool: string) => {
      const options = program.opts<GlobalOptions>();
      const config = await loadConfig(options.config);
      const tools = await listTools(config, server, { timeoutMs: parseTimeoutMs(options.timeoutMs), signal: shutdown.signal });
      const match = tools.find((candidate) => candidate.name === tool);

      if (!match) {
        throw new MmcError('TOOL_NOT_FOUND', `Tool not found: ${tool}`);
      }

      printJson(match, isCompactJson(options));
    });

  program
    .command('report')
    .description('Report actionable tasks from Linear list_issues output')
    .argument('<server>', 'Configured Linear MCP server name')
    .argument('[json]', 'Optional JSON arguments for list_issues', '{}')
    .option('--view <view>', 'Report active tasks or all returned tasks (active|all)', 'active')
    .option('--all-pages', 'Follow and merge all pages for Linear list_issues')
    .option('--output-file <path>', 'Write the report as JSON to a file instead of stdout')
    .option('--output <path>', 'Alias for --output-file')
    .action(async (server: string, json: string, reportOptions: ReportOptions) => {
      const options = program.opts<GlobalOptions>();
      const view = parseLinearReportView(reportOptions.view);
      const config = await loadConfig(options.config);
      assertSafeToolCall('list_issues', Boolean(options.allowWrite), server, config.safety);
      const result = await callTool(config, server, 'list_issues', parseToolArgs(json), {
        timeoutMs: parseTimeoutMs(options.timeoutMs),
        signal: shutdown.signal,
        allPages: Boolean(reportOptions.allPages)
      });
      const report = buildLinearTaskReport(result, view);
      const outputFile = getOutputFile(reportOptions);
      if (outputFile !== undefined) {
        await writeJsonFile(outputFile, report, isCompactJson(options));
      } else {
        printJson(report, isCompactJson(options));
      }
    });

  program
    .command('call')
    .description('Call an MCP tool with JSON arguments')
    .argument('<server>', 'Configured server name')
    .argument('<tool>', 'Tool name')
    .argument('[json]', 'Tool arguments as a JSON object')
    .option('--args-file <path>', 'Read tool arguments from a JSON file')
    .option('--args-stdin', 'Read tool arguments as JSON from stdin')
    .option('--output-file <path>', 'Write the call result as JSON to a file instead of stdout')
    .option('--output <path>', 'Alias for --output-file')
    .option('--all-pages', 'Follow and merge all pages for Linear list_issues')
    .action(async (
      server: string,
      tool: string,
      json: string | undefined,
      argsOptions: ToolArgsOptions
    ) => {
      const options = program.opts<GlobalOptions>();
      const outputFile = getOutputFile(argsOptions);
      const config = await loadConfig(options.config);
      assertSafeToolCall(tool, Boolean(options.allowWrite), server, config.safety);

      const args = await readToolArgs(json, argsOptions);
      if (options.validateArgs) {
        const tools = await listTools(config, server, {
          timeoutMs: parseTimeoutMs(options.timeoutMs),
          signal: shutdown.signal
        });
        const selectedTool = tools.find((candidate) => candidate.name === tool);

        if (!selectedTool) {
          throw new MmcError('TOOL_NOT_FOUND', `Tool not found: ${tool}`);
        }

        validateToolArgs(tool, args, selectedTool.inputSchema);
      }

      const result = await callTool(config, server, tool, args, {
        timeoutMs: parseTimeoutMs(options.timeoutMs),
        signal: shutdown.signal,
        allPages: Boolean(argsOptions.allPages)
      });
      if (outputFile !== undefined) {
        await writeJsonFile(outputFile, result, isCompactJson(options));
      } else {
        printJson(result, isCompactJson(options));
      }
    });

  try {
    await program.parseAsync(argv);
  } catch (error) {
    if (isSuccessfulCommanderExit(error)) {
      return;
    }

    const normalized = asMmcError(error);
    const options = program.opts<GlobalOptions>();
    const message = errorMessage(normalized);

    if (options.jsonErrors) {
      console.error(JSON.stringify({ error: { code: normalized.code, message } }));
    } else {
      console.error(message);
    }

    process.exitCode = normalized.code === 'MCP_CANCELLED' && shutdown.received
      ? signalExitCode(shutdown.received)
      : 1;
  } finally {
    shutdown.dispose();
  }
}

export async function readToolArgs(
  json: string | undefined,
  options: ToolArgsOptions = {},
  input: AsyncIterable<Uint8Array | string> = process.stdin
): Promise<Record<string, unknown>> {
  const sources = Number(json !== undefined) + Number(options.argsFile !== undefined) + Number(Boolean(options.argsStdin));

  if (sources !== 1) {
    throw new MmcError('INVALID_ARGUMENTS', 'Provide exactly one tool argument source: inline JSON, --args-file, or --args-stdin.');
  }

  let value: string;
  if (options.argsFile !== undefined) {
    try {
      value = await readFile(options.argsFile, 'utf8');
    } catch (error) {
      throw new MmcError('ARGUMENTS_READ_FAILED', errorMessage(error), { cause: error });
    }
  } else if (options.argsStdin) {
    value = await readStdin(input);
  } else {
    value = json as string;
  }

  return parseToolArgs(value);
}

export function parseToolArgs(value: string): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(value) as unknown;
  } catch (error) {
    throw new MmcError('INVALID_ARGUMENTS', `Tool arguments must be valid JSON: ${errorMessage(error)}`, { cause: error });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new MmcError('INVALID_ARGUMENTS', 'Tool arguments must be a JSON object.');
  }

  return parsed as Record<string, unknown>;
}

export function parseTimeoutMs(value = String(DEFAULT_TIMEOUT_MS)): number {
  if (!/^\d+$/.test(value)) {
    throw new MmcError('INVALID_TIMEOUT', '--timeout-ms must be a positive integer.');
  }

  const timeoutMs = Number(value);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new MmcError('INVALID_TIMEOUT', '--timeout-ms must be a positive integer.');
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

function formatTools(tools: MmcTool[], options: ToolListOptions): unknown {
  validateToolOutputOptions(options);
  const namesOnly = Boolean(options.namesOnly || options.nameOnly);

  if (namesOnly) {
    return tools.map((tool) => tool.name);
  }

  if (options.summary) {
    return tools.map(({ name, description }) => (
      description === undefined ? { name } : { name, description }
    ));
  }

  return tools;
}

function validateToolOutputOptions(options: ToolListOptions): void {
  if ((options.namesOnly || options.nameOnly) && options.summary) {
    throw new MmcError('INVALID_OUTPUT_OPTIONS', 'Use only one of --names-only and --summary.');
  }
}

function isCompactJson(options: GlobalOptions): boolean {
  return Boolean(options.compact || options.compactJson);
}

function getOutputFile(options: ToolArgsOptions): string | undefined {
  if (options.outputFile !== undefined && options.output !== undefined) {
    throw new MmcError('INVALID_OUTPUT_OPTIONS', 'Specify only one of --output-file or --output.');
  }

  return options.outputFile ?? options.output;
}

async function writeJsonFile(path: string, value: unknown, compact: boolean): Promise<void> {
  const output = `${serializeJson(value, compact)}\n`;

  try {
    await writeFile(path, output, 'utf8');
  } catch (error) {
    throw new MmcError('OUTPUT_WRITE_FAILED', `Failed to write call result to "${path}": ${errorMessage(error)}`, {
      cause: error
    });
  }
}

function printJson(value: unknown, compact = false): void {
  console.log(serializeJson(value, compact));
}

function serializeJson(value: unknown, compact: boolean): string {
  try {
    const serialized = JSON.stringify(value, null, compact ? undefined : 2);
    if (serialized === undefined) {
      throw new Error('The value is not JSON serializable.');
    }

    return serialized;
  } catch (error) {
    if (error instanceof MmcError) {
      throw error;
    }

    throw new MmcError('OUTPUT_SERIALIZATION_FAILED', `Unable to serialize JSON output: ${errorMessage(error)}`, {
      cause: error
    });
  }
}

function installSignalHandlers(): Shutdown {
  const controller = new AbortController();
  let received: NodeJS.Signals | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    received = signal;
    controller.abort(new MmcError('MCP_CANCELLED', `MCP operation cancelled by ${signal}.`));
  };
  const onSigint = () => onSignal('SIGINT');
  const onSigterm = () => onSignal('SIGTERM');

  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);

  return {
    signal: controller.signal,
    get received() {
      return received;
    },
    dispose: () => {
      process.removeListener('SIGINT', onSigint);
      process.removeListener('SIGTERM', onSigterm);
    }
  };
}

function isSuccessfulCommanderExit(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'commander.helpDisplayed' || error.code === 'commander.version')
  );
}

function signalExitCode(signal: NodeJS.Signals): number {
  return signal === 'SIGINT' ? 130 : 143;
}
