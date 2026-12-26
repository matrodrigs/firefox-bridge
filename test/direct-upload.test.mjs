import assert from 'node:assert/strict';
import test from 'node:test';

import { createController } from '../src/controller.ts';
import { mockBrowser } from './helpers.mjs';

const target = { tabId: 1, snapshotId: 's', ref: 'e1' };
const origin = 'https://allowed.test';
const metadata = { name: 'fixture.txt', type: 'text/plain' };
const file = { ...metadata, data: 'cHJpdmF0ZQ==' };
const path = 'C:/private-folder/fixture.txt';

function setup({ multiple = false, duringRead, duringAttach } = {}) {
  const mock = mockBrowser();
  const defaults = { enabled: true, defaultBrowse: 'allow', defaultUpload: 'allow' };
  const controller = createController(mock.browser, { defaults });
  const steps = [];
  const upload = {
    count: 1,
    async read() {
      steps.push('read');
      await duringRead?.(controller, mock);
      return [file];
    },
  };
  mock.browser.scripting.executeScript = async ({ args: [input], target: destination }) => {
    steps.push(input.action);
    assert.equal(input.snapshotId, target.snapshotId);
    assert.equal(input.ref, target.ref);
    assert.equal(input.filePaths, undefined);
    if (input.action === 'upload_probe') {
      assert.equal(input.files, undefined);
      return [{ result: { multiple, accept: '.txt', label: 'Attachment' } }];
    }
    assert.equal(input.action, 'upload_files');
    await duringAttach?.(input, destination);
    const attached = input.files.map(({ name, type }) => ({ name, type }));
    return [{ result: { attached, mayHaveSubmitted: true } }];
  };
  const send = (args = {}, options = {}) =>
    controller.call('firefox_upload', { ...target, ...args }, { upload, ...options });
  const decide = (decision, site = origin, capabilities = ['upload']) =>
    controller.ui({ action: 'decision', origin: site, capabilities, decision });
  return { ...mock, controller, upload, steps, send, decide };
}

test('a direct upload probes before reading once and reports only attachment metadata', async () => {
  const { send, steps, storage, controller } = setup({
    duringAttach(input, destination) {
      assert.deepEqual(destination, { tabId: 1, frameIds: [0] });
      assert.deepEqual(input.files, [file]);
    },
  });
  const result = await send();
  assert.deepEqual(steps, ['upload_probe', 'read', 'upload_files']);
  assert.equal(result.status, 'attached');
  assert.deepEqual(result.attached, [metadata]);
  assert.equal(result.mayHaveSubmitted, true);
  assert.ok(!JSON.stringify(result).includes(file.data));
  assert.deepEqual((await controller.ui({ action: 'state' })).uploads, []);
  assert.equal(storage.audit.at(-1).operation, 'firefox_upload');
  assert.ok(!JSON.stringify(storage.audit).includes(file.data));
  assert.doesNotMatch(JSON.stringify(storage.audit), /private-folder|fixture\.txt/);
});

test('raw paths reaching the extension fail before page access and stay out of the audit', async () => {
  const { controller, steps, storage } = setup();
  await assert.rejects(controller.call('firefox_upload', { ...target, filePaths: [path] }), {
    code: 'RUNTIME_UPDATE_REQUIRED',
  });
  assert.deepEqual(steps, []);
  assert.doesNotMatch(JSON.stringify(storage.audit), /private-folder|fixture\.txt/);
});

test('invalid selection counts and multiple files for a single input never read files', async () => {
  for (const count of [0, 11, 1.5, 2]) {
    const { upload, send, steps } = setup({ multiple: count !== 2 });
    upload.count = count;
    await assert.rejects(send(), { code: 'INVALID_FILE' });
    assert.ok(!steps.includes('read') && !steps.includes('upload_files'));
  }
});

