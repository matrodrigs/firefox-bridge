import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { build } from 'esbuild';

import { createBroker } from '../src/broker.ts';
import { VERSION, PROTOCOL_VERSION } from '../src/version.ts';
import { mockBrowser } from './helpers.mjs';

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/background.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'firefox142',
});

async function startBackground(policy) {
  const mock = mockBrowser();
  if (policy) {
    mock.storage.policy = policy;
  }
  const { browser } = mock;

  const event = () => ({
    listeners: [],
    addListener(listener) {
      this.listeners.push(listener);
    },
  });

  const ports = [];
  let reconnect;
  let initialized;
  const ready = new Promise((resolve) => {
    initialized = resolve;
  });
  browser.runtime.onMessage = event();
  browser.runtime.connectNative = () => {
    const port = {
      onMessage: event(),
      onDisconnect: event(),
      messages: [],
      postMessage(message) {
        this.messages.push(message);
        if (message.type === 'hello') {
          initialized();
        }
      },
      disconnect() {
        for (const listener of this.onDisconnect.listeners) {
          listener();
        }
      },
      send(name, args, id, queuedAt = Date.now()) {
        return Promise.all(
          this.onMessage.listeners.map((listener) =>
            listener({
              type: 'task',
              task: { id, name, args, queuedAt, expiresAt: queuedAt + 45000 },
            }),
          ),
        );
      },
    };
    ports.push(port);
    return port;
  };
  browser.storage.local.remove = async () => {};

  const ui = (message) =>
    browser.runtime.onMessage.listeners[0](message, {
      id: browser.runtime.id,
      frameId: 0,
      url: browser.runtime.getURL('panel.html'),
    });

  runInNewContext(outputFiles[0].text, {
    browser,
    crypto,
    AbortController,
    URL,
    setTimeout(callback) {
      reconnect = callback;
      return 1;
    },
    clearTimeout() {
      reconnect = null;
    },
  });
  await ready;
  return {
    ...mock,
    ports,
    ui,
    reconnect() {
      assert.equal(typeof reconnect, 'function');
      const callback = reconnect;
      reconnect = null;
      callback();
    },
  };
}

test('a fresh install permits browsing, debugging and uploads without panel prompts or automatic recording', async () => {
  const { ui, ports } = await startBackground();

  const call = async (name, args = {}) => {
    await ports[0].send(name, args, name);
    const { result } = ports[0].messages.at(-1);
    assert.ok(result.ok, result.error?.message);
    return result.result;
  };

  const status = await call('firefox_status');
  assert.equal(status.enabled, true);
  assert.equal(status.defaultBrowse, 'allow');
  assert.equal(status.defaultDebug, 'allow');
  assert.equal(status.defaultUpload, 'allow');
  assert.equal(ports[0].messages[0].localUploads, true);
  for (const url of ['https://allowed.test', 'https://cdn.test', 'http://api.test:8080']) {
    const access = await call('firefox_request_access', {
      url,
      capabilities: ['read', 'interact', 'navigate', 'capture', 'debug', 'upload'],
      reason: 'Check access',
    });
    assert.equal(access.status, 'already_allowed');
    assert.equal(access.scope, 'persistent');
  }

  assert.equal((await ui({ action: 'state' })).pending.length, 0);
  for (const name of ['firefox_network', 'firefox_console']) {
    assert.equal((await call(name, { tabId: 1, action: 'read' })).recording, false);
  }
  assert.equal(
    (
      await call('firefox_request_access', {
        url: 'https://allowed.test',
        capabilities: ['download'],
        reason: 'Save a file',
      })
    ).status,
    'pending_user',
  );
});

test('upgrades preserve pauses, browsing preferences, debug exceptions and a saved debug default', async () => {
  const previous = {
    enabled: false,
    defaultBrowse: 'ask',
    rules: {
      'https://blocked.test': { read: 'block', debug: 'block' },
      'https://ask.test': { debug: 'ask' },
    },
  };
  const { ui, storage } = await startBackground(previous);
  const { policy } = await ui({ action: 'state' });
  assert.equal(policy.enabled, false);
  assert.equal(policy.defaultBrowse, 'ask');
  assert.equal(policy.defaultDebug, 'allow');
  assert.equal(policy.defaultUpload, 'allow');
  await ui({ action: 'default_debug', value: 'ask' });
  await ui({ action: 'default_upload', value: 'block' });
  assert.deepEqual(storage.policy, { ...previous, defaultDebug: 'ask', defaultUpload: 'block' });
  const restarted = await startBackground(storage.policy);
  assert.equal((await restarted.ui({ action: 'state' })).policy.defaultDebug, 'ask');
  assert.equal((await restarted.ui({ action: 'state' })).policy.defaultUpload, 'block');
});

