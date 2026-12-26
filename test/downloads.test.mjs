import assert from 'node:assert/strict';
import test from 'node:test';

import { createDownloads } from '../src/downloads.ts';
import { Policy } from '../src/policy.ts';

const origin = 'https://source.test';
const MiB = 1024 * 1024;

function fixture(t) {
  const policy = new Policy();
  policy.load({
    enabled: true,
    defaultBrowse: 'allow',
    rules: { [origin]: { download: 'allow' } },
  });
  const items = new Map();
  const listeners = new Set();
  const browser = {
    permissions: {
      onRemoved: {
        addListener(fn) {
          this.fire = fn;
        },
      },
    },
    downloads: {
      onChanged: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
      async download({ filename, conflictAction, url }) {
        assert.equal(conflictAction, 'uniquify');
        assert.match(url, /^blob:/);
        const id = items.size + 1;
        items.set(id, {
          id,
          state: 'complete',
          exists: true,
          filename: '/PRIVATE_PATH/' + filename,
          bytesReceived: 42,
          totalBytes: 42,
        });
        return id;
      },
      async search({ id }) {
        return items.has(id) ? [items.get(id)] : [];
      },
    },
  };
  const downloads = createDownloads({
    browser,
    policy,
    optional: async (permission) => assert.equal(permission, 'downloads'),
  });
  t.after(() => {
    policy.pause();
    downloads.onPolicyChanged();
    assert.equal(listeners.size, 0);
  });
  let body;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.redirect, 'error');
    return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  });

  async function save(filename = 'test.txt', content = 'original') {
    body = content;
    return (
      await downloads.call('firefox_download', { url: origin + '/file?PRIVATE_URL', filename })
    ).downloadId;
  }

  const wait = (downloadId, timeoutMs) =>
    downloads.call('firefox_downloads', { action: 'wait', downloadId, timeoutMs });
  const list = () => downloads.call('firefox_downloads', { action: 'list' });
  return { policy, browser, items, listeners, downloads, save, wait, list };
}

test('wait polls until complete, exposes no path, and preserves original bytes in the requested order', async (t) => {
  const { save, wait, list, downloads, browser, items } = fixture(t);
  const first = await save();
  const binary = Buffer.from([0, 255, 123]);
  const second = await save('other.txt', binary);
  items.get(first).state = 'in_progress';
  const pending = await wait(first, 0);
  assert.equal(pending.timedOut, true);
  assert.equal(pending.reusable, false);
  await assert.rejects(downloads.files([first]), { code: 'DOWNLOAD_UNAVAILABLE' });
  let polls = 0;
  const search = browser.downloads.search;
  browser.downloads.search = (args) => {
    if (++polls === 2) {
      items.get(first).state = 'complete';
    }
    return search(args);
  };
  const result = await wait(first);
  assert.equal(result.timedOut, false);
  assert.equal(result.reusable, true);
  assert.equal(result.bytesReceived, 42);
  assert.equal(result.totalBytes, 42);
  assert.equal(result.filename, 'test.txt');
  assert.ok(!JSON.stringify([result, await list()]).includes('PRIVATE_'));
  assert.deepEqual(await downloads.files([second, first]), [
    { name: 'other.txt', type: 'text/plain', data: binary.toString('base64') },
    { name: 'test.txt', type: 'text/plain', data: Buffer.from('original').toString('base64') },
  ]);
});

test('only present, uninterrupted downloads owned by this session can be reused', async (t) => {
  const { save, wait, items, downloads } = fixture(t);
  await assert.rejects(downloads.files([100]), { code: 'DOWNLOAD_MISSING' });
  await assert.rejects(wait(100), { code: 'DOWNLOAD_MISSING' });
  const id = await save();
  await assert.rejects(downloads.files([id, id]), { code: 'INVALID_FILE' });
  items.get(id).state = 'interrupted';
  const interrupted = await wait(id);
  assert.equal(interrupted.reusable, false);
  assert.equal(interrupted.timedOut, false);
  items.get(id).state = 'complete';
  await assert.rejects(downloads.files([id]), { code: 'DOWNLOAD_UNAVAILABLE' });
  const missing = await save();
  items.get(missing).exists = false;
  await assert.rejects(downloads.files([missing]), { code: 'DOWNLOAD_UNAVAILABLE' });
  items.delete(missing);
  await assert.rejects(wait(missing), { code: 'DOWNLOAD_MISSING' });
});

test('pause, source or browser permission loss, and expiry erase the original bytes', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { policy, browser, downloads, save, wait, list, listeners } = fixture(t);
  const first = await save();
  policy.configure('https://other.test', ['read'], 'block');
  downloads.onPolicyChanged();
  assert.equal((await wait(first)).reusable, true);
  policy.pause();
  downloads.onPolicyChanged();
  policy.resume();
  assert.equal((await wait(first)).reusable, false);
  const second = await save();
  policy.configure(origin, ['download'], 'block');
  downloads.onPolicyChanged();
  assert.deepEqual(await list(), { downloads: [] });
  await assert.rejects(downloads.files([second]), { code: 'SITE_BLOCKED' });
  policy.configure(origin, ['download'], 'allow');
  await assert.rejects(downloads.files([second]), { code: 'DOWNLOAD_UNAVAILABLE' });
  const third = await save();
  browser.permissions.onRemoved.fire({ permissions: ['downloads'] });
  assert.equal((await wait(third)).reusable, false);
  const fourth = await save();
  t.mock.timers.tick(600000);
  assert.equal(listeners.size, 0);
  await assert.rejects(downloads.files([fourth]), { code: 'DOWNLOAD_UNAVAILABLE' });
});

test('the 50 MiB cache evicts the oldest copy and attachment size is checked before encoding', async (t) => {
  const { save, wait, downloads } = fixture(t);
  const block = new Uint8Array(17 * MiB);
  const first = await save('1.bin', block);
  const second = await save('2.bin', block);
  const third = await save('3.bin', block);
  assert.equal((await wait(first)).reusable, false);
  assert.equal((await wait(second)).reusable, true);
  assert.equal((await wait(third)).reusable, true);
  await assert.rejects(downloads.files([second, third]), { code: 'FILE_TOO_LARGE' });
  await assert.rejects(save('large.bin', new Uint8Array(20 * MiB + 1)), { code: 'FILE_TOO_LARGE' });
});

test('permission changes during status lookup discard pending wait and attachment results', async (t) => {
  const { policy, browser, downloads, save, wait } = fixture(t);
  const id = await save();
  const search = browser.downloads.search;
  browser.downloads.search = (args) => {
    policy.pause();
    downloads.onPolicyChanged();
    return search(args);
  };
  await assert.rejects(wait(id), { code: 'AUTHORIZATION_CHANGED' });
  policy.resume();
  const next = await save();
  await assert.rejects(downloads.files([next]), { code: 'AUTHORIZATION_CHANGED' });
});
