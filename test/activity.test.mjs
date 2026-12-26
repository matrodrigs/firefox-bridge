import assert from 'node:assert/strict';
import test from 'node:test';

import defaults from '../extension/user-defaults.json' with { type: 'json' };
import { createController } from '../src/controller.ts';
import { mockBrowser } from './helpers.mjs';

const args = { tabId: 1, snapshotId: 's', ref: 'e1' };
const file = { name: 'local.txt', type: 'text/plain', data: 'YQ==' };

function fixture() {
  const { browser } = mockBrowser();
  const c = createController(browser, { defaults });
  const ui = (message) => c.ui(message);
  const state = () => ui({ action: 'state' });
  browser.scripting.executeScript = async () => [{ result: { recording: true, entries: [] } }];
  return { c, ui, state, browser };
}

test('the panel stops one recording or releases one tab while preserving the others', async () => {
  const { c, ui, state } = fixture();
  for (const tabId of [1, 2]) {
    await c.call('firefox_network', { tabId, action: 'start' });
    await c.call('firefox_console', { tabId, action: 'start' });
  }
  await c.call('firefox_console', { tabId: 1, frameId: 7, action: 'start' });
  assert.deepEqual(
    (await state()).tabs.map((t) => t.console.length),
    [2, 1],
  );
  await ui({ action: 'stop_recordings', tabId: 1, kind: 'console', frameId: 7 });
  assert.deepEqual((await state()).recordings, { console: 2, network: 2 });
  await ui({ action: 'stop_recordings', tabId: 2, kind: 'network' });
  const snapshot = await state();
  assert.ok(snapshot.tabs[0].network.expires > Date.now());
  assert.equal(snapshot.tabs[1].network, null);
  await ui({ action: 'release_tab', tabId: 1 });
  const remaining = await state();
  assert.deepEqual(
    remaining.tabs.map((t) => t.tabId),
    [2],
  );
  assert.deepEqual(remaining.recordings, { console: 1, network: 0 });
  assert.equal(remaining.tabs[0].origin, 'https://private.test');
  assert.ok(!JSON.stringify(remaining.tabs).includes('/secret'));
});

test('blocking or releasing a tab during upload is reflected before delivery and no data is exposed', async () => {
  const { c, ui, state } = fixture();
  const upload = {
    count: 1,
    async read(report) {
      report(60);
      const { tabs } = await state();
      assert.equal(tabs[0].operation, 'firefox_upload');
      assert.deepEqual(tabs[0].upload, { stage: 'transferring', count: 1, progress: 60 });
      assert.ok(!JSON.stringify(tabs).includes(file.name));
      await ui({ action: 'release_tab', tabId: 1 });
      return [file];
    },
  };
  await assert.rejects(c.call('firefox_upload', args, { upload }), { code: 'TAB_RELEASED' });
  assert.deepEqual((await state()).tabs, []);
});

test('input format checks reject mismatches before dispatch and accept MIME lists and extensions', async () => {
  for (const [accept, allowed] of [
    ['image/*', false],
    ['.pdf,.TXT', true],
    ['text/*', true],
    ['text/plain', true],
    ['', true],
  ]) {
    const { browser, c, state } = fixture();
    const sent = [];
    browser.scripting.executeScript = async ({ args: [request] }) => {
      sent.push(request.action);
      return [{ result: { accept, multiple: false, attached: [] } }];
    };
    const result = c.call('firefox_upload', args, {
      upload: { count: 1, read: async () => [file] },
    });
    if (allowed) {
      assert.equal((await result).status, 'attached');
    } else {
      await assert.rejects(result, { code: 'FILE_TYPE_MISMATCH' });
    }

    assert.equal(sent.includes('upload_files'), allowed);
    assert.equal((await state()).tabs[0].upload, null);
  }
});
