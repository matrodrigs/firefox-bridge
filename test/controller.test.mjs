import assert from 'node:assert/strict';
import test from 'node:test';

import { validateCall } from '../src/contract.mjs';
import { createController, trustedUiSender } from '../src/controller.ts';
import { mockBrowser } from './helpers.mjs';

test('queued requests expire before execution instead of replaying late mutations', async () => {
  const { browser } = mockBrowser();
  const controller = createController(browser, { defaults: { defaultBrowse: 'allow' } });
  await controller.ready;
  await controller.ui({ action: 'resume' });
  let unblock;
  let entered;
  const began = new Promise((resolve) => {
    entered = resolve;
  });
  browser.scripting.executeScript = async () => {
    entered();
    await new Promise((resolve) => {
      unblock = resolve;
    });
    return [{ result: { text: 'Ready' } }];
  };
  const first = controller.call('firefox_read_page', { tabId: 1 });
  await began;
  let updates = 0;
  browser.tabs.update = async () => {
    updates++;
  };
  const expired = controller.call(
    'firefox_tab_action',
    { tabId: 1, action: 'close' },
    { expiresAt: Date.now() + 50 },
  );
  await new Promise((resolve) => setTimeout(resolve, 75));
  unblock();
  await first;
  await assert.rejects(expired, { code: 'REQUEST_TIMEOUT' });
  assert.equal(updates, 0);
  assert.equal((await browser.tabs.get(1)).id, 1);
});

async function setup(caps = ['read']) {
  const mock = mockBrowser();
  const c = createController(mock.browser);
  await c.ready;
  await c.ui({ action: 'resume' });
  await c.ui({
    action: 'decision',
    origin: 'https://allowed.test',
    capabilities: caps,
    decision: 'allow',
  });
  return { ...mock, c };
}

test('only the extension panel can change permissions', () => {
  const { browser } = mockBrowser();
  const sender = { id: browser.runtime.id, frameId: 0, url: browser.runtime.getURL('panel.html') };
  assert.ok(trustedUiSender(browser, sender));
  for (const patch of [
    { url: 'https://evil.test/panel.html' },
    { frameId: 1 },
    { id: 'other@ext' },
    { url: browser.runtime.getURL('background.html') },
  ]) {
    assert.equal(trustedUiSender(browser, { ...sender, ...patch }), false);
  }
});

test('tab discovery does not reveal unauthorized URLs or titles', async () => {
  const { c } = await setup();
  const result = await c.call('firefox_list_tabs', {});
  assert.equal(result.hiddenTabs, 1);
  assert.deepEqual(
    result.tabs.map((t) => t.id),
    [1],
  );
  assert.ok(!JSON.stringify(result).includes('Secret'));
});

test('requesting access does not grant access; a one-operation grant is consumed once', async () => {
  const { c } = await setup();
  const request = await c.call('firefox_request_access', {
    url: 'https://private.test',
    capabilities: ['read'],
    reason: '<script>not executable</script>',
  });
  await assert.rejects(c.call('firefox_read_page', { tabId: 2 }), { code: 'APPROVAL_REQUIRED' });
  await c.ui({ action: 'decision', requestId: request.requestId, decision: 'once' });
  assert.ok(await c.call('firefox_read_page', { tabId: 2 }));
  await assert.rejects(c.call('firefox_read_page', { tabId: 2 }), { code: 'APPROVAL_REQUIRED' });
});

test('remote tools cannot change policy or evaluate JavaScript', async () => {
  const { c } = await setup();
  for (const name of ['ui', 'evaluate', 'firefox_set_permissions']) {
    await assert.rejects(c.call(name, {}));
  }
  await assert.rejects(c.call('firefox_read_page', { tabId: 1, javascript: 'bad' }));
});

test('access requests ask only for missing grants, deduplicate and preserve one-use decisions', async () => {
  const { c, browser } = await setup();
  browser.permissions.contains = async ({ permissions }) => permissions.includes('history');
  const status = await c.call('firefox_status', {});
  assert.deepEqual(status.optionalPermissions, {
    bookmarks: false,
    history: true,
    downloads: false,
    tabGroups: false,
  });

  const request = (capabilities) =>
    c.call('firefox_request_access', {
      url: 'https://allowed.test/page',
      capabilities,
      reason: 'Use the selected field',
    });

  assert.equal((await request(['read'])).scope, 'persistent');
  const pending = await request(['capture', 'read', 'interact']);
  assert.deepEqual(pending.capabilities, ['interact', 'capture']);
  assert.equal((await request(['interact', 'capture'])).requestId, pending.requestId);
  await c.ui({ action: 'decision', requestId: pending.requestId, decision: 'once' });
  assert.equal((await request(['read', 'interact'])).scope, 'once');
  await c.call('firefox_click', { tabId: 1, snapshotId: 'observed', ref: 'e1' });
  assert.equal((await request(['read', 'interact'])).status, 'pending_user');
  await c.ui({
    action: 'decision',
    origin: 'https://allowed.test',
    capabilities: ['capture'],
    decision: 'block',
  });
  await assert.rejects(request(['read', 'capture']), { code: 'SITE_BLOCKED' });
});

