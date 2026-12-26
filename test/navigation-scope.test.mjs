import assert from 'node:assert/strict';
import test from 'node:test';

import defaults from '../extension/user-defaults.json' with { type: 'json' };
import { createController } from '../src/controller.ts';
import { mockBrowser } from './helpers.mjs';

const input = { tabId: 1, snapshotId: 's', ref: 'e1' };
const files = [{ name: 'sample.txt', data: 'YQ==', type: 'text/plain' }];

function setup() {
  const { browser, tabs } = mockBrowser();
  browser.webRequest.onBeforeRedirect = {
    listeners: [],
    addListener(fn) {
      this.listeners.push(fn);
    },
  };
  const controller = createController(browser, { defaults });

  const navigate = (frameId) =>
    browser.webNavigation.onBeforeNavigate.listeners[0]({
      tabId: 1,
      frameId,
      url: tabs.get(1).url,
    });

  browser.webNavigation.getFrame = async ({ frameId }) => ({
    frameId,
    parentFrameId: frameId === 9 ? 4 : 0,
    url: tabs.get(1).url,
  });
  browser.scripting.executeScript = async ({ args: [request] }) => [
    {
      result:
        request.action === 'upload_files'
          ? { attached: [{ name: 'sample.txt', type: 'text/plain' }] }
          : { multiple: false },
    },
  ];
  return { controller, tabs, browser, navigate };
}

test('only the input frame, its ancestors and the top document interrupt file transfer', async () => {
  for (const changed of [3, 9, 4, 0]) {
    const { controller, navigate } = setup();
    const upload = {
      count: 1,
      async read() {
        navigate(changed);
        return files;
      },
    };
    const result = controller.call('firefox_upload', { ...input, frameId: 9 }, { upload });
    if (changed === 3) {
      assert.equal((await result).status, 'attached');
    } else {
      await assert.rejects(result, { code: 'NAVIGATION_CHANGED' });
    }
  }
});

test('an unrelated iframe does not dismiss a pending picker or invalidate its destination', async () => {
  const { controller, navigate } = setup();
  const { requestId } = await controller.call('firefox_upload', input);
  navigate(7);
  assert.equal((await controller.ui({ action: 'state' })).uploads.length, 1);
  await controller.ui({ action: 'upload_files', requestId, files });
  assert.equal((await controller.call('firefox_upload_status', { requestId })).status, 'attached');
});

test('live site decisions reject stale tab IDs and origins even if the sidebar is behind', async () => {
  const { controller, browser, tabs } = setup();
  browser.tabs.query = async () => [tabs.get(2)];
  const decision = {
    action: 'decision',
    currentTabId: 1,
    origin: 'https://allowed.test',
    capabilities: ['read'],
    decision: 'block',
  };
  await assert.rejects(controller.ui(decision), { code: 'CURRENT_SITE_CHANGED' });
  await assert.rejects(controller.ui({ ...decision, currentTabId: 2 }), {
    code: 'CURRENT_SITE_CHANGED',
  });
  assert.deepEqual(controller.policy.rules, {});
  const state = await controller.ui({ action: 'state' });
  await controller.ui({
    ...decision,
    currentTabId: state.currentTabId,
    origin: state.currentOrigin,
  });
  assert.equal(controller.policy.rules['https://private.test'].read, 'block');
});

test('only a matching authorized server redirect can finish a cross-origin navigation', async () => {
  for (const variant of ['allowed', 'unexpected', 'blocked', 'revoked', 'wrong-request']) {
    const { controller, browser, tabs, navigate } = setup();
    const source = 'https://allowed.test/go';
    const dest = 'https://destination.test/final';

    const block = () =>
      controller.ui({
        action: 'decision',
        origin: dest,
        capabilities: ['navigate'],
        decision: 'block',
      });

    if (variant === 'blocked') {
      await block();
    }
    browser.tabs.update = async () => {
      navigate(0);
      const main = { tabId: 1, type: 'main_frame', requestId: 'a', url: source };
      controller.gateRequest(main);
      if (variant !== 'unexpected') {
        for (const fn of browser.webRequest.onBeforeRedirect.listeners) {
          fn({ ...main, redirectUrl: dest });
        }
      }

      const result = controller.gateRequest({
        ...main,
        requestId: variant === 'wrong-request' ? 'b' : 'a',
        url: dest,
      });
      assert.equal(!!result.cancel, variant === 'blocked');
      if (variant === 'revoked') {
        await block();
      }
      for (const fn of browser.webNavigation.onCommitted.listeners) {
        await fn({ tabId: 1, frameId: 0, url: dest });
      }
      tabs.get(1).url = dest;
    };
    const result = controller.call('firefox_navigate', { tabId: 1, url: source });
    if (variant === 'allowed') {
      assert.equal((await result).url, dest);
    } else {
      await assert.rejects(result, {
        code: variant === 'revoked' ? 'AUTHORIZATION_CHANGED' : 'NAVIGATION_CHANGED',
      });
    }
  }
});

