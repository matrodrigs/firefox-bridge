import assert from 'node:assert/strict';
import test from 'node:test';

import { validateCall } from '../src/contract.mjs';
import { encodeMessage } from '../src/native-protocol.ts';
import { Policy } from '../src/policy.ts';
import { receiveUpload, uploadMessages } from '../src/upload-transfer.ts';

test('upload arguments allow a manual request or 1–10 distinct paths, never raw file data', () => {
  const request = (fields) =>
    validateCall('firefox_upload', { tabId: 1, snapshotId: 'latest', ref: 'e1', ...fields });
  request({});
  request({ filePaths: ['C:/report.pdf', 'C:/note.txt'] });
  for (const filePaths of [
    [],
    [''],
    [1],
    'test',
    ['/a', '/a'],
    Array.from({ length: 11 }, (_, i) => '/' + i),
  ]) {
    assert.throws(() => request({ filePaths }));
  }

  assert.throws(() => request({ files: [{ data: 'AAAA' }] }));
  assert.throws(() => request({ uploadCount: 1 }));
});

test('upload defaults respect explicit site rules and cannot be overridden by a one-time grant when blocked', () => {
  const policy = new Policy();
  const site = 'https://files.test';
  policy.load({ enabled: true, defaultUpload: 'allow' });
  policy.authorize(site, ['upload']);
  policy.setDefault('defaultUpload', 'block');
  assert.throws(() => policy.authorize(site, ['upload']), { code: 'SITE_BLOCKED' });
  assert.throws(() => policy.grantOnce(site, ['upload']), { code: 'SITE_BLOCKED' });
  policy.configure(site, ['upload'], 'allow');
  policy.authorize(site, ['upload']);
  policy.configure(site, ['upload'], 'inherit');
  policy.setDefault('defaultUpload', 'ask');
  assert.throws(() => policy.authorize(site, ['upload']), { code: 'APPROVAL_REQUIRED' });
  assert.throws(() => policy.setDefault('defaultUpload', 'invalid'), { code: 'INVALID_DECISION' });
});

function start() {
  const listeners = new Set();
  const posted = [];
  const abort = new AbortController();
  const port = {
    onMessage: {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
    },
    postMessage: (message) => posted.push(message),
  };
  const pending = receiveUpload(port, { id: 'task', expiresAt: Date.now() + 5000 }, abort.signal);
  assert.deepEqual(posted, [{ type: 'read_upload', id: 'task' }]);
  return { pending, abort, listeners, send: (message) => listeners.forEach((fn) => fn(message)) };
}

test('a full 25 MiB upload fits native envelopes, skips unrelated responses and releases its listener', async () => {
  const { pending, listeners, send } = start();
  send({ type: 'upload_data', id: 'other', error: { code: 'FILE_READ_FAILED' } });
  const files = [
    {
      name: 'relatório 📁.bin',
      type: 'application/octet-stream',
      data: Buffer.alloc(25 * 1024 * 1024, 255).toString('base64'),
    },
  ];
  let total = 0;
  for (const message of uploadMessages('task', files)) {
    assert.ok(encodeMessage(message).length <= 1024 * 1024);
    assert.equal(message.index, total++);
    send(message);
  }

  assert.ok(total > 1);
  assert.deepEqual(await pending, files);
  assert.equal(listeners.size, 0);
});

test('incomplete, oversized, malformed and out-of-order transfers fail closed', async () => {
  const valid = { type: 'upload_data', id: 'task', index: 0, chunk: '[]', last: true };
  for (const invalid of [
    { index: 1 },
    { chunk: '[{' },
    { last: false },
    { chunk: 'x'.repeat(524289) },
  ]) {
    const { pending, send, listeners } = start();
    send({ ...valid, ...invalid });
    await assert.rejects(pending, { code: 'INVALID_FILE' });
    assert.equal(listeners.size, 0);
  }

  const { pending, send } = start();
  for (let index = 0; index < 67; index++) {
    send({ ...valid, index, chunk: 'x'.repeat(524288), last: false });
  }
  await assert.rejects(pending, { code: 'INVALID_FILE' });
});

test('disconnect, file errors and expiry stop waiting and discard partial data', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const code of ['REQUEST_CANCELLED', 'FILE_READ_FAILED', 'REQUEST_TIMEOUT']) {
    const { pending, listeners, send, abort } = start();
    send({ type: 'upload_data', id: 'task', index: 0, chunk: 'x'.repeat(524288), last: false });
    if (code === 'REQUEST_CANCELLED') {
      abort.abort();
    }
    if (code === 'FILE_READ_FAILED') {
      send({ type: 'upload_data', id: 'task', error: { code, message: 'Read failed' } });
    }
    if (code === 'REQUEST_TIMEOUT') {
      t.mock.timers.tick(5001);
    }
    await assert.rejects(pending, { code });
    assert.equal(listeners.size, 0);
  }
});
