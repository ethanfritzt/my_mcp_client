import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { getServerTransport, loadConfig, type HttpServerConfig, type SseServerConfig, type StdioServerConfig } from '../src/config.js';

test('loadConfig accepts a valid MCP config', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      filesystem: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
        env: { EXAMPLE: 'value' }
      }
    }
  });

  const config = await loadConfig(path);

  const filesystem = config.mcpServers.filesystem as StdioServerConfig;
  assert.equal(getServerTransport(filesystem), 'stdio');
  assert.equal(filesystem.command, 'npx');
  assert.deepEqual(filesystem.args, ['-y', '@modelcontextprotocol/server-filesystem', '/tmp']);
  assert.equal(filesystem.cwd, undefined);
});

test('loadConfig accepts a stdio working directory', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      local: {
        command: 'node',
        cwd: '/tmp'
      }
    }
  });

  const config = await loadConfig(path);

  assert.equal((config.mcpServers.local as StdioServerConfig).cwd, '/tmp');
});

test('loadConfig accepts omitted args, cwd, and env', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      minimal: {
        command: 'node'
      }
    }
  });

  const config = await loadConfig(path);

  const minimal = config.mcpServers.minimal as StdioServerConfig;
  assert.equal(getServerTransport(minimal), 'stdio');
  assert.equal(minimal.command, 'node');
  assert.equal(minimal.args, undefined);
  assert.equal(minimal.env, undefined);
});

test('loadConfig accepts an HTTP MCP config', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      remote: {
        transport: 'http',
        url: 'https://example.com/mcp',
        headers: { Authorization: 'Bearer token' }
      }
    }
  });

  const config = await loadConfig(path);
  const remote = config.mcpServers.remote as HttpServerConfig;

  assert.equal(getServerTransport(remote), 'http');
  assert.equal(remote.url, 'https://example.com/mcp');
  assert.deepEqual(remote.headers, { Authorization: 'Bearer token' });
});

test('loadConfig accepts an SSE MCP config', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      legacy: {
        transport: 'sse',
        url: 'https://example.com/sse'
      }
    }
  });

  const config = await loadConfig(path);
  const legacy = config.mcpServers.legacy as SseServerConfig;

  assert.equal(getServerTransport(legacy), 'sse');
  assert.equal(legacy.url, 'https://example.com/sse');
});

test('loadConfig rejects invalid JSON with path context', async () => {
  const path = await writeTempConfig('{', false);

  await assert.rejects(loadConfig(path), new RegExp(`Invalid MCP config: ${escapeRegExp(path)}. Expected valid JSON`));
});

test('loadConfig rejects configs without mcpServers', async () => {
  const path = await writeTempConfig({});

  await assert.rejects(loadConfig(path), /Expected "mcpServers" to be an object/);
});

test('loadConfig rejects stdio server configs without a command', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: {
        args: ['one']
      }
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" must include a non-empty string "command"/);
});

test('loadConfig rejects HTTP configs without a URL', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: {
        transport: 'http'
      }
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" must include a non-empty string "url"/);
});

test('loadConfig rejects invalid HTTP URLs', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: {
        transport: 'http',
        url: 'not a url'
      }
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" "url" must be a valid URL/);
});

test('loadConfig rejects non-HTTP remote URLs', async () => {
  for (const transport of ['http', 'sse'] as const) {
    const path = await writeTempConfig({
      mcpServers: {
        broken: {
          transport,
          url: 'file:///tmp/server'
        }
      }
    });

    await assert.rejects(loadConfig(path), /Server "broken" "url" must use the http: or https: protocol/);
  }
});

test('loadConfig rejects non-string headers', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: {
        transport: 'http',
        url: 'https://example.com/mcp',
        headers: { Authorization: 2 }
      }
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" "headers" must be an object with string values/);
});

test('loadConfig rejects unknown transports', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: {
        transport: 'websocket',
        url: 'https://example.com/mcp'
      }
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" "transport" must be one of "stdio", "http", or "sse"/);
});

test('loadConfig rejects non-string args', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: {
        command: 'npx',
        args: ['one', 2]
      }
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" "args" must be an array of strings/);
});

test('loadConfig rejects invalid stdio working directories', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: {
        command: 'node',
        cwd: 42
      }
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" "cwd" must be a non-empty string/);
});

test('loadConfig rejects non-string env values', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: {
        command: 'node',
        env: { EXAMPLE: 2 }
      }
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" "env" must be an object with string values/);
});

test('loadConfig accepts safety policy configuration', async () => {
  const path = await writeTempConfig({
    mcpServers: { local: { command: 'node' } },
    safety: { mode: 'allowlist', allow: ['local:list_files'] }
  });

  const config = await loadConfig(path);
  assert.deepEqual(config.safety, { mode: 'allowlist', allow: ['local:list_files'] });
});

test('loadConfig rejects invalid safety policy configuration', async () => {
  const path = await writeTempConfig({
    mcpServers: { local: { command: 'node' } },
    safety: { mode: 'unsafe', allow: ['local:list_files'] }
  });

  await assert.rejects(loadConfig(path), /safety.mode.*heuristic.*allowlist/);
});

test('loadConfig rejects non-object server entries', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: 'node'
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" must be an object/);
});

async function writeTempConfig(value: unknown, stringify = true): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'mmc-config-test-'));
  const path = join(directory, 'server_config.json');

  await writeFile(path, stringify ? JSON.stringify(value) : String(value), 'utf8');
  after(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  return path;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
