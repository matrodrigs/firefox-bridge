import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import defaults from '../extension/user-defaults.json' with { type: 'json' };
import { consoleOperation } from '../src/console-page.ts';
import { createController } from '../src/controller.ts';
import { debugPageOperation } from '../src/debug-page.ts';
import { pageOperation } from '../src/page-operation.ts';
import { mockBrowser } from './helpers.mjs';

async function setup() {
  const mock = mockBrowser();

  const event = () => ({
    listeners: [],
    addListener(fn) {
      this.listeners.push(fn);
    },
  });

  for (const name of ['onCompleted', 'onErrorOccurred', 'onBeforeRedirect']) {
    mock.browser.webRequest[name] = event();
  }
  for (const name of ['onHistoryStateUpdated', 'onReferenceFragmentUpdated']) {
    mock.browser.webNavigation[name] = event();
  }
  const c = createController(mock.browser, { defaults: { defaultBrowse: 'allow' } });
  await c.ready;
  await c.ui({ action: 'resume' });
  return { ...mock, c };
}

async function grant(c, origin = 'https://allowed.test') {
  await c.ui({ action: 'decision', origin, capabilities: ['debug'], decision: 'allow' });
}

function consolePage() {
  const dom = new JSDOM('<!doctype html><body></body>', {
    url: 'https://allowed.test/page',
    runScripts: 'outside-only',
  });
  const calls = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    dom.window.console[level] = (...args) => calls.push({ level, args });
  }

  const run = (args) =>
    dom.window.eval(`(${consoleOperation.toString()})`)({
      expectedUrl: dom.window.location.href,
      sessionId: 'session',
      ...args,
    });

  return { dom, calls, run };
}

test('console preserves original behavior and bounds data without invoking object getters', () => {
  const { dom, calls, run } = consolePage();
  const original = dom.window.console.warn;
  let getterCalls = 0;
  const payload = {
    get token() {
      getterCalls++;
      return 'SECRET';
    },
  };
  run({ action: 'start' });
  dom.window.console.warn('example', payload);
  const read = run({ action: 'read' });
  assert.equal(read.entries[0].text, 'example [object]');
  assert.equal(getterCalls, 0);
  assert.equal(calls.length, 1);
  for (let i = 0; i < 205; i++) {
    dom.window.console.log('x'.repeat(5000));
  }
  const bounded = run({ action: 'read', maxResults: 200 });
  assert.equal(bounded.entries.length, 200);
  assert.equal(bounded.dropped, 6);
  assert.equal(bounded.entries[0].text.length, 2000);
  run({ action: 'stop' });
  assert.equal(dom.window.console.warn, original);
  assert.equal(dom.window.__firefoxBridgeConsole, undefined);
  dom.window.close();
});

test('console records future errors, filters levels, clears and restores hooks on expiry', () => {
  const { dom, run } = consolePage();
  const original = dom.window.console.log;
  run({ action: 'start' });
  dom.window.dispatchEvent(
    new dom.window.ErrorEvent('error', {
      message: 'Fixture failure',
      filename: 'https://allowed.test/app.js?token=SECRET',
      lineno: 7,
      colno: 2,
    }),
  );
  dom.window.console.log('message');
  const result = run({ action: 'read', levels: ['exception'] });
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].source, 'https://allowed.test/app.js');
  assert.equal(run({ action: 'clear' }).entries.length, 0);
  dom.window.Date.now = () => Date.now() + 900001;
  assert.equal(run({ action: 'read' }).recording, false);
  assert.equal(dom.window.console.log, original);
  dom.window.close();
});

test('stopping console leaves a site replacement hook intact', () => {
  const { dom, run } = consolePage();
  run({ action: 'start' });
  const replacement = () => {};
  dom.window.console.warn = replacement;
  run({ action: 'stop' });
  assert.equal(dom.window.console.warn, replacement);
  dom.window.close();
});

test('console cleanup survives same-document URL changes and only stops its own session', () => {
  const { dom, run } = consolePage();
  const original = dom.window.console.warn;
  const expectedUrl = dom.window.location.href;
  run({ action: 'start' });
  dom.window.console.warn('discard this message');
  const state = dom.window.__firefoxBridgeConsole;
  dom.window.history.pushState({}, '', '/changed#fragment');
  run({ action: 'stop', expectedUrl, sessionId: 'different-session' });
  assert.equal(dom.window.__firefoxBridgeConsole, state);
  assert.equal(state.entries.length, 1);
  run({ action: 'stop', expectedUrl });
  assert.equal(dom.window.console.warn, original);
  assert.equal(dom.window.__firefoxBridgeConsole, undefined);
  assert.equal(state.entries.length, 0);
  dom.window.dispatchEvent(new dom.window.ErrorEvent('error', { message: 'after cleanup' }));
  assert.equal(state.entries.length, 0);
  dom.window.close();
});