test('the extension rejects mismatched, malformed, path-bearing, or oversized payloads before attachment', async () => {
  const oversized = Buffer.alloc(25 * 1024 * 1024 + 1).toString('base64');
  for (const files of [
    [],
    [file, file],
    [{ ...file, data: '!!!!' }],
    [{ ...file, name: path }],
    [{ ...file, data: oversized }],
  ]) {
    const { upload, send, steps } = setup({ multiple: true });
    upload.read = async () => files;
    await assert.rejects(send(), { code: 'INVALID_FILE' });
    assert.ok(!steps.includes('upload_files'));
  }
});

test('an upload rule overrides the default and one grant covers one direct attachment', async () => {
  const { send, steps, decide } = setup();
  await decide('block');
  await assert.rejects(send(), { code: 'SITE_BLOCKED' });
  await decide('ask');
  await assert.rejects(send(), { code: 'APPROVAL_REQUIRED' });
  assert.deepEqual(steps, []);
  await decide('once');
  assert.equal((await send()).status, 'attached');
  await assert.rejects(send(), { code: 'APPROVAL_REQUIRED' });
  assert.deepEqual(steps, ['upload_probe', 'read', 'upload_files']);
});

test('cross-origin uploads check top read and frame upload before consuming access', async () => {
  const frame = { frameId: 7 };
  const { send, steps, decide } = setup({
    duringAttach(input, destination) {
      assert.deepEqual(destination.frameIds, [frame.frameId]);
      assert.equal(input.expectedUrl, 'https://private.test/frame');
    },
  });
  await decide('ask', origin, ['read']);
  await decide('block', 'https://private.test');
  await assert.rejects(send(frame), { code: 'APPROVAL_REQUIRED' });
  await decide('once', origin, ['read']);
  await assert.rejects(send(frame), { code: 'SITE_BLOCKED' });
  assert.deepEqual(steps, []);
  await decide('allow', 'https://private.test');
  assert.equal((await send(frame)).status, 'attached');
  await assert.rejects(send(frame), { code: 'APPROVAL_REQUIRED' });
  assert.deepEqual(steps, ['upload_probe', 'read', 'upload_files']);
});

for (const [event, code] of [
  ['pause', 'AUTHORIZATION_CHANGED'],
  ['block', 'AUTHORIZATION_CHANGED'],
  ['release_all', 'TAB_RELEASED'],
  ['cancel', 'REQUEST_CANCELLED'],
  ['deadline', 'REQUEST_TIMEOUT'],
  ['navigation', 'NAVIGATION_CHANGED'],
]) {
  test(`direct upload stops before attachment after ${event} during the file read`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'] });
    const abort = new AbortController();
    const { send, steps } = setup({
      async duringRead(controller, { browser, tabs }) {
        if (event === 'cancel') {
          abort.abort();
        } else if (event === 'deadline') {
          t.mock.timers.tick(1001);
        } else if (event === 'navigation') {
          browser.webNavigation.onBeforeNavigate.listeners[0]({
            tabId: 1,
            frameId: 0,
            url: tabs.get(1).url,
          });
        } else if (event === 'block') {
          await controller.ui({
            action: 'decision',
            origin,
            capabilities: ['upload'],
            decision: 'block',
          });
        } else {
          await controller.ui({ action: event });
        }
      },
    });
    await assert.rejects(send({}, { signal: abort.signal, expiresAt: Date.now() + 1000 }), {
      code,
    });
    assert.deepEqual(steps, ['upload_probe', 'read']);
  });
}

test('a stale file reference prevents the runtime from reading files', async () => {
  const { browser, send, steps } = setup();
  browser.scripting.executeScript = async () => [{ error: { message: 'Snapshot expired' } }];
  await assert.rejects(send(), { code: 'PAGE_ERROR' });
  assert.deepEqual(steps, []);
});

test('a failed attachment injection is uncertain and never replayed', async () => {
  const { send, steps } = setup({
    duringAttach() {
      throw new Error('Document disconnected');
    },
  });
  await assert.rejects(send(), { code: 'ACTION_OUTCOME_UNCERTAIN' });
  assert.deepEqual(steps, ['upload_probe', 'read', 'upload_files']);
});
