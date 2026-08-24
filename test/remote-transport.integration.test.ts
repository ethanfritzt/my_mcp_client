import assert from 'node:assert/strict';
import test from 'node:test';
import type { MmcConfig } from '../src/config.js';
import { callTool, listTools, pingServer } from '../src/mcp-client.js';
import { startRemoteMcpServer, type RemoteMcpServer, type RemoteMcpServerOptions } from './fixtures/remote-mcp-server.js';

const transports = ['http', 'sse'] as const;
type RemoteTransport = (typeof transports)[number];

for (const transport of transports) {
  test(`${transport} transport supports ping, tool listing, and tool calls`, async () => {
    const fixture = await startRemoteMcpServer({ transport });

    try {
      await assert.doesNotReject(pingServer(createConfig(fixture, transport), 'remote'));
      assert.deepEqual(
        (await listTools(createConfig(fixture, transport), 'remote')).map((tool) => tool.name),
        ['echo', 'add']
      );
      assert.deepEqual(await callTool(createConfig(fixture, transport), 'remote', 'echo', { message: 'hello' }), {
        content: [{ type: 'text', text: 'hello' }],
        structuredContent: { echoed: 'hello' }
      });
    } finally {
      await fixture.close();
    }
  });

  test(`${transport} transport sends configured headers on every request`, async () => {
    const fixture = await startRemoteMcpServer({ transport });
    const config = createConfig(fixture, transport, {
      Authorization: 'Bearer fixture-token',
      'X-Fixture-Header': 'present'
    });

    try {
      await pingServer(config, 'remote');

      assert.ok(fixture.requests.length >= (transport === 'http' ? 2 : 3));
      for (const request of fixture.requests) {
        assert.equal(request.headers.authorization, 'Bearer fixture-token');
        assert.equal(request.headers['x-fixture-header'], 'present');
      }
    } finally {
      await fixture.close();
    }
  });

  test(`${transport} transport surfaces MCP protocol errors`, async () => {
    const fixture = await startRemoteMcpServer({
      transport,
      behaviors: {
        'tools/call': { protocolError: { code: -32602, message: 'Unknown tool: missing_tool' } }
      }
    });

    try {
      await assert.rejects(
        callTool(createConfig(fixture, transport), 'remote', 'missing_tool', {}),
        /Unknown tool: missing_tool/
      );
    } finally {
      await fixture.close();
    }
  });

  test(`${transport} transport surfaces HTTP status errors`, async () => {
    const options: RemoteMcpServerOptions = transport === 'sse'
      ? { transport, connectStatus: 503 }
      : { transport, behaviors: { ping: { status: 503 } } };
    const fixture = await startRemoteMcpServer(options);

    try {
      await assert.rejects(pingServer(createConfig(fixture, transport), 'remote'), transport === 'sse'
        ? /Non-200 status code \(503\)/
        : /fixture status failure/);
    } finally {
      await fixture.close();
    }
  });

  test(`${transport} transport does not accept malformed responses`, async () => {
    const fixture = await startRemoteMcpServer({ transport, behaviors: { ping: { malformed: true } } });

    try {
      await assert.rejects(
        pingServer(createConfig(fixture, transport), 'remote', { timeoutMs: 75 }),
        transport === 'http' ? /JSON/ : /MCP operation timed out after 75ms/
      );
    } finally {
      await fixture.close();
    }
  });

  test(`${transport} transport cancels delayed requests on timeout`, async () => {
    const fixture = await startRemoteMcpServer({ transport, behaviors: { ping: { delayMs: 500 } } });

    try {
      await assert.rejects(
        pingServer(createConfig(fixture, transport), 'remote', { timeoutMs: 200 }),
        /MCP operation timed out after 200ms for server "remote"\./
      );
      await fixture.waitForIdle();

      const pingRequest = fixture.requests.find((request) => request.rpcMethod === 'ping');
      assert.ok(pingRequest);
      assert.equal(pingRequest.aborted, true);
      if (transport === 'sse') {
        assert.equal(fixture.activeSseConnections, 0);
      }
    } finally {
      await fixture.close();
    }
  });

  test(`${transport} transport cleans up after a successful operation`, async () => {
    const fixture = await startRemoteMcpServer({ transport });

    try {
      await pingServer(createConfig(fixture, transport), 'remote');
      await fixture.waitForIdle();

      assert.equal(fixture.activeSseConnections, 0);
      assert.ok(fixture.requests.some((request) => request.rpcMethod === 'ping' && request.completed));
    } finally {
      await fixture.close();
    }
  });

  test(`${transport} transport cleans up after a failed operation`, async () => {
    const fixture = await startRemoteMcpServer({
      transport,
      behaviors: {
        'tools/call': { protocolError: { code: -32602, message: 'fixture failure' } }
      }
    });

    try {
      await assert.rejects(callTool(createConfig(fixture, transport), 'remote', 'echo', {}), /fixture failure/);
      await fixture.waitForIdle();

      assert.equal(fixture.activeSseConnections, 0);
      assert.ok(fixture.requests.some((request) => request.method === 'POST'));
    } finally {
      await fixture.close();
    }
  });
}

function createConfig(
  fixture: RemoteMcpServer,
  transport: RemoteTransport,
  headers?: Record<string, string>
): MmcConfig {
  return {
    mcpServers: {
      remote: {
        transport,
        url: fixture.url,
        ...(headers ? { headers } : {})
      }
    }
  };
}