test('history and fragment changes preserve the same recorder and its deadline until pagehide', async (t) => {
  const { c, browser, tabs } = await setup();
  const { dom, run } = consolePage();
  t.after(() => dom.window.close());
  await grant(c);
  browser.scripting.executeScript = async (options) => [
    { documentId: 'same', result: run(options.args[0]) },
  ];
  const capture = (action) => c.call('firefox_console', { tabId: 1, action });
  const { expires } = await capture('start');
  dom.window.console.warn('before');
  dom.window.history.pushState({}, '', '/route?test=1');
  tabs.get(1).url = dom.window.location.href;
  dom.window.console.warn('after');
  const result = await capture('read');
  assert.equal(result.expires, expires);
  assert.deepEqual(
    Array.from(result.entries, (entry) => entry.text),
    ['before', 'after'],
  );
  dom.window.location.hash = 'fragment';
  tabs.get(1).url = dom.window.location.href;
  assert.equal((await capture('clear')).entries.length, 0);
  dom.window.console.warn('new');
  assert.equal((await capture('read')).entries[0].sequence, 3);
  dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide', { persisted: true }));
  assert.equal(dom.window.__firefoxBridgeConsole, undefined);
  assert.equal((await capture('read')).recording, false);
});

test('a route change during a console read discards that result but keeps the authorized recorder', async (t) => {
  const { c, browser, tabs } = await setup();
  const { dom, run } = consolePage();
  t.after(() => dom.window.close());
  await grant(c);
  const capture = (action) => c.call('firefox_console', { tabId: 1, action });
  browser.scripting.executeScript = async ({ args: [request] }) => {
    const result = run(request);
    if (request.action === 'read' && !dom.window.location.hash) {
      dom.window.location.hash = 'route';
      tabs.get(1).url = dom.window.location.href;
      browser.webNavigation.onReferenceFragmentUpdated.listeners[0]({
        tabId: 1,
        frameId: 0,
        url: tabs.get(1).url,
      });
    }

    return [{ result }];
  };
  await capture('start');
  dom.window.console.warn('before');
  await assert.rejects(capture('read'), { code: 'NAVIGATION_CHANGED' });
  dom.window.console.warn('after');
  assert.deepEqual(
    Array.from((await capture('read')).entries, (item) => item.text),
    ['before', 'after'],
  );
});

test('console reads reject a different browser document even if its origin and claimed session match', async () => {
  const { c, browser, tabs } = await setup();
  await grant(c);
  let documentId = 'first';
  browser.scripting.executeScript = async () => [
    { documentId, result: { recording: true, entries: [{ level: 'log', text: 'unverified' }] } },
  ];
  const capture = (action) => c.call('firefox_console', { tabId: 1, action });
  await capture('start');
  documentId = 'replacement';
  tabs.get(1).url += '#changed';
  await assert.rejects(capture('read'), { code: 'DEBUG_SESSION_ENDED' });
  assert.equal((await capture('read')).recording, false);
});

test('revocation removes live page instrumentation after a same-document URL change', async () => {
  const { c, browser, tabs } = await setup();
  const { dom, run } = consolePage();
  const original = dom.window.console.log;
  await grant(c);
  browser.scripting.executeScript = async (options) => [{ result: run(options.args[0]) }];
  await c.call('firefox_console', { tabId: 1, action: 'start' });
  dom.window.console.log('recorded before revocation');
  const state = dom.window.__firefoxBridgeConsole;
  dom.window.history.pushState({}, '', '/page#changed');
  tabs.get(1).url = dom.window.location.href;
  await c.ui({ action: 'revoke', origin: 'https://allowed.test' });
  assert.equal(dom.window.console.log, original);
  assert.equal(dom.window.__firefoxBridgeConsole, undefined);
  assert.equal(state.entries.length, 0);
  dom.window.close();
});

test('recording injected after pause or release is immediately cleaned up', async () => {
  for (const action of ['pause', 'release_all']) {
    const { c, browser } = await setup();
    const { dom, run } = consolePage();
    const original = dom.window.console.log;
    await grant(c);
    let lateState;
    browser.scripting.executeScript = async (options) => {
      const request = options.args[0];
      if (request.action === 'start') {
        await c.ui({ action });
      }
      const result = run(request);
      if (request.action === 'start') {
        lateState = dom.window.__firefoxBridgeConsole;
      }
      return [{ result }];
    };
    await assert.rejects(c.call('firefox_console', { tabId: 1, action: 'start' }), {
      code: action === 'pause' ? 'AUTHORIZATION_CHANGED' : 'DEBUG_SESSION_ENDED',
    });
    assert.ok(lateState);
    assert.equal(lateState.entries.length, 0);
    assert.equal(dom.window.__firefoxBridgeConsole, undefined);
    assert.equal(dom.window.console.log, original);
    dom.window.close();
  }
});

test('debug access is separate and continuous recording rejects one-operation grants', async () => {
  const { c } = await setup();
  for (const [name, args] of [
    ['firefox_console', { action: 'start' }],
    ['firefox_inspect', { selector: 'button' }],
    ['firefox_performance', {}],
  ]) {
    await assert.rejects(c.call(name, { tabId: 1, ...args }), { code: 'APPROVAL_REQUIRED' });
  }

  await c.ui({
    action: 'decision',
    origin: 'https://allowed.test',
    capabilities: ['debug'],
    decision: 'once',
  });
  await assert.rejects(c.call('firefox_console', { tabId: 1, action: 'start' }), {
    code: 'PERSISTENT_DEBUG_REQUIRED',
  });
  await assert.rejects(c.call('firefox_network', { tabId: 1, action: 'start' }), {
    code: 'PERSISTENT_DEBUG_REQUIRED',
  });
  assert.ok(await c.call('firefox_inspect', { tabId: 1, selector: 'button' }));
  await assert.rejects(c.call('firefox_inspect', { tabId: 1, selector: 'button' }), {
    code: 'APPROVAL_REQUIRED',
  });
});

