import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import test from 'node:test';

import { createBroker } from '../src/broker.ts';
import { createMessageDecoder, encodeMessage } from '../src/native-protocol.ts';
import { VERSION, PROTOCOL_VERSION } from '../src/version.ts';

test('native framing handles fragmented UTF-8, concatenated messages, and invalid envelopes', () => {
  const results = [];
  const decode = createMessageDecoder((message) => results.push(message));
  const bytes = Buffer.concat([encodeMessage({ text: 'Testing 🔥' }), encodeMessage({ id: 2 })]);
  for (let index = 0; index < bytes.length; index += 3) {
    decode(bytes.subarray(index, index + 3));
  }
  assert.deepEqual(results, [{ text: 'Testing 🔥' }, { id: 2 }]);
  assert.throws(() => createMessageDecoder(() => {})(Buffer.alloc(4)), /length/);
  assert.throws(
    () => createMessageDecoder(() => {}, 8)(encodeMessage({ text: 'too large' })),
    /length/,
  );
  assert.throws(() => createMessageDecoder(() => {})(encodeMessage(null)), /object/);
  assert.throws(() => encodeMessage({ text: 'x'.repeat(1024 * 1024) }), /1 MiB/);
});

async function nativeClient(t, onMessage, localUploads = false) {
  await mkdir('test-artifacts', { recursive: true });
  const directory = await mkdtemp(resolve('test-artifacts/native-'));
  const token = 'c'.repeat(64);
  await writeFile(join(directory, 'connection-key'), token);
  const broker = createBroker({ token, port: 0, pollTimeout: 50 });
  const address = await broker.start();
  t.after(() => broker.close());
  const child = spawn(process.execPath, [resolve('dist/native-host.cjs')], {
    env: {
      ...process.env,
      FIREFOX_BRIDGE_PORT: String(address.port),
      FIREFOX_BRIDGE_DATA_DIR: directory,
    },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  let errors = '';
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  const messages = [];
  const send = (message) => child.stdin.write(encodeMessage(message));
  child.stdout.on(
    'data',
    createMessageDecoder((message) => {
      messages.push(message);
      onMessage(message, send);
    }),
  );
  send({
    type: 'hello',
    version: VERSION,
    protocolVersion: PROTOCOL_VERSION,
    clientId: '4d9ac7ca-c491-44dd-99ae-ac5176938faf',
    localUploads,
  });
  const base = `http://127.0.0.1:${address.port}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'X-Firefox-Protocol': String(PROTOCOL_VERSION),
    'X-Firefox-Version': VERSION,
  };
  for (let i = 0; i < 100 && !messages.some((message) => message.connected); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(
    messages.some((message) => message.connected),
    errors || JSON.stringify(messages),
  );

  const rpc = async (name, args) => {
    const response = await fetch(`${base}/rpc`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name, args }),
      signal: AbortSignal.timeout(3000),
    });
    return response.json();
  };

  return { child, messages, rpc, directory };
}

test('native host relays broker requests, guards old extensions and exits when Firefox closes stdin', async (t) => {
  const { child, rpc, messages, directory } = await nativeClient(t, (message, send) => {
    if (message.type === 'task') {
      send({ type: 'result', result: { id: message.task.id, ok: true, result: { native: true } } });
    }
  });
  assert.deepEqual((await rpc('firefox_status', {})).result, { native: true });
  const failed = await rpc('firefox_upload', {
    tabId: 1,
    snapshotId: 's',
    ref: 'e1',
    filePaths: [join(directory, 'one.txt')],
  });
  assert.equal(failed.error.code, 'VERSION_MISMATCH');
  assert.equal(messages.filter((x) => x.type === 'task').length, 1);
  const exit = new Promise((resolve) => child.once('exit', resolve));
  child.stdin.end();
  assert.equal(
    await Promise.race([
      exit,
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), 2000);
        timer.unref();
      }),
    ]),
    0,
  );
});

test('native host withholds paths, reads only the current task once and sanitizes failures', async (t) => {
  const { directory, messages, rpc } = await nativeClient(
    t,
    (message, send) => {
      if (message.type === 'task') {
        const request = { type: 'read_upload', id: message.task.id };
        send({ ...request, id: 'unrelated' });
        send({ ...request, paths: [join(directory, 'other.txt')] });
        send(request);
      }

      if (message.type === 'upload_data') {
        send({ type: 'result', result: { id: message.id, ok: true, result: { received: true } } });
      }
    },
    true,
  );
  await writeFile(join(directory, 'one.txt'), 'intended');
  await writeFile(join(directory, 'other.txt'), 'unrelated');

  const call = (file) =>
    rpc('firefox_upload', {
      tabId: 1,
      snapshotId: 's',
      ref: 'e1',
      filePaths: [join(directory, file)],
    });

  await call('one.txt');
  await call('missing.txt');
  const tasks = messages.filter((m) => m.type === 'task').map((m) => m.task);
  assert.equal(tasks.length, 2);
  for (const task of tasks) {
    assert.equal(task.uploadCount, 1);
    assert.deepEqual(task.args, { tabId: 1, snapshotId: 's', ref: 'e1' });
  }
  const chunks = messages.filter((m) => m.type === 'upload_data');
  assert.equal(chunks.length, 2);
  assert.deepEqual(JSON.parse(chunks[0].chunk), [
    { name: 'one.txt', type: 'text/plain', data: Buffer.from('intended').toString('base64') },
  ]);
  assert.equal(chunks[1].error.code, 'FILE_READ_FAILED');
  assert.doesNotMatch(JSON.stringify(messages), /test-artifacts|missing\.txt|other\.txt/);
});
