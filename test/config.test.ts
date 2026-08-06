import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { loadConfig } from '../src/config.js';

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

  assert.equal(config.mcpServers.filesystem.command, 'npx');
  assert.deepEqual(config.mcpServers.filesystem.args, ['-y', '@modelcontextprotocol/server-filesystem', '/tmp']);
});

test('loadConfig accepts omitted args and env', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      minimal: {
        command: 'node'
      }
    }
  });

  const config = await loadConfig(path);

  assert.equal(config.mcpServers.minimal.command, 'node');
  assert.equal(config.mcpServers.minimal.args, undefined);
  assert.equal(config.mcpServers.minimal.env, undefined);
});

test('loadConfig rejects invalid JSON with path context', async () => {
  const path = await writeTempConfig('{', false);

  await assert.rejects(loadConfig(path), new RegExp(`Invalid MCP config: ${escapeRegExp(path)}. Expected valid JSON`));
});

test('loadConfig rejects configs without mcpServers', async () => {
  const path = await writeTempConfig({});

  await assert.rejects(loadConfig(path), /Expected "mcpServers" to be an object/);
});

test('loadConfig rejects server configs without a command', async () => {
  const path = await writeTempConfig({
    mcpServers: {
      broken: {
        args: ['one']
      }
    }
  });

  await assert.rejects(loadConfig(path), /Server "broken" must include a non-empty string "command"/);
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