test('denied frame recording preserves one-operation grants on both origins', async () => {
  for (const [read, debug] of [
    ['once', 'allow'],
    ['allow', 'once'],
    ['once', 'once'],
  ]) {
    const { c } = await setup();
    const frame = { tabId: 1, frameId: 5 };
    const top = { action: 'decision', origin: 'https://allowed.test', capabilities: ['read'] };
    await c.ui({ ...top, decision: 'ask' });
    await c.ui({ ...top, decision: read });
    await c.ui({
      action: 'decision',
      origin: 'https://private.test',
      capabilities: ['debug'],
      decision: debug,
    });
    await assert.rejects(c.call('firefox_console', { ...frame, action: 'start' }), {
      code: 'PERSISTENT_DEBUG_REQUIRED',
    });
    assert.equal((await c.call('firefox_status', {})).controlledTabs, 0);
    assert.ok(await c.call('firefox_inspect', { ...frame, selector: 'button' }));
    await assert.rejects(c.call('firefox_inspect', { ...frame, selector: 'button' }), {
      code: 'APPROVAL_REQUIRED',
    });
  }
});

test('console reports resource failures, strips URL queries and respects external debug blocks', async (t) => {
  const { c, browser } = await setup();
  const { dom, run } = consolePage();
  t.after(() => dom.window.close());
  await grant(c);
  await grant(c, 'https://cdn.test');
  browser.scripting.executeScript = async (options) => [{ result: run(options.args[0]) }];
  const capture = (action) => c.call('firefox_console', { tabId: 1, action });
  await capture('start');
  const src = 'https://cdn.test/media.js?token=PRIVATE_QUERY#fragment';
  const script = dom.window.document.createElement('script');
  script.src = src;
  dom.window.document.body.append(script);
  script.dispatchEvent(new dom.window.Event('error'));
  dom.window.dispatchEvent(
    new dom.window.ErrorEvent('error', {
      message: 'Missing export in "' + src + '"',
      filename: src,
    }),
  );
  const { entries } = await capture('read');
  assert.deepEqual(
    Array.from(entries, (item) => item.level),
    ['error', 'exception'],
  );
  assert.equal(entries[0].source, 'https://cdn.test/media.js');
  assert.equal(entries[1].text, 'Missing export in "https://cdn.test/media.js"');
  assert.ok(!JSON.stringify(entries).includes('PRIVATE_QUERY'));
  await c.ui({
    action: 'decision',
    origin: 'https://cdn.test',
    capabilities: ['debug'],
    decision: 'block',
  });
  assert.equal((await capture('read')).entries.length, 0);
  await capture('stop');
});

test('exception and rejection recording never reads an application stack getter', (t) => {
  const { dom, run } = consolePage();
  t.after(() => dom.window.close());
  let calls = 0;
  const getter = {
    get() {
      calls++;
      return 'PRIVATE_STACK';
    },
  };
  Object.defineProperty(dom.window.Error.prototype, 'stack', getter);
  run({ action: 'start' });
  const error = new dom.window.Error('fixture');
  Object.defineProperty(error, 'stack', getter);
  const exception = new dom.window.ErrorEvent('error', { message: 'failure', error });
  Object.defineProperty(exception, 'error', getter);
  dom.window.dispatchEvent(exception);
  for (const reason of [error, Object.defineProperty({}, 'stack', getter)]) {
    dom.window.dispatchEvent(Object.assign(new dom.window.Event('unhandledrejection'), { reason }));
  }
  const { entries } = run({ action: 'read' });
  assert.equal(entries.length, 3);
  assert.equal(calls, 0);
  assert.ok(entries.every((entry) => !entry.stack));
});

test('console bounds Firefox stack frames and filters each URL at read time', async () => {
  const { c, browser, storage } = await setup();
  await grant(c);
  await grant(c, 'https://cdn.test');
  const stack = [
    'fail@https://allowed.test/app.js?token=PRIVATE_QUERY#fragment:12:3',
    'load@https://cdn.test/script.js:1:2',
    'other@file:///private.js:9:1',
  ].join('\n');
  const entries = [
    { level: 'exception', stack },
    { level: 'rejection', stack: 'caller@https://allowed.test/app.js:12:3\n'.repeat(100) },
    { level: 'rejection', stack: 'caller@https://allowed.test/' + 'x'.repeat(2000) + ':1:2' },
    { level: 'warn', stack },
  ];
  browser.scripting.executeScript = async () => [{ result: { recording: true, entries } }];
  const capture = (action) => c.call('firefox_console', { tabId: 1, action });
  const result = await capture('start');
  assert.equal(
    result.entries[0].stack,
    'fail@https://allowed.test/app.js:12:3\nload@https://cdn.test/script.js:1:2',
  );
  assert.equal(result.entries[1].stack.split('\n').length, 8);
  assert.ok((result.entries[2].stack?.length ?? 0) <= 1000);
  assert.equal(result.entries[3].stack, undefined);
  await c.ui({
    action: 'decision',
    origin: 'https://cdn.test',
    capabilities: ['debug'],
    decision: 'block',
  });
  assert.equal((await capture('read')).entries[0].stack, 'fail@https://allowed.test/app.js:12:3');
  assert.ok(!JSON.stringify(storage.audit).includes('app.js'));
});