test('expired permission requests cannot be approved or fill the queue with the panel closed', async (t) => {
  const { c } = await setup();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });

  const request = (i) =>
    c.call('firefox_request_access', {
      url: `https://site${i}.test`,
      capabilities: ['read'],
      reason: 'Read',
    });

  const first = await request(0);
  for (let i = 1; i < 20; i++) {
    await request(i);
  }
  t.mock.timers.tick(600000);
  await assert.rejects(
    c.ui({ action: 'decision', requestId: first.requestId, decision: 'allow' }),
    { code: 'REQUEST_EXPIRED' },
  );
  assert.equal((await c.call('firefox_status', {})).pendingRequests, 0);
  assert.notEqual((await request(0)).requestId, first.requestId);
});

test('overlapping permission requests keep their remaining scope and share an unspent covering grant', async () => {
  const { c, browser } = await setup();
  const origin = 'https://private.test';
  let badge;
  browser.browserAction.setBadgeText = async ({ text }) => {
    badge = text;
  };

  const request = (capabilities) =>
    c.call('firefox_request_access', {
      url: origin,
      capabilities,
      reason: 'Inspect the selected page',
    });

  const narrow = await request(['read']);
  const broad = await request(['debug', 'read']);
  await c.ui({ action: 'decision', requestId: narrow.requestId, decision: 'allow' });
  const [remaining] = (await c.ui({ action: 'state' })).pending;
  assert.equal(badge, '1');
  assert.deepEqual(remaining.capabilities, ['debug']);
  assert.equal(remaining.id, broad.requestId);
  assert.equal(remaining.reason, 'Inspect the selected page');
  assert.equal((await request(['debug'])).requestId, remaining.id);
  await c.ui({ action: 'decision', origin, capabilities: ['read'], decision: 'ask' });
  await assert.rejects(
    c.ui({
      action: 'decision',
      requestId: broad.requestId,
      capabilities: ['debug'],
      decision: 'once',
    }),
    { code: 'REQUEST_CHANGED' },
  );
  const secondNarrow = await request(['read']);
  assert.equal(badge, '2');
  await c.ui({ action: 'decision', requestId: broad.requestId, decision: 'once' });
  assert.equal(badge, '');
  assert.equal((await c.call('firefox_status', {})).pendingRequests, 0);
  await assert.rejects(
    c.ui({ action: 'decision', requestId: secondNarrow.requestId, decision: 'allow' }),
    { code: 'REQUEST_EXPIRED' },
  );
  assert.equal((await request(['read', 'debug'])).scope, 'once');
  await c.call('firefox_read_page', { tabId: 2 });
  assert.equal((await request(['read'])).status, 'pending_user');
  await c.ui({ action: 'decision', origin, capabilities: ['read'], decision: 'block' });
  assert.equal(badge, '');
});

test('panel release cancels an in-flight wait before its observation is returned', async () => {
  const { c, browser } = await setup();
  browser.scripting.executeScript = async () => {
    await c.ui({ action: 'release_all' });
    return [{ result: { text: 'Ready', elements: [] } }];
  };
  await assert.rejects(c.call('firefox_wait', { tabId: 1, text: 'Ready' }), {
    code: 'TAB_RELEASED',
  });
});

test('bypassCache is an optional boolean only for reload', () => {
  const validate = (args) =>
    validateCall('firefox_tab_action', { tabId: 1, action: 'reload', ...args });
  assert.equal(validate({}).inputSchema.properties.bypassCache.type, 'boolean');
  assert.throws(() => validate({ bypassCache: 'true' }), /Invalid boolean: bypassCache/);
  for (const action of ['activate', 'pin', 'unpin', 'close']) {
    assert.throws(() => validate({ action, bypassCache: false }), /bypassCache/);
  }
});

test('reload bypasses the cache only when requested and honors navigation blocks', async () => {
  const { c, browser } = await setup(['read', 'interact', 'navigate']);
  const calls = [];
  browser.tabs.reload = async (tabId, options) => {
    calls.push([tabId, options?.bypassCache ?? false]);
  };
  const reload = (options) =>
    c.call('firefox_tab_action', { tabId: 1, action: 'reload', ...options });
  await reload();
  await reload({ bypassCache: false });
  assert.deepEqual(await reload({ bypassCache: true }), { reloading: true });
  await c.ui({
    action: 'decision',
    origin: 'https://allowed.test',
    capabilities: ['navigate'],
    decision: 'block',
  });
  await assert.rejects(reload({ bypassCache: true }), { code: 'SITE_BLOCKED' });
  assert.deepEqual(calls, [
    [1, false],
    [1, false],
    [1, true],
  ]);
});