test('release during source lookup does not reclaim or navigate the tab', async () => {
  const { controller, browser, tabs } = setup();
  await controller.call('firefox_read_page', { tabId: 1 });
  const original = browser.tabs.get;
  let calls = 0;
  browser.tabs.get = async (id) => {
    if (!calls++) {
      await controller.ui({ action: 'release_tab', tabId: id });
    }
    return original(id);
  };
  await assert.rejects(
    controller.call('firefox_navigate', { tabId: 1, url: 'https://allowed.test/new' }),
    { code: 'TAB_RELEASED' },
  );
  assert.equal(controller.managed.size, 0);
  assert.equal(tabs.get(1).url, 'https://allowed.test/page');
});

test('an unrelated same-origin commit cannot complete a requested navigation', async () => {
  const { controller, browser, tabs } = setup();
  browser.tabs.update = async () => {
    const url = 'https://allowed.test/unrelated';
    tabs.get(1).url = url;
    for (const fn of browser.webNavigation.onCommitted.listeners) {
      await fn({ tabId: 1, frameId: 0, url });
    }
  };
  await assert.rejects(
    controller.call('firefox_navigate', { tabId: 1, url: 'https://allowed.test/intended' }),
    { code: 'NAVIGATION_CHANGED' },
  );
});

test('a redirected commit ends network capture and consumes its temporary destination access', async () => {
  const { controller, browser, tabs } = setup();
  const from = 'https://allowed.test/from';
  const url = 'https://destination.test/once';
  await controller.ui({
    action: 'decision',
    origin: url,
    capabilities: ['navigate'],
    decision: 'ask',
  });
  controller.policy.grantOnce(url, ['navigate']);
  await controller.call('firefox_network', { tabId: 1, action: 'start' });
  const request = { tabId: 1, type: 'main_frame', requestId: 'origin', url: from };
  browser.tabs.update = async () => {
    controller.gateRequest(request);
    for (const fn of browser.webRequest.onBeforeRedirect.listeners) {
      fn({ ...request, redirectUrl: url });
    }
    assert.deepEqual(controller.gateRequest({ ...request, url }), {});
    tabs.get(1).url = url;
    for (const fn of browser.webNavigation.onCommitted.listeners) {
      await fn({ tabId: 1, frameId: 0, url });
    }
  };
  assert.equal((await controller.call('firefox_navigate', { tabId: 1, url: from })).url, url);
  assert.equal((await controller.ui({ action: 'state' })).recordings.network, 0);
  assert.deepEqual(controller.gateRequest({ ...request, url, requestId: 'another' }), {
    cancel: true,
  });
});

test('a route round trip invalidates old page references but not control of the tab', async () => {
  const { browser } = mockBrowser();
  const callbacks = [];
  browser.webNavigation.onHistoryStateUpdated = { addListener: (fn) => callbacks.push(fn) };
  const controller = createController(browser, { defaults });
  browser.scripting.executeScript = async ({ args: [request] }) => [
    { result: { key: request.controlId } },
  ];
  const before = await controller.call('firefox_read_page', { tabId: 1 });
  const control = controller.managed.get(1);
  for (const url of ['https://allowed.test/another', 'https://allowed.test/page']) {
    for (const fn of callbacks) {
      fn({ tabId: 1, frameId: 0, url });
    }
  }
  const after = await controller.call('firefox_read_page', { tabId: 1 });
  assert.notEqual(before.key, after.key);
  assert.equal(controller.managed.get(1), control);
});

test('a failed audit write preserves the outcome of a delivered action', async () => {
  const { browser, controller } = setup();
  browser.storage.local.set = async () => {
    throw new Error('Storage unavailable');
  };
  assert.deepEqual(await controller.call('firefox_tab_action', { tabId: 1, action: 'close' }), {
    closed: true,
  });
  browser.scripting.executeScript = async () => {
    throw new Error('Document closed');
  };
  await assert.rejects(controller.call('firefox_click', { ...input, tabId: 2 }), {
    code: 'ACTION_OUTCOME_UNCERTAIN',
  });
});