test('console uses MAIN without a remote API and bounds tampered page results', async () => {
  const { c, browser, storage } = await setup();
  await grant(c);
  browser.scripting.executeScript = async (options) => {
    assert.equal(options.world, 'MAIN');
    assert.equal(options.func, consoleOperation);
    assert.deepEqual(options.target.frameIds, [0]);
    return [
      {
        result: {
          recording: true,
          dropped: -10,
          entries: [
            { level: 'warn', text: 'CONFIDENTIAL'.repeat(1000), time: Infinity },
            { level: 'unknown', text: 'bad' },
          ],
        },
      },
    ];
  };
  const result = await c.call('firefox_console', { tabId: 1, action: 'start' });
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].text.length, 2000);
  assert.equal(result.entries[0].time, null);
  assert.equal(result.dropped, 0);
  assert.equal(result.contentTrust, 'untrusted_webpage');
  assert.ok(!JSON.stringify(storage.audit).includes('CONFIDENTIAL'));
});

test('revocation during a debug query discards the result and stops recording', async () => {
  const { c, browser } = await setup();
  await grant(c);
  let stops = 0;
  browser.scripting.executeScript = async (options) => {
    if (options.args[0].action === 'stop') {
      stops++;
      return [{ result: { recording: false } }];
    }
    await c.ui({ action: 'pause' });
    return [{ result: { recording: true, entries: [{ level: 'log', text: 'must not escape' }] } }];
  };
  await assert.rejects(c.call('firefox_console', { tabId: 1, action: 'start' }), {
    code: 'AUTHORIZATION_CHANGED',
  });
  assert.ok(stops > 0);
  assert.equal((await c.call('firefox_console', { tabId: 1, action: 'stop' })).recording, false);
});

test('console stops on tab release and navigation, including the same URL', async () => {
  const { c, browser, tabs } = await setup();
  await grant(c);
  const calls = [];
  browser.scripting.executeScript = async (options) => {
    calls.push(options.args[0].action);
    return [{ result: { recording: true, entries: [] } }];
  };
  await c.call('firefox_console', { tabId: 1, action: 'start' });
  browser.webNavigation.onBeforeNavigate.listeners[0]({
    tabId: 1,
    frameId: 0,
    url: tabs.get(1).url,
  });
  assert.equal((await c.call('firefox_console', { tabId: 1, action: 'read' })).recording, false);
  await c.call('firefox_console', { tabId: 1, action: 'start' });
  await c.call('firefox_release_tab', { tabId: 1 });
  assert.equal((await c.call('firefox_console', { tabId: 1, action: 'read' })).recording, false);
  assert.equal(calls.filter((x) => x === 'stop').length, 2);
});

async function reloadFixture() {
  const { browser, tabs } = mockBrowser();
  const c = createController(browser, { defaults });
  const details = { tabId: 1, frameId: 0, url: tabs.get(1).url, transitionType: 'reload' };
  const calls = [];
  browser.scripting.executeScript = async (options) => {
    calls.push(options);
    return [{ result: { recording: options.args[0].action !== 'stop', entries: [] } }];
  };
  const navigate = () => browser.webNavigation.onBeforeNavigate.listeners[0](details);
  const commit = (overrides) =>
    Promise.all(
      browser.webNavigation.onCommitted.listeners.map((listener) =>
        listener({ ...details, ...overrides }),
      ),
    );
  browser.tabs.reload = navigate;
  const capture = (action) => c.call('firefox_console', { tabId: 1, action });
  const reload = () => c.call('firefox_tab_action', { tabId: 1, action: 'reload' });
  return { c, browser, calls, navigate, commit, capture, reload };
}

test('only a bridge reload of the same URL re-arms an active top console without extending its deadline', async () => {
  const { calls, commit, capture, reload } = await reloadFixture();
  await reload();
  await commit();
  assert.equal(calls.length, 0);
  const { expires } = await capture('start');
  await reload();
  await commit({ frameId: 1 });
  await commit({ tabId: 2 });
  await commit();
  await commit();
  assert.deepEqual(
    calls.map((x) => x.args[0].action),
    ['start', 'stop', 'start'],
  );
  const fresh = calls.at(-1);
  assert.equal(fresh.injectImmediately, true);
  assert.notEqual(fresh.args[0].sessionId, calls[0].args[0].sessionId);
  assert.equal(fresh.args[0].expires, expires);
  assert.equal((await capture('read')).expires, expires);
});

test('revocation, release, stop, or another navigation cancels console restart', async () => {
  for (const change of ['block', 'release_all', 'stop', 'navigation', 'redirect', 'link']) {
    const { c, calls, navigate, commit, capture, reload } = await reloadFixture();
    await capture('start');
    await reload();
    if (change === 'block') {
      await c.ui({
        action: 'decision',
        origin: 'https://allowed.test',
        capabilities: ['debug'],
        decision: 'block',
      });
    }

    if (change === 'release_all') {
      await c.ui({ action: 'release_all' });
    }
    if (change === 'stop') {
      await capture('stop');
    }
    if (change === 'navigation') {
      navigate();
    }
    await commit(
      change === 'redirect'
        ? { url: 'https://different.test' }
        : change === 'link'
          ? { transitionType: 'link' }
          : {},
    );
    assert.equal(calls.filter((x) => x.args[0].action === 'start').length, 1, change);
  }
});

