import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type ServerConfig = {
  command: string;
  args?: string[];
  env?: Record<string, string>;
};

export type MmcConfig = {
  mcpServers: Record<string, ServerConfig>;
};

export async function loadConfig(explicitPath?: string): Promise<MmcConfig> {
  const path = explicitPath ? resolve(explicitPath) : await findConfig();
  const raw = await readFile(path, 'utf8');
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid MCP config: ${path}. Expected valid JSON: ${message}`);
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

  throw new Error('No config found. Use --config, ./server_config.json, or ~/.config/my_mcp_client/server_config.json.');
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
    throw new Error(`Invalid MCP config: ${path}. Expected a JSON object.`);
  }

  const candidate = value as Partial<MmcConfig>;
  if (!candidate.mcpServers || typeof candidate.mcpServers !== 'object' || Array.isArray(candidate.mcpServers)) {
    throw new Error(`Invalid MCP config: ${path}. Expected "mcpServers" to be an object.`);
  }

  for (const [name, server] of Object.entries(candidate.mcpServers)) {
    assertServerConfig(server, path, name);
  }
}

function assertServerConfig(value: unknown, path: string, name: string): asserts value is ServerConfig {
  const prefix = `Invalid MCP config: ${path}. Server "${name}"`;

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${prefix} must be an object.`);
  }

  const server = value as Partial<ServerConfig>;
  if (typeof server.command !== 'string' || server.command.trim().length === 0) {
    throw new Error(`${prefix} must include a non-empty string "command".`);
  }

  if (server.args !== undefined && !isStringArray(server.args)) {
    throw new Error(`${prefix} "args" must be an array of strings.`);
  }

  if (server.env !== undefined && !isStringRecord(server.env)) {
    throw new Error(`${prefix} "env" must be an object with string values.`);
  }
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
