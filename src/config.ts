import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { MmcError } from './errors.js';

export type StdioServerConfig = {
  transport?: 'stdio';
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
};

export type HttpServerConfig = {
  transport: 'http';
  url: string;
  headers?: Record<string, string>;
};

export type SseServerConfig = {
  transport: 'sse';
  url: string;
  headers?: Record<string, string>;
};

export type ServerConfig = StdioServerConfig | HttpServerConfig | SseServerConfig;

export type ServerTransport = NonNullable<ServerConfig['transport']>;

export type ToolCallSafetyConfig = {
  mode?: 'heuristic' | 'allowlist';
  allow?: string[];
};

export type MmcConfig = {
  mcpServers: Record<string, ServerConfig>;
  safety?: ToolCallSafetyConfig;
};

export function getServerTransport(server: ServerConfig): ServerTransport {
  return server.transport ?? 'stdio';
}

export async function loadConfig(explicitPath?: string): Promise<MmcConfig> {
  const path = explicitPath ? resolve(explicitPath) : await findConfig();
  let raw: string;

  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    const code = isNodeErrorWithCode(error, 'ENOENT') ? 'CONFIG_NOT_FOUND' : 'CONFIG_READ_FAILED';
    throw new MmcError(code, error instanceof Error ? error.message : String(error), { cause: error });
  }
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MmcError('CONFIG_INVALID', `Invalid MCP config: ${path}. Expected valid JSON: ${message}`, { cause: error });
  }

  assertConfig(parsed, path);

  return parsed;
}

async function findConfig(): Promise<string> {
  const candidates = [
    resolve('server_config.json'),
    join(homedir(), '.config', 'my_mcp_client', 'server_config.json')
  ];

  for (const candidate of candidates) {
    if (await exists(candidate)) {
      return candidate;
    }
  }

  throw new MmcError('CONFIG_NOT_FOUND', 'No config found. Use --config, ./server_config.json, or ~/.config/my_mcp_client/server_config.json.');
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function assertConfig(value: unknown, path: string): asserts value is MmcConfig {
  if (!value || typeof value !== 'object') {
    throw new MmcError('CONFIG_INVALID', `Invalid MCP config: ${path}. Expected a JSON object.`);
  }

  const candidate = value as Partial<MmcConfig>;
  if (!candidate.mcpServers || typeof candidate.mcpServers !== 'object' || Array.isArray(candidate.mcpServers)) {
    throw new MmcError('CONFIG_INVALID', `Invalid MCP config: ${path}. Expected "mcpServers" to be an object.`);
  }

  if (candidate.safety !== undefined) {
    assertSafetyConfig(candidate.safety, path);
  }

  for (const [name, server] of Object.entries(candidate.mcpServers)) {
    assertServerConfig(server, path, name);
  }
}

function assertSafetyConfig(value: unknown, path: string): asserts value is ToolCallSafetyConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MmcError('CONFIG_INVALID', `Invalid MCP config: ${path}. "safety" must be an object.`);
  }

  const safety = value as Record<string, unknown>;
  if (safety.mode !== undefined && safety.mode !== 'heuristic' && safety.mode !== 'allowlist') {
    throw new MmcError('CONFIG_INVALID', `Invalid MCP config: ${path}. "safety.mode" must be "heuristic" or "allowlist".`);
  }

  if (safety.allow !== undefined && !isStringArray(safety.allow)) {
    throw new MmcError('CONFIG_INVALID', `Invalid MCP config: ${path}. "safety.allow" must be an array of strings.`);
  }
}

function assertServerConfig(value: unknown, path: string, name: string): asserts value is ServerConfig {
  const prefix = `Invalid MCP config: ${path}. Server "${name}"`;

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MmcError('CONFIG_INVALID', `${prefix} must be an object.`);
  }

  const server = value as Record<string, unknown>;
  const transport = server.transport ?? 'stdio';

  if (transport !== 'stdio' && transport !== 'http' && transport !== 'sse') {
    throw new MmcError('CONFIG_INVALID', `${prefix} "transport" must be one of "stdio", "http", or "sse".`);
  }

  if (transport === 'stdio') {
    if (typeof server.command !== 'string' || server.command.trim().length === 0) {
      throw new MmcError('CONFIG_INVALID', `${prefix} must include a non-empty string "command".`);
    }

    if (server.args !== undefined && !isStringArray(server.args)) {
      throw new MmcError('CONFIG_INVALID', `${prefix} "args" must be an array of strings.`);
    }

    if (server.cwd !== undefined && (typeof server.cwd !== 'string' || server.cwd.trim().length === 0)) {
      throw new MmcError('CONFIG_INVALID', `${prefix} "cwd" must be a non-empty string.`);
    }

    if (server.env !== undefined && !isStringRecord(server.env)) {
      throw new MmcError('CONFIG_INVALID', `${prefix} "env" must be an object with string values.`);
    }

    return;
  }

  if (typeof server.url !== 'string' || server.url.trim().length === 0) {
    throw new MmcError('CONFIG_INVALID', `${prefix} must include a non-empty string "url".`);
  }

  let url: URL;

  try {
    url = new URL(server.url);
  } catch {
    throw new MmcError('CONFIG_INVALID', `${prefix} "url" must be a valid URL using http: or https:.`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MmcError('CONFIG_INVALID', `${prefix} "url" must use the http: or https: protocol.`);
  }

  if (server.headers !== undefined && !isStringRecord(server.headers)) {
    throw new MmcError('CONFIG_INVALID', `${prefix} "headers" must be an object with string values.`);
  }
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.values(value).every((item) => typeof item === 'string')
  );
}