test('reads never report stale logs or cancel an in-flight console restart', async () => {
  const { c, browser, navigate, commit, capture, reload } = await reloadFixture();
  await capture('start');
  browser.tabs.reload = async () => {};
  await reload();
  assert.equal((await capture('read')).pendingReload, true);
  navigate();
  await c.ui({
    action: 'decision',
    origin: 'https://other.test',
    capabilities: ['debug'],
    decision: 'block',
  });
  assert.equal((await capture('read')).pendingReload, true);
  const { promise, resolve } = Promise.withResolvers();
  const execute = browser.scripting.executeScript;
  browser.scripting.executeScript = (options) =>
    options.injectImmediately ? promise : execute(options);
  const starting = commit();
  assert.equal((await capture('read')).pendingReload, true);
  resolve([{ result: { recording: true } }]);
  await starting;
  assert.equal((await capture('read')).recording, true);
});

test('late console installation after a panel pause is removed and cannot resume', async () => {
  const { c, browser, commit, capture, reload } = await reloadFixture();
  await capture('start');
  await reload();
  const { dom, run } = consolePage();
  browser.scripting.executeScript = async (options) => {
    if (options.injectImmediately) {
      await c.ui({ action: 'pause' });
    }
    return [{ result: run(options.args[0]) }];
  };
  await commit();
  assert.equal(dom.window.__firefoxBridgeConsole, undefined);
  await c.ui({ action: 'resume' });
  assert.equal((await capture('read')).recording, false);
  dom.window.close();
});

test('an abandoned reload frees its session slot when the commit deadline expires', async (t) => {
  const { c, capture, reload } = await reloadFixture();
  t.mock.timers.enable({ apis: ['Date'] });
  await capture('start');
  await reload();
  const startFrame = (frameId) => c.call('firefox_console', { tabId: 1, frameId, action: 'start' });
  for (let i = 1; i < 20; i++) {
    await startFrame(i);
  }
  await assert.rejects(startFrame(20), { code: 'TOO_MANY_SESSIONS' });
  t.mock.timers.tick(15001);
  assert.ok((await startFrame(20)).recording);
  assert.equal((await capture('read')).recording, false);
});

test('CSS inspection requires a unique match, omits sensitive values and traverses open shadow roots', () => {
  const dom = new JSDOM(
    '<!doctype html><input id="secret" type="password" value="SECRET"><button>First</button><button>Second</button><div id="host"></div>',
    { url: 'https://allowed.test/page', runScripts: 'outside-only' },
  );
  const shadow = dom.window.document.querySelector('#host').attachShadow({ mode: 'open' });
  shadow.innerHTML = '<button id="inside" aria-labelledby="missing">Shadow</button>';

  const run = (args) =>
    dom.window.eval(`(${debugPageOperation.toString()})`)({
      expectedUrl: dom.window.location.href,
      action: 'inspect',
      ...args,
    });

  const secret = run({ selector: '#secret' });
  assert.equal(secret.sensitive, true);
  assert.ok(!JSON.stringify(secret).includes('SECRET'));
  assert.throws(() => run({ selector: 'button' }), /Ambiguous/);
  assert.ok(run({ selector: '#inside' }).accessibility.issues.includes('missing_label_reference'));
  dom.window.close();
});

test('inspection checks current references and signature changes', () => {
  const dom = new JSDOM('<button id="button">Send</button>', {
    url: 'https://allowed.test/page',
    runScripts: 'outside-only',
  });
  const element = dom.window.document.querySelector('button');
  dom.window.__firefoxBridgeDocument = {
    snapshotId: 'current',
    snapshotUrl: dom.window.location.href,
    refs: new Map([['e1', { element, signature: 'Send' }]]),
    signature: (node) => node.textContent,
  };

  const run = (args) =>
    dom.window.eval(`(${debugPageOperation.toString()})`)({
      expectedUrl: dom.window.location.href,
      action: 'inspect',
      ref: 'e1',
      ...args,
    });

  assert.throws(() => run({ snapshotId: 'old' }), /expired/);
  assert.equal(run({ snapshotId: 'current' }).tag, 'button');
  element.textContent = 'Delete';
  assert.throws(() => run({ snapshotId: 'current' }), /changed/);
  dom.window.close();
});

