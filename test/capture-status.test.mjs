import assert from 'node:assert/strict';
import test from 'node:test';

import defaults from '../extension/user-defaults.json' with { type: 'json' };
import { createController } from '../src/controller.ts';
import { mockBrowser } from './helpers.mjs';

function setup() {
  const { browser, tabs } = mockBrowser();
  const controller = createController(browser, { defaults });
  const state = () => controller.ui({ action: 'state' });
  const stop = () => controller.ui({ action: 'stop_recordings' });
  const capture = (name, action, tabId = 1, frameId) =>
    controller.call(name, { tabId, action, ...(frameId === undefined ? {} : { frameId }) });
  const stops = [];
  browser.scripting.executeScript = async ({ args: [request] }) => {
    if (request.action === 'stop') {
      stops.push(request.sessionId);
    }
    return [{ result: { recording: true, entries: [{ level: 'warn', text: 'PRIVATE_MESSAGE' }] } }];
  };
  return { browser, tabs, controller, state, stop, capture, stops };
}

test('panel counts only live sessions and stops them without losing tab control, screenshots or uploads', async () => {
  const { browser, controller, state, stop, capture, stops } = setup();
  assert.deepEqual((await state()).recordings, { console: 0, network: 0 });
  for (const tabId of [1, 2]) {
    await capture('firefox_console', 'start', tabId);
    await capture('firefox_network', 'start', tabId);
  }
  await capture('firefox_console', 'start', 1, 4);
  browser.webRequest.onBeforeRequest.listeners[1]({
    tabId: 2,
    requestId: '1',
    url: 'https://allowed.test/PRIVATE_RESOURCE',
  });
  const upload = await controller.call('firefox_upload', { tabId: 1, snapshotId: 's', ref: 'e1' });
  browser.tabs.captureTab = async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
  const image = await controller.call('firefox_screenshot', { tabId: 1 });
  const before = await state();
  assert.deepEqual(before.recordings, { console: 3, network: 2 });
  assert.ok(!JSON.stringify(before).includes('PRIVATE_'));
  await assert.rejects(controller.call('stop_recordings', {}), /Unknown tool/);
  await stop();
  const after = await state();
  assert.deepEqual(after.recordings, { console: 0, network: 0 });
  assert.equal(new Set(stops).size, 3);
  assert.equal(after.controlledTabs, 2);
  assert.deepEqual(after.policy, before.policy);
  assert.equal(after.uploads[0].id, upload.requestId);
  await controller.call('firefox_point', {
    tabId: 1,
    screenshotId: image.screenshotId,
    action: 'click',
    x: 0,
    y: 0,
  });
  for (const name of ['firefox_console', 'firefox_network']) {
    const result = await capture(name, 'read');
    assert.equal(result.recording, false);
    assert.deepEqual(result.entries, []);
  }
});

test('the panel includes pending console restarts, cancels them on stop and excludes expired sessions', async (t) => {
  const { browser, tabs, controller, state, stop, capture } = setup();
  t.mock.timers.enable({ apis: ['Date'] });
  const details = { tabId: 1, frameId: 0, url: tabs.get(1).url, transitionType: 'reload' };
  browser.tabs.reload = () => browser.webNavigation.onBeforeNavigate.listeners[0](details);
  await capture('firefox_console', 'start');
  await controller.call('firefox_tab_action', { tabId: 1, action: 'reload' });
  assert.equal((await state()).recordings.console, 1);
  await stop();
  await Promise.all(
    browser.webNavigation.onCommitted.listeners.map((listener) => listener(details)),
  );
  assert.equal((await state()).recordings.console, 0);
  await capture('firefox_console', 'start');
  await capture('firefox_console', 'start', 2);
  await capture('firefox_network', 'start');
  await controller.call('firefox_tab_action', { tabId: 1, action: 'reload' });
  t.mock.timers.tick(15000);
  assert.deepEqual((await state()).recordings, { console: 1, network: 1 });
  t.mock.timers.tick(885000);
  assert.deepEqual((await state()).recordings, { console: 0, network: 0 });
});

test('a panel stop cancels in-flight and queued starts but allows a new explicit request', async () => {
  const { browser, state, stop, capture } = setup();
  const get = browser.tabs.get;
  browser.tabs.get = async (id) => {
    browser.tabs.get = get;
    await stop();
    return get(id);
  };
  const requests = [capture('firefox_network', 'start'), capture('firefox_console', 'start', 2)];
  for (const request of requests) {
    await assert.rejects(request, { code: 'DEBUG_SESSION_ENDED' });
  }
  assert.deepEqual((await state()).recordings, { console: 0, network: 0 });
  assert.equal((await state()).controlledTabs, 1);
  assert.equal((await capture('firefox_console', 'start')).recording, true);
});

test('a panel stop during verification prevents dispatch of a console recorder', async () => {
  const { browser, state, stop, capture } = setup();
  const get = browser.tabs.get;
  let reads = 0;
  browser.tabs.get = async (id) => {
    if (++reads === 2) {
      await stop();
    }
    return get(id);
  };
  const actions = [];
  browser.scripting.executeScript = async ({ args: [request] }) => {
    actions.push(request.action);
    return [{ result: { recording: true } }];
  };
  await assert.rejects(capture('firefox_console', 'start'), { code: 'DEBUG_SESSION_ENDED' });
  assert.ok(!actions.includes('start'));
  assert.equal((await state()).recordings.console, 0);
});