for (const reason of ['native disconnect', 'manual reconnect']) {
  test(
    `${reason} cancels queued mutations and a new connection can read`,
    { timeout: 5000 },
    async (t) => {
      const { browser, tabs, ports, ui, reconnect } = await startBackground();
      let unblock;
      let entered;
      const began = new Promise((resolve) => {
        entered = resolve;
      });
      let reads = 0;
      browser.scripting.executeScript = async () => {
        if (++reads === 1) {
          entered();
          await new Promise((resolve) => {
            unblock = resolve;
          });
        }

        return [{ result: { text: 'Current page content' } }];
      };
      t.after(() => unblock?.());
      const first = ports[0].send('firefox_read_page', { tabId: 1 }, 'blocked-read');
      await Promise.race([
        began,
        first.then(() => {
          throw new Error('The initial read did not reach page execution.');
        }),
      ]);
      ports[0].disconnect();
      reconnect();
      const mutation = ports[1].send(
        'firefox_tab_action',
        { tabId: 1, action: 'close' },
        'queued-close',
      );
      if (reason === 'native disconnect') {
        ports[1].disconnect();
        reconnect();
      } else {
        await ui({ action: 'retry_connection' });
      }

      assert.equal(ports.length, 3);
      unblock();
      await Promise.all([first, mutation]);
      assert.ok(tabs.has(1), 'The disconnected request must not close its tab.');
      assert.equal(
        ports[0].messages.some((message) => message.type === 'result'),
        false,
      );
      assert.equal(
        ports[1].messages.some((message) => message.type === 'result'),
        false,
      );
      await ports[2].send('firefox_read_page', { tabId: 1 }, 'fresh-read');
      const results = ports[2].messages.filter((message) => message.type === 'result');
      assert.equal(results.length, 1);
      assert.equal(results[0].result.id, 'fresh-read');
      assert.equal(results[0].result.ok, true);
      assert.equal(results[0].result.result.text, 'Current page content');
      assert.equal(reads, 2);
    },
  );
}

test('panel stop and release apply to requests still waiting in the broker queue', async (t) => {
  const { ports, ui, tabs } = await startBackground();
  const port = ports[0];
  const token = 'd'.repeat(64);
  const broker = createBroker({ token, port: 0, pollTimeout: 2000 });
  const { port: number } = await broker.start();
  t.after(() => broker.close());
  const endpoint = 'http://127.0.0.1:' + number;
  const headers = {
    Authorization: 'Bearer ' + token,
    'X-Firefox-Protocol': String(PROTOCOL_VERSION),
    'X-Firefox-Version': VERSION,
    'X-Firefox-Client': '0d9ac7ca-c491-44dd-99ae-ac5176938faf',
  };
  const post = (path, body) =>
    fetch(endpoint + path, { method: 'POST', headers, body: JSON.stringify(body) });
  await post('/extension/hello', {});
  await port.send('firefox_read_page', { tabId: 1 }, 'before');
  for (const [name, args, action, code] of [
    [
      'firefox_network',
      { tabId: 1, action: 'start' },
      { action: 'stop_recordings' },
      'DEBUG_SESSION_ENDED',
    ],
    [
      'firefox_tab_action',
      { tabId: 1, action: 'close' },
      { action: 'release_tab', tabId: 1 },
      'TAB_RELEASED',
    ],
  ]) {
    const request = post('/rpc', { name, args });
    for (let attempt = 0; attempt < 100; attempt++) {
      const health = await (await fetch(endpoint + '/health', { headers })).json();
      if (health.pendingCalls === 1) {
        break;
      }
      assert.ok(attempt < 99);
    }
    await ui(action);
    const task = await (await fetch(endpoint + '/extension/poll', { headers })).json();
    await Promise.all(port.onMessage.listeners.map((fn) => fn({ type: 'task', task })));
    const result = port.messages.at(-1).result;
    await post('/extension/result', result);
    assert.equal((await (await request).json()).error.code, code);
  }
  assert.ok(tabs.has(1));
  assert.equal((await ui({ action: 'state' })).controlledTabs, 0);
  await port.send('firefox_network', { tabId: 2, action: 'start' }, 'unrelated');
  assert.equal(port.messages.at(-1).result.ok, true);
});