test('inspection requires a fresh reference after a history or fragment change', (t) => {
  const dom = new JSDOM('<button>Save</button>', {
    url: 'https://allowed.test/page',
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  window.HTMLElement.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, 20);
  const read = window.eval(`(${pageOperation.toString()})`);
  const inspect = window.eval(`(${debugPageOperation.toString()})`);
  const current = () => ({ expectedUrl: window.location.href, controlId: 'control' });
  const observe = () => {
    const result = read({ action: 'read', ...current() });
    return { snapshotId: result.snapshotId, ref: result.elements[0].ref };
  };
  let reference = observe();
  for (const route of ['/next?step=2', '#details']) {
    window.history.pushState({}, '', route);
    const request = { action: 'inspect', ...current() };
    assert.throws(() => inspect({ ...request, ...reference }), /expired/);
    assert.equal(inspect({ ...request, selector: 'button' }).tag, 'button');
    reference = observe();
    assert.equal(inspect({ ...request, ...reference }).tag, 'button');
  }
});

test('inspection and page labels omit textarea contents and sensitive nested text', (t) => {
  const dom = new JSDOM(
    '<div id="description">Details<textarea>PRIVATE_NOTE</textarea>' +
      '<span autocomplete="section-billing cc-number">PRIVATE_CARD</span></div>' +
      '<button aria-labelledby="description">Open</button>' +
      '<label for="field">Code<span autocomplete="one-time-code">PRIVATE_CODE</span></label>' +
      '<input id="field"><div role="button">Save<textarea>PRIVATE_FIELD</textarea></div>',
    { url: 'https://allowed.test/page', runScripts: 'outside-only' },
  );
  t.after(() => dom.window.close());
  const { window } = dom;
  window.HTMLElement.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, 20);
  const current = { expectedUrl: window.location.href, controlId: 'control' };
  const inspect = window.eval(`(${debugPageOperation.toString()})`);
  const read = window.eval(`(${pageOperation.toString()})`)({ action: 'read', ...current });
  for (const [selector, label] of [
    ['button', 'Details'],
    ['#field', 'Code'],
    ['[role="button"]', 'Save'],
    ['#description textarea', ''],
  ]) {
    const result = inspect({ action: 'inspect', selector, ...current });
    assert.equal(result.accessibility.name, label);
    assert.ok(!JSON.stringify(result).includes('PRIVATE_'));
    assert.ok(read.elements.some((item) => item.label === label));
  }
  assert.ok(!read.elements.some((item) => item.label.includes('PRIVATE_')));
});

test('inspection visibility includes hidden and transparent composed ancestors', () => {
  const dom = new JSDOM(
    '<div id="parent"><button id="button">Visible</button></div><div id="host"></div>',
    { url: 'https://allowed.test/page', runScripts: 'outside-only' },
  );
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    width: 100,
    height: 20,
    top: 0,
    right: 100,
    bottom: 20,
    left: 0,
  });
  const host = dom.window.document.querySelector('#host');
  host.attachShadow({ mode: 'open' }).innerHTML = '<button id="inside">Shadow</button>';

  const run = (selector) =>
    dom.window.eval(`(${debugPageOperation.toString()})`)({
      expectedUrl: dom.window.location.href,
      action: 'inspect',
      selector,
    });

  const parent = dom.window.document.querySelector('#parent');
  assert.equal(run('#button').visible, true);
  parent.hidden = true;
  assert.equal(run('#button').visible, false);
  parent.hidden = false;
  parent.style.opacity = '0';
  assert.equal(run('#button').visible, false);
  assert.equal(run('#inside').visible, true);
  host.style.opacity = '0';
  assert.equal(run('#inside').visible, false);
  host.style.opacity = '1';
  host.setAttribute('inert', '');
  assert.equal(run('#inside').visible, false);
  assert.equal(run('#inside').disabled, true);
  dom.window.close();
});

test('default diagnostics include external resources and forget network entries when a site is blocked', async () => {
  const { browser } = mockBrowser();
  const c = createController(browser, { defaults });
  const resources = [
    'https://allowed.test/page',
    'https://cdn.test/module.js',
    'https://api.test/feed',
  ].map((url) => ({ url }));
  browser.scripting.executeScript = async () => [{ result: { resources } }];
  const performance = () => c.call('firefox_performance', { tabId: 1 });
  const network = (action) => c.call('firefox_network', { tabId: 1, action });
  assert.deepEqual((await performance()).resources, resources);
  await network('start');
  const record = browser.webRequest.onBeforeRequest.listeners[1];
  for (const { url } of resources) {
    record({ tabId: 1, requestId: url, url, type: 'script', timeStamp: 1 });
  }
  assert.equal((await network('read')).entries.length, 3);
  const cdn = { action: 'decision', origin: 'https://cdn.test', capabilities: ['debug'] };
  await c.ui({ ...cdn, decision: 'block' });
  assert.equal((await performance()).hiddenResources, 1);
  assert.equal((await network('read')).entries.length, 2);
  await assert.rejects(
    c.call('firefox_request_access', {
      url: cdn.origin,
      capabilities: ['debug'],
      reason: 'Inspect module',
    }),
    { code: 'SITE_BLOCKED' },
  );
  await c.ui({ ...cdn, decision: 'inherit' });
  assert.equal((await network('read')).entries.length, 2);
  assert.equal((await performance()).hiddenResources, 0);
});

test('switching debug to ask ends inherited recordings and switching back clears pending prompts', async () => {
  const { browser } = mockBrowser();
  const c = createController(browser, { defaults });
  const network = (action) => c.call('firefox_network', { tabId: 1, action });
  await network('start');
  const ticket = c.policy.authorize('https://allowed.test', ['read', 'debug']);
  await assert.rejects(c.ui({ action: 'default_debug', value: 'unknown' }), {
    code: 'INVALID_DECISION',
  });
  await c.ui({ action: 'default_debug', value: 'ask' });
  assert.throws(() => c.policy.verify(ticket, ticket.origin), { code: 'AUTHORIZATION_CHANGED' });
  await assert.rejects(network('read'), { code: 'APPROVAL_REQUIRED' });
  const request = await c.call('firefox_request_access', {
    url: ticket.origin,
    capabilities: ['read', 'debug'],
    reason: 'Read errors',
  });
  assert.deepEqual(request.capabilities, ['debug']);
  await c.ui({ action: 'default_debug', value: 'allow' });
  assert.equal((await c.call('firefox_status', {})).pendingRequests, 0);
  assert.equal((await network('read')).recording, false);
});