test('an unconfirmed reload reports uncertainty without retrying or retaining one-time access', async () => {
  const { c, browser } = await setup(['read', 'interact']);
  const navigation = {
    action: 'decision',
    origin: 'https://allowed.test',
    capabilities: ['navigate'],
  };
  await c.ui({ ...navigation, decision: 'ask' });
  await c.ui({ ...navigation, decision: 'once' });
  let calls = 0;
  browser.tabs.reload = async () => {
    calls++;
    throw new Error('Tab disconnected');
  };
  await assert.rejects(
    c.call('firefox_tab_action', { tabId: 1, action: 'reload', bypassCache: true }),
    { code: 'ACTION_OUTCOME_UNCERTAIN' },
  );
  assert.equal(calls, 1);
  assert.deepEqual(c.gateRequest({ tabId: 1, type: 'main_frame', url: navigation.origin }), {
    cancel: true,
  });
});

test('opening a tab requires a regular window and rechecks the destination permission', async () => {
  const { c, browser } = await setup(['read', 'navigate']);
  const open = () => c.call('firefox_open_tab', { url: 'https://allowed.test/page' });
  browser.windows = {
    async getAll() {
      return [{ id: 9, focused: true, incognito: true }];
    },
  };
  let creates = 0,
    navigations = 0;
  browser.tabs.create = async ({ windowId }) => {
    creates++;
    assert.equal(windowId, 4);
    await c.ui({ action: 'pause' });
    return { id: 3, incognito: false };
  };
  browser.tabs.update = async () => {
    navigations++;
  };
  await assert.rejects(open(), { code: 'PRIVATE_TAB' });
  assert.equal(creates, 0);
  browser.windows.getAll = async () => [
    { id: 9, focused: true, incognito: true },
    { id: 4, incognito: false },
  ];
  await assert.rejects(open(), {
    code: 'TAB_CREATED_NAVIGATION_FAILED',
    details: { tabId: 3, causeCode: 'AUTHORIZATION_CHANGED' },
  });
  assert.equal(creates, 1);
  assert.equal(navigations, 0);
});

test('release during window lookup prevents creation, and release during creation identifies the surviving tab', async () => {
  const { c, browser, tabs } = await setup(['read', 'navigate']);
  const open = () => c.call('firefox_open_tab', { url: 'https://allowed.test/new', active: false });
  browser.windows = {
    async getAll() {
      await c.ui({ action: 'release_all' });
      return [{ id: 1 }];
    },
  };
  await assert.rejects(open(), { code: 'TAB_RELEASED' });
  assert.equal(tabs.has(3), false);
  browser.windows.getAll = async () => [{ id: 1 }];
  const create = browser.tabs.create;
  browser.tabs.create = async (options) => {
    const tab = await create(options);
    await c.ui({ action: 'release_all' });
    return tab;
  };
  await assert.rejects(open(), {
    code: 'TAB_CREATED_NAVIGATION_FAILED',
    details: { tabId: 3, causeCode: 'TAB_RELEASED' },
  });
  assert.equal(tabs.get(3).url, 'about:blank');
  assert.equal(c.managed.has(3), false);
  browser.tabs.create = create;
  let navigations = 0;
  browser.tabs.update = async () => {
    navigations++;
    throw new Error('Navigation interrupted');
  };
  await assert.rejects(open(), {
    code: 'TAB_CREATED_NAVIGATION_FAILED',
    details: { tabId: 3, causeCode: 'NAVIGATION_FAILED' },
  });
  assert.equal(navigations, 1);
  browser.tabs.create = async () => {
    throw new Error('Window closed');
  };
  await assert.rejects(open(), {
    code: 'ACTION_OUTCOME_UNCERTAIN',
    details: { cause: 'Window closed' },
  });
  assert.equal(navigations, 1);
});

test('revoking access during a read discards its result', async () => {
  const { c, browser } = await setup();
  browser.scripting.executeScript = async () => {
    await c.ui({ action: 'revoke', origin: 'https://allowed.test' });
    return [{ result: { secret: 'must not escape' } }];
  };
  await assert.rejects(c.call('firefox_read_page', { tabId: 1 }), {
    code: 'AUTHORIZATION_CHANGED',
  });
});

