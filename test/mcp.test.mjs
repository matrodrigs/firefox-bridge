import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { resolve, join } from 'node:path';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { createBroker } from '../src/broker.ts';
import { TOOLS } from '../src/contract.mjs';
import { VERSION, PROTOCOL_VERSION } from '../src/version.ts';

test('real MCP starts, discovers tools and resources, and forwards extension errors', async (t) => {
  const work = resolve('test-artifacts/firefox-bridge-validation');
  await mkdir(work, { recursive: true });
  const dir = await mkdtemp(join(work, 'mcp-'));
  const token = 'a'.repeat(64);
  await writeFile(join(dir, 'connection-key'), token);
  const broker = createBroker({ token, port: 0 });
  const address = await broker.start();
  t.after(() => broker.close());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('dist/mcp.cjs')],
    env: {
      ...process.env,
      FIREFOX_BRIDGE_DATA_DIR: dir,
      FIREFOX_BRIDGE_PORT: String(address.port),
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'firefox-bridge-validation', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(transport);
  assert.equal((await client.listTools()).tools.length, TOOLS.length);
  await assert.rejects(
    client.listResources(),
    (error) => error.data?.code === 'FIREFOX_DISCONNECTED',
  );
  const result = await client.callTool({ name: 'firefox_status', arguments: {} });
  assert.equal(result.isError, true);
  assert.ok(JSON.stringify(result).includes('FIREFOX_DISCONNECTED'));
});

test('MCP discovery survives version mismatch and reports a lost RPC response without replay', async (t) => {
  const work = resolve('test-artifacts/firefox-bridge-validation');
  await mkdir(work, { recursive: true });
  const dir = await mkdtemp(join(work, 'mcp-recovery-'));
  let version = 'old',
    deliveries = 0;
  const broker = http.createServer((req, res) => {
    if (req.url === '/health') {
      return res.end(
        JSON.stringify({ service: 'firefox-bridge', version, protocolVersion: PROTOCOL_VERSION }),
      );
    }

    deliveries++;
    req.resume();
    req.on('end', () => res.destroy());
  });
  await new Promise((resolve) => broker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => broker.close(resolve)));
  const client = new Client({ name: 'recovery', version: '1' });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('dist/mcp.cjs')],
      env: {
        ...process.env,
        FIREFOX_BRIDGE_DATA_DIR: dir,
        FIREFOX_BRIDGE_PORT: String(broker.address().port),
      },
      stderr: 'pipe',
    }),
  );
  assert.equal((await client.listTools()).tools.length, TOOLS.length);
  const call = () =>
    client.callTool({ name: 'firefox_tab_action', arguments: { tabId: 1, action: 'close' } });
  assert.equal(JSON.parse((await call()).content[0].text).code, 'VERSION_MISMATCH');
  assert.equal(deliveries, 0);
  version = VERSION;
  assert.equal(JSON.parse((await call()).content[0].text).code, 'OUTCOME_UNKNOWN');
  assert.equal(deliveries, 1);
});