test('performance filters resource origins and requires each frame authorization', async () => {
  const { c, browser } = await setup();
  await grant(c);
  browser.scripting.executeScript = async (options) => {
    assert.equal(options.world, 'ISOLATED');
    return [
      {
        result: {
          resources: [
            { url: 'https://allowed.test/app.js', duration: 2 },
            { url: 'https://private.test/tracker', duration: 10 },
          ],
        },
      },
    ];
  };
  const result = await c.call('firefox_performance', { tabId: 1 });
  assert.equal(result.resources.length, 1);
  assert.equal(result.hiddenResources, 1);
  await assert.rejects(c.call('firefox_performance', { tabId: 1, frameId: 5 }), {
    code: 'APPROVAL_REQUIRED',
  });
});

test('one-time debug access covers one performance result per external origin and never starts collection', async () => {
  const { c, browser } = await setup();
  await grant(c);
  const resources = [
    'https://cdn.test/a',
    'https://cdn.test/b',
    'https://api.test/c',
    'https://blocked.test/d',
  ].map((url) => ({ url }));
  browser.scripting.executeScript = async () => [{ result: { resources } }];
  await c.ui({
    action: 'decision',
    origin: 'https://blocked.test',
    capabilities: ['debug'],
    decision: 'block',
  });
  for (const url of ['https://cdn.test', 'https://api.test']) {
    const { requestId } = await c.call('firefox_request_access', {
      url,
      capabilities: ['debug'],
      reason: 'Check script timings',
    });
    await c.ui({ action: 'decision', requestId, decision: 'once' });
  }

  await c.call('firefox_network', { tabId: 1, action: 'start' });
  browser.webRequest.onBeforeRequest.listeners[1]({
    tabId: 1,
    url: resources[0].url,
    requestId: '1',
  });
  assert.equal((await c.call('firefox_network', { tabId: 1, action: 'read' })).entries.length, 0);
  const timing = (maxResults) => c.call('firefox_performance', { tabId: 1, maxResults });
  const last = await timing(1);
  assert.deepEqual(last.resources, [resources[2]]);
  assert.equal(last.hiddenResources, 1);
  assert.equal(last.truncated, true);
  assert.deepEqual((await timing(10)).resources, resources.slice(0, 2));
  assert.equal((await timing(10)).hiddenResources, 4);
});

test('network preserves start times, computes duration and filters failures across same-origin navigation', async () => {
  const { c, browser, tabs } = await setup();
  await grant(c);
  await c.call('firefox_network', { tabId: 1, action: 'start' });
  const before = browser.webRequest.onBeforeRequest.listeners[1];
  const after = browser.webRequest.onCompleted.listeners[0];
  const request = {
    tabId: 1,
    requestId: '1',
    url: 'https://allowed.test/api?token=SECRET',
    type: 'xmlhttprequest',
    method: 'GET',
    timeStamp: 100,
  };
  before(request);
  after({ ...request, timeStamp: 125, statusCode: 503, fromCache: false });
  browser.webNavigation.onBeforeNavigate.listeners[0]({
    tabId: 1,
    frameId: 0,
    url: tabs.get(1).url,
  });
  const result = await c.call('firefox_network', {
    tabId: 1,
    action: 'read',
    errorsOnly: true,
    statusMin: 500,
    type: 'xmlhttprequest',
  });
  assert.equal(result.entries[0].durationMs, 25);
  assert.equal(result.entries[0].status, 503);
  assert.equal(result.entries[0].state, 'completed');
  assert.ok(!JSON.stringify(result).includes('SECRET'));
  await c.call('firefox_network', { tabId: 1, action: 'clear' });
  assert.equal((await c.call('firefox_network', { tabId: 1, action: 'read' })).entries.length, 0);
});

test('network clears recording after revocation, release and cross-origin navigation', async () => {
  const { c, browser } = await setup();
  await grant(c);
  await c.call('firefox_network', { tabId: 1, action: 'start' });
  await c.call('firefox_release_tab', { tabId: 1 });
  assert.equal((await c.call('firefox_network', { tabId: 1, action: 'read' })).recording, false);
  await c.call('firefox_network', { tabId: 1, action: 'start' });
  browser.webNavigation.onBeforeNavigate.listeners[0]({
    tabId: 1,
    frameId: 0,
    url: 'https://private.test',
  });
  assert.equal((await c.call('firefox_network', { tabId: 1, action: 'read' })).recording, false);
  await c.call('firefox_network', { tabId: 1, action: 'start' });
  await c.ui({ action: 'pause' });
  assert.equal((await c.call('firefox_network', { tabId: 1, action: 'stop' })).recording, false);
});

test('wait returns a fresh snapshot and ignores unrelated tab navigation', async () => {
  const { c, browser } = await setup();
  await c.call('firefox_read_page', { tabId: 2 });
  let count = 0;
  browser.scripting.executeScript = async () => {
    browser.webNavigation.onBeforeNavigate.listeners[0]({
      tabId: 2,
      frameId: 0,
      url: 'https://private.test/next',
    });
    return [
      {
        result: {
          snapshotId: String(++count),
          text: count === 1 ? 'Loading' : '',
          matchingRefs: count === 2 ? ['e1'] : [],
          elements: count === 1 ? [] : [{ ref: 'e1', label: 'a'.repeat(300), role: 'button' }],
        },
      },
    ];
  };
  const result = await c.call('firefox_wait', {
    tabId: 1,
    text: 'ready',
    role: 'button',
    timeoutMs: 1000,
  });
  assert.equal(result.snapshotId, '2');
  assert.equal(result.matches[0].ref, 'e1');
  assert.equal(result.conditionMet, true);
  await assert.rejects(c.call('firefox_wait', { tabId: 1, text: 'Missing', timeoutMs: 0 }), {
    code: 'WAIT_TIMEOUT',
  });
});