test('screenshots require every frame permission and discard images after navigation', async () => {
  const { c, browser, tabs } = await setup(['read', 'capture']);
  browser.webNavigation.getAllFrames = async () => [
    { frameId: 0, parentFrameId: -1, url: tabs.get(1).url },
    { frameId: 1, parentFrameId: 0, url: 'https://private.test/frame' },
  ];
  await assert.rejects(c.call('firefox_screenshot', { tabId: 1 }), {
    code: 'FRAME_APPROVAL_REQUIRED',
  });
  browser.webNavigation.getAllFrames = async () => [
    { frameId: 0, parentFrameId: -1, url: tabs.get(1).url },
  ];
  browser.tabs.captureTab = async () => {
    tabs.get(1).url = 'https://private.test';
    return 'data:image/png;base64,secret';
  };
  await assert.rejects(c.call('firefox_screenshot', { tabId: 1 }), { code: 'NAVIGATION_CHANGED' });
});

test('unauthorized redirects are blocked only in controlled tabs', async () => {
  const { c } = await setup(['read', 'navigate']);
  await c.call('firefox_read_page', { tabId: 1 });
  assert.deepEqual(c.gateRequest({ tabId: 1, type: 'main_frame', url: 'https://private.test' }), {
    cancel: true,
  });
  assert.deepEqual(
    c.gateRequest({ tabId: 1, type: 'main_frame', url: 'https://allowed.test/ok' }),
    {},
  );
  assert.deepEqual(
    c.gateRequest({ tabId: 2, type: 'main_frame', url: 'https://private.test' }),
    {},
  );
  await c.ui({ action: 'release_all' });
  assert.deepEqual(
    c.gateRequest({ tabId: 1, type: 'main_frame', url: 'https://private.test' }),
    {},
  );
});

test('private tabs are hidden even when the origin is authorized', async () => {
  const { c, tabs } = await setup();
  tabs.get(1).incognito = true;
  assert.equal((await c.call('firefox_list_tabs', {})).tabs.length, 0);
  await assert.rejects(c.call('firefox_read_page', { tabId: 1 }), { code: 'PRIVATE_TAB' });
});

test('history and bookmarks filter origins and respect browser permission revocation', async () => {
  const { c, browser } = await setup();
  assert.equal((await c.call('firefox_history', { query: 'a' })).length, 1);
  assert.equal((await c.call('firefox_bookmarks', { action: 'search', query: 'a' })).length, 1);
  browser.permissions.contains = async () => false;
  await assert.rejects(c.call('firefox_history', { query: 'a' }), {
    code: 'BROWSER_PERMISSION_REQUIRED',
  });
});

test('audit omits field values and URL query parameters', async () => {
  const { c, storage } = await setup(['read', 'interact']);
  await c.call('firefox_fill', { tabId: 1, snapshotId: 's', ref: 'e1', value: 'CONFIDENTIAL' });
  assert.ok(!JSON.stringify(storage.audit).includes('CONFIDENTIAL'));
});

test('failed mutating injections report uncertain outcomes without replaying effects', async (t) => {
  for (const failure of ['rejection', 'injection error', 'missing result']) {
    await t.test(failure, async () => {
      const { c, browser, storage } = await setup(['read', 'interact']);
      let effects = 0;
      browser.scripting.executeScript = async () => {
        effects++;
        if (failure === 'rejection') {
          throw new Error('The document was destroyed after pointerdown.');
        }
        if (failure === 'injection error') {
          return [{ error: { message: 'Element removed after pointerdown.' } }];
        }
        return [];
      };
      await assert.rejects(
        c.call('firefox_click', { tabId: 1, snapshotId: 'observed', ref: 'e1' }),
        (error) => {
          assert.equal(error.code, 'ACTION_OUTCOME_UNCERTAIN');
          assert.match(error.message, /Inspect the tab before repeating/);
          assert.match(
            error.details.cause,
            failure === 'missing result' ? /valid result/ : /pointerdown/,
          );
          return true;
        },
      );
      assert.equal(effects, 1);
      assert.equal(storage.audit.at(-1).code, 'ACTION_OUTCOME_UNCERTAIN');
    });
  }
});

test('read-only injection failures and preflight denials do not imply an action occurred', async () => {
  const { c, browser } = await setup(['read']);
  let injections = 0;
  browser.scripting.executeScript = async () => {
    injections++;
    throw new Error('Read context disappeared.');
  };
  await assert.rejects(c.call('firefox_read_page', { tabId: 1 }), { code: 'PAGE_ERROR' });
  await assert.rejects(c.call('firefox_click', { tabId: 1, snapshotId: 'observed', ref: 'e1' }), {
    code: 'APPROVAL_REQUIRED',
  });
  assert.equal(injections, 1);
});

test('read-only context navigation failures preserve their navigation error', async () => {
  const { c, browser, tabs } = await setup(['read']);
  browser.scripting.executeScript = async () => {
    tabs.get(1).url = 'https://allowed.test/changed';
    return [{ result: { title: 'Old title' } }];
  };
  await assert.rejects(c.call('firefox_context', { tabId: 1 }), { code: 'NAVIGATION_CHANGED' });
});
