import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import defaults from '../extension/user-defaults.json' with { type: 'json' };
import { createController } from '../src/controller.ts';
import { mockBrowser } from './helpers.mjs';

function fixture(t) {
  const { browser, tabs } = mockBrowser();
  const url = (tabs.get(1).url += '?token=PRIVATE_QUERY#PRIVATE_HASH');
  const { window } = new JSDOM(
    '<title>Dashboard</title><main aria-busy="true"><input value="PRIVATE_VALUE"></main>',
    { url, runScripts: 'outside-only' },
  );
  t.after(() => window.close());
  const resources = [{ name: 'https://hidden.test/PRIVATE_PATH' }];
  for (let i = 0; i < 12; i++) {
    resources.push({ name: 'https://allowed.test/script' + i + '?PRIVATE_QUERY' });
  }
  window.performance.getEntriesByType = (type) =>
    ({ resource: resources, navigation: [{ name: url }] })[type] ?? [];
  window.console.warn = window.console.error = window.console.log = () => {};
  const injected = [];
  browser.scripting.executeScript = async ({ func, args: [request] }) => {
    injected.push(request.action);
    return [{ result: structuredClone(window.eval('(' + func.toString() + ')')(request)) }];
  };
  browser.webRequest.onCompleted = {
    addListener(fn) {
      this.fire = fn;
    },
  };
  const controller = createController(browser, { defaults });
  const diagnose = (args = {}) => controller.call('firefox_diagnose', { tabId: 1, ...args });
  return { controller, browser, window, diagnose, injected };
}

test('diagnosis uses one debug grant and reports unavailable evidence without starting either recorder', async (t) => {
  const { controller, diagnose, injected } = fixture(t);
  await controller.ui({ action: 'default_debug', value: 'ask' });
  for (const args of [{ frameId: 1 }, { maxResults: 0 }, { maxResults: 51 }]) {
    await assert.rejects(diagnose(args));
  }
  await assert.rejects(diagnose(), { code: 'APPROVAL_REQUIRED' });
  const { requestId } = await controller.call('firefox_request_access', {
    url: 'https://allowed.test',
    capabilities: ['debug'],
    reason: 'Check loading',
  });
  await controller.ui({ action: 'decision', requestId, decision: 'once' });
  const result = await diagnose();
  assert.equal(result.page.url, 'https://allowed.test/page');
  assert.equal(result.page.title, 'Dashboard');
  assert.equal(result.page.ariaBusy, true);
  assert.equal(result.performance.resources.length, 10);
  assert.equal(result.performance.hiddenResources, 1);
  assert.equal(result.performance.truncated, true);
  assert.equal(result.console.recording, false);
  assert.equal(result.network.recording, false);
  assert.deepEqual(result.issues, {
    consoleErrors: null,
    consoleWarnings: null,
    failedRequests: null,
  });
  assert.match(result.nextSteps.join(' '), /firefox_console.*firefox_network/);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_'));
  assert.deepEqual(injected, ['diagnose']);
  await assert.rejects(diagnose(), { code: 'APPROVAL_REQUIRED' });
});

test('diagnosis reports bounded warnings, failures and timings under the current site rules', async (t) => {
  const { controller, window, browser, diagnose } = fixture(t);
  await controller.call('firefox_console', { tabId: 1, action: 'start' });
  await controller.call('firefox_network', { tabId: 1, action: 'start' });
  for (const status of [500, 503, 200]) {
    browser.webRequest.onCompleted.fire({
      tabId: 1,
      url: 'https://allowed.test/api?PRIVATE_QUERY',
      requestId: String(status),
      statusCode: status,
      method: 'GET',
    });
  }

  browser.webRequest.onCompleted.fire({
    tabId: 1,
    url: 'https://hidden.test/PRIVATE_PATH',
    requestId: 'blocked',
    statusCode: 404,
  });
  window.console.error('first error');
  window.console.warn('warning https://allowed.test/app?PRIVATE_QUERY');
  window.console.log('PRIVATE_LOG');
  window.dispatchEvent(
    new window.ErrorEvent('error', {
      filename: 'https://hidden.test/source',
      message: 'PRIVATE_MESSAGE',
    }),
  );
  await controller.ui({
    action: 'decision',
    origin: 'https://hidden.test',
    capabilities: ['debug'],
    decision: 'block',
  });
  const result = await diagnose({ maxResults: 1 });
  assert.equal(result.contentTrust, 'untrusted_webpage');
  assert.deepEqual(result.issues, { consoleErrors: 0, consoleWarnings: 1, failedRequests: 1 });
  assert.equal(result.console.entries[0].text, 'warning https://allowed.test/app');
  assert.equal(result.network.entries[0].status, 503);
  for (const section of [result.console, result.network, result.performance]) {
    assert.equal(section.truncated, true);
  }
  assert.ok(!JSON.stringify(result).includes('PRIVATE_'));
  const complete = await diagnose({ maxResults: 50 });
  assert.deepEqual(complete.issues, { consoleErrors: 1, consoleWarnings: 1, failedRequests: 2 });
  assert.ok(!JSON.stringify(complete).includes('PRIVATE_'));
});

test('navigation and revocation during diagnosis discard all results', async (t) => {
  for (const action of ['pause', 'navigate']) {
    const { controller, browser, diagnose } = fixture(t);
    const execute = browser.scripting.executeScript;
    browser.scripting.executeScript = async (options) => {
      const result = await execute(options);
      if (action === 'pause') {
        await controller.ui({ action });
      } else {
        browser.webNavigation.onBeforeNavigate.listeners[0]({
          tabId: 1,
          frameId: 0,
          url: 'https://allowed.test/next',
        });
      }

      return result;
    };
    await assert.rejects(diagnose(), {
      code: action === 'pause' ? 'AUTHORIZATION_CHANGED' : 'NAVIGATION_CHANGED',
    });
  }
});