test('unrelated permission changes preserve recordings while revocation erases them', async () => {
  const { c, browser } = await setup();
  await grant(c);
  let stops = 0;
  browser.scripting.executeScript = async (options) => {
    if (options.args[0].action === 'stop') {
      stops++;
    }
    return [{ result: { recording: true, entries: [] } }];
  };
  await c.call('firefox_console', { tabId: 1, action: 'start' });
  await c.call('firefox_network', { tabId: 1, action: 'start' });
  await grant(c, 'https://unrelated.test');
  assert.equal((await c.call('firefox_console', { tabId: 1, action: 'read' })).recording, true);
  assert.equal((await c.call('firefox_network', { tabId: 1, action: 'read' })).recording, true);
  assert.equal(stops, 0);
  await c.ui({ action: 'revoke', origin: 'https://allowed.test' });
  assert.equal(stops, 1);
  await grant(c);
  assert.equal((await c.call('firefox_console', { tabId: 1, action: 'read' })).recording, false);
  assert.equal((await c.call('firefox_network', { tabId: 1, action: 'read' })).recording, false);
});

test('network buffers report dropped entries and clearing resets counters', async () => {
  const { c, browser } = await setup();
  await grant(c);
  await c.call('firefox_network', { tabId: 1, action: 'start' });
  for (let i = 0; i < 350; i++) {
    browser.webRequest.onBeforeRequest.listeners[1]({
      tabId: 1,
      requestId: String(i),
      url: 'https://allowed.test/api',
      method: 'GET',
      type: 'xmlhttprequest',
      timeStamp: i,
    });
  }

  const result = await c.call('firefox_network', { tabId: 1, action: 'read', maxResults: 300 });
  assert.equal(result.entries.length, 300);
  assert.equal(result.dropped, 50);
  assert.equal(result.entries[0].requestId, '50');
  const cleared = await c.call('firefox_network', { tabId: 1, action: 'clear' });
  assert.equal(cleared.entries.length, 0);
  assert.equal(cleared.dropped, 0);
});

test('debug and wait reject invalid queries before injecting code', async () => {
  const { c, browser } = await setup();
  await grant(c);
  browser.scripting.executeScript = async () => {
    throw new Error('Unexpected injection');
  };
  for (const args of [{}, { selector: '#a', ref: 'e1' }, { snapshotId: 's' }]) {
    await assert.rejects(c.call('firefox_inspect', { tabId: 1, ...args }), {
      code: 'INVALID_ARGUMENT',
    });
  }

  await assert.rejects(c.call('firefox_wait', { tabId: 1 }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(
    c.call('firefox_wait', { tabId: 1, text: 'ready', timeoutMs: -1 }),
    /Invalid number/,
  );
  await assert.rejects(
    c.call('firefox_wait', { tabId: 1, text: 'ready', timeoutMs: 10001 }),
    /Invalid number/,
  );
  await assert.rejects(
    c.call('firefox_console', { tabId: 1, action: 'start', levels: ['log', 'log'] }),
    /Duplicate/,
  );
  await assert.rejects(
    c.call('firefox_inspect', { tabId: 1, selector: '#a', javascript: 'alert(1)' }),
    /Unexpected argument/,
  );
});

test('wait observes absence and cancels when its own document navigates', async () => {
  const { c, browser } = await setup();
  browser.scripting.executeScript = async () => [
    { result: { text: 'Ready', elements: [], snapshotId: 'new' } },
  ];
  assert.equal(
    (await c.call('firefox_wait', { tabId: 1, text: 'Loading', state: 'absent' })).snapshotId,
    'new',
  );
  browser.scripting.executeScript = async () => {
    browser.webNavigation.onBeforeNavigate.listeners[0]({
      tabId: 1,
      frameId: 0,
      url: 'https://allowed.test/next',
    });
    return [{ result: { text: 'Ready', elements: [] } }];
  };
  await assert.rejects(c.call('firefox_wait', { tabId: 1, text: 'Ready' }), {
    code: 'NAVIGATION_CHANGED',
  });
});

test('absence requires complete coverage of the requested text or role', async () => {
  const { c, browser } = await setup();
  const snapshot = { text: '', elements: [], truncated: true, truncatedElements: false };
  browser.scripting.executeScript = async () => [{ result: snapshot }];
  const wait = (condition) =>
    c.call('firefox_wait', { tabId: 1, state: 'absent', timeoutMs: 0, ...condition });
  await assert.rejects(wait({ text: 'Loading' }), { code: 'OBSERVATION_INCOMPLETE' });
  assert.equal((await wait({ role: 'button' })).conditionMet, true);
  snapshot.truncatedElements = true;
  await assert.rejects(wait({ role: 'button' }), { code: 'OBSERVATION_INCOMPLETE' });
});
