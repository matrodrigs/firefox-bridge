import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import { TOOLS } from '../src/contract.mjs';
import { UPLOAD_BYTES, UPLOAD_MIB } from '../src/file-limits.ts';
import { VERSION } from '../src/version.ts';

const stringsFor = async (locale) =>
  JSON.parse(await readFile(`extension/_locales/${locale}/messages.json`, 'utf8'));

async function panel(overrides = {}, locale = 'en', stored = {}) {
  const html = await readFile('extension/panel.html', 'utf8');
  const js = await readFile('extension/panel.js', 'utf8');
  const dom = new JSDOM(html, {
    url: 'https://preview.invalid/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const state = {
    version: VERSION,
    policy: {
      enabled: true,
      defaultBrowse: 'allow',
      defaultDebug: 'allow',
      defaultUpload: 'allow',
      rules: { 'https://example.com': { read: 'block' } },
    },
    pending: [
      {
        id: 'p',
        origin: 'https://docs.example.org',
        capabilities: ['read'],
        reason: 'Test request',
      },
    ],
    uploads: [],
    audit: [],
    controlledTabs: 1,
    currentOrigin: 'https://example.com',
    extras: {},
    connection: { paired: true, mode: 'native' },
    ...overrides,
  };
  let poll,
    reads = 0;
  state.currentTabId ??= 7;
  const strings = await stringsFor(locale);
  const manifest = JSON.parse(await readFile('extension/manifest.json', 'utf8'));
  const shortcuts = { _execute_sidebar_action: 'Ctrl+Shift+Y', _execute_browser_action: '' };
  const commands = {
    async getAll() {
      return Object.entries(shortcuts).map(([name, shortcut]) => ({ name, shortcut }));
    },
    async reset(name) {
      shortcuts[name] = name === '_execute_sidebar_action' ? 'Ctrl+Shift+Y' : '';
    },
    async update({ name, shortcut }) {
      shortcuts[name] = shortcut;
    },
  };
  const events = {};

  const event = (key) => ({
    addListener(fn) {
      events[key] = fn;
    },
  });

  commands.onChanged = event('shortcut');
  const messages = [];
  state.recordings ??= { console: 0, network: 0 };
  dom.window.setInterval = (fn) => {
    poll = fn;
    return 1;
  };
  dom.window.browser = {
    commands,
    i18n: {
      getMessage: (key) => strings[key]?.message ?? '',
    },
    storage: {
      local: {
        async get() {
          return { ...stored };
        },
        async set({ panelLanguage }) {
          const oldValue = stored.panelLanguage;
          stored.panelLanguage = panelLanguage;
          events.storage?.({ panelLanguage: { oldValue, newValue: panelLanguage } }, 'local');
        },
      },
      onChanged: event('storage'),
    },
    runtime: {
      getManifest: () => manifest,
      async sendMessage(message) {
        messages.push(structuredClone(message));
        if (message.action === 'state') {
          reads++;
          return state.unavailable ? undefined : structuredClone(state);
        }
        if (message.action === 'release_all') {
          state.controlledTabs = 0;
        }
        if (message.action === 'release_tab') {
          state.tabs = state.tabs.filter((tab) => tab.tabId !== message.tabId);
          state.controlledTabs = state.tabs.length;
        }

        if (message.action === 'stop_recordings') {
          const tab = state.tabs?.find((tab) => tab.tabId === message.tabId);
          if (message.kind === 'network') {
            tab.network = null;
            state.recordings.network--;
          } else if (message.kind === 'console') {
            tab.console = tab.console.filter((item) => item.frameId !== message.frameId);
            state.recordings.console--;
          } else {
            state.recordings = { console: 0, network: 0 };
          }
        }

        if (message.action === 'default_browse') {
          state.policy.defaultBrowse = message.value;
        }
        if (message.action === 'default_debug') {
          state.policy.defaultDebug = message.value;
        }
        if (message.action === 'default_upload') {
          state.policy.defaultUpload = message.value;
        }

        if (message.action === 'decision') {
          if (
            'currentTabId' in message &&
            (message.currentTabId !== state.currentTabId || message.origin !== state.currentOrigin)
          ) {
            return { error: 'The current site changed.', code: 'CURRENT_SITE_CHANGED' };
          }

          if (message.requestId) {
            state.pending = state.pending.filter((item) => item.id !== message.requestId);
          } else {
            for (const cap of message.capabilities) {
              if (message.decision === 'inherit') {
                delete state.policy.rules[message.origin][cap];
              } else {
                (state.policy.rules[message.origin] ??= {})[cap] = message.decision;
              }
            }
          }
        }

        if (message.action === 'revoke') {
          delete state.policy.rules[message.origin];
        }
        if (message.action === 'retry_connection') {
          state.connection = { paired: true, mode: 'native', error: '' };
        }
        if (message.action === 'pause') {
          state.policy.enabled = false;
        }
        if (message.action === 'resume') {
          state.policy.enabled = true;
        }
        return { ok: true };
      },
      onMessage: event('message'),
    },
    tabs: { onActivated: event('activate'), onUpdated: event('update') },
    windows: { onFocusChanged: event('focus') },
    permissions: {
      async request() {
        return false;
      },
      async remove() {
        return true;
      },
    },
  };
  dom.window.eval(js);
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
  await tick();
  return {
    dom,
    state,
    messages,
    tick,
    events,
    shortcuts,
    poll: () => poll(),
    reads: () => reads,
    document: dom.window.document,
  };
}

test('localized panels translate commands, quick controls, live requests, and the upload warning', async (t) => {
  const english = await stringsFor('en');
  const portuguese = await stringsFor('pt_BR');
  assert.deepEqual(Object.keys(portuguese).sort(), Object.keys(english).sort());
  for (const { name } of TOOLS) {
    assert.ok(portuguese[name]?.message, name);
  }
  for (const [key, value] of Object.entries(english)) {
    const placeholders = (text) => [...text.matchAll(/\{\d+\}/g)].map((match) => match[0]).sort();
    assert.deepEqual(placeholders(portuguese[key].message), placeholders(value.message), key);
  }
  const { dom, document, state, tick } = await panel({}, 'pt_BR');
  t.after(() => dom.window.close());
  assert.equal(document.documentElement.lang, 'pt-BR');
  for (const element of document.querySelectorAll('[data-text]')) {
    assert.ok(element.textContent, element.dataset.text);
  }
  for (const element of document.querySelectorAll('[data-label]')) {
    assert.ok(element.getAttribute('aria-label'), element.dataset.label);
  }
  assert.equal(document.querySelector('#access-status').textContent, 'Acesso ativo');
  assert.equal(
    document.querySelector('#quick-settings [data-capability="debug"]').selectedOptions[0]
      .textContent,
    'Permitir (padrão)',
  );
  assert.equal(
    document.querySelector('#default-upload option[value="block"]').textContent,
    'Bloquear',
  );
  assert.match(document.querySelector('#upload-help').textContent, /arquivo local.+imediatamente/);
  assert.equal(document.querySelector('.request-capabilities').textContent, 'Ler páginas');
  assert.match(document.querySelector('.shortcut-row').textContent, /Abrir barra lateral/);
  state.currentTabId++;
  document.querySelector('#current-action').click();
  await tick();
  assert.match(document.querySelector('#notice').textContent, /site atual mudou/);
});

test('settings are separate from site controls and return focus on Back or Escape', async (t) => {
  const { dom, document, poll, tick } = await panel({ pending: [] });
  t.after(() => dom.window.close());
  const home = document.querySelector('#home-view');
  const settings = document.querySelector('#settings-view');
  const gear = document.querySelector('#open-settings');
  const back = document.querySelector('#close-settings');
  assert.equal(home.hidden, false);
  assert.equal(settings.hidden, true);
  assert.equal(home.querySelectorAll('#quick-settings select').length, 3);
  assert.ok(home.contains(document.querySelector('#current-action')));
  assert.ok(home.contains(document.querySelector('#toggle-access')));
  assert.ok(settings.contains(document.querySelector('#shortcuts-section')));
  assert.ok(settings.contains(document.querySelector('#sites-section')));
  for (const keyboard of [false, true]) {
    gear.focus();
    gear.click();
    assert.equal(home.hidden, true);
    assert.equal(settings.hidden, false);
    assert.equal(document.activeElement, back);
    poll();
    await tick();
    assert.equal(settings.hidden, false);
    if (keyboard) {
      back.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    } else {
      back.click();
    }
    assert.equal(home.hidden, false);
    assert.equal(settings.hidden, true);
    assert.equal(document.activeElement, gear);
  }
});

test('Escape dismisses upload help before it leaves settings', async (t) => {
  const { dom, document } = await panel();
  t.after(() => dom.window.close());
  document.querySelector('#open-settings').click();
  document.querySelector('#sites-section').open = true;
  const help = document.querySelector('#upload-help');
  const settings = document.querySelector('#settings-view');
  const info = settings.querySelector('.info-button');
  let opened = true;
  help.matches = (selector) => selector === ':popover-open' && opened;
  help.hidePopover = () => {
    opened = false;
  };
  const escape = () =>
    info.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
  assert.equal(escape(), true);
  assert.equal(settings.hidden, false);
  help.hidePopover();
  assert.equal(escape(), false);
  assert.equal(settings.hidden, true);
});

test('a language change keeps focus on quick controls and saved rules during a refresh', async (t) => {
  const { dom, document, events, tick, poll } = await panel();
  t.after(() => dom.window.close());
  const quick = document.querySelector('#quick-settings [data-capability="debug"]');
  quick.focus();
  poll();
  events.storage({ panelLanguage: { newValue: 'pt-BR' } }, 'local');
  await tick();
  assert.equal(document.activeElement, quick);
  assert.equal(quick.selectedOptions[0].textContent, 'Permitir (padrão)');
  assert.match(quick.getAttribute('aria-label'), /Depuração/);
  document.querySelector('#open-settings').click();
  document.querySelector('#sites-section').open = true;
  const rule = document.querySelector('#sites-list [data-capability="upload"]');
  rule.focus();
  events.storage({ panelLanguage: { newValue: 'en' } }, 'local');
  await tick();
  assert.equal(document.activeElement, rule);
  assert.match(rule.getAttribute('aria-label'), /Uploads/);
  assert.equal(rule.querySelector('[value="ask"]').textContent, 'Ask');
  assert.match(
    document.querySelector('#sites-list button').getAttribute('aria-label'),
    /Remove the rule/,
  );
});

test('language changes translate notices and disabled controls before a state arrives', async (t) => {
  const { dom, document, events, state, poll, tick } = await panel({
    unavailable: true,
    uploads: [{ id: 'example', origin: 'https://example.com' }],
  });
  t.after(() => dom.window.close());
  const pt = await stringsFor('pt_BR');
  events.storage({ panelLanguage: { newValue: 'pt-BR' } }, 'local');
  await tick();
  assert.equal(document.querySelector('#notice').textContent, pt.noResponse.message);
  assert.equal(document.querySelector('#connection-state').textContent, pt.connecting.message);
  assert.equal(document.querySelector('#access-status').textContent, pt.access.message);
  assert.equal(document.querySelector('#toggle-access').textContent, pt.enable.message);
  assert.equal(document.querySelector('#toggle-access').disabled, true);
  state.unavailable = false;
  poll();
  await tick();
  assert.equal(document.querySelector('#notice').hidden, true);
  document.querySelector('#upload-list .request-actions button').click();
  await tick();
  assert.equal(document.querySelector('#notice').textContent, pt.chooseFirst.message);
  document.querySelector('#open-settings').click();
  document.querySelector('[name="panel-language"][value="en"]').click();
  await tick();
  assert.equal(
    document.querySelector('#notice').textContent,
    (await stringsFor('en')).chooseFirst.message,
  );
});

test('changing panel language preserves files, localizes current requests and persists across openings', async (t) => {
  const stored = {};
  const { dom, document, tick, state, messages } = await panel(
    {
      uploads: [{ id: 'attachment', origin: 'https://upload.example', label: 'Receipts' }],
    },
    'en',
    stored,
  );
  t.after(() => dom.window.close());
  const picker = document.querySelector('#upload-list input[type="file"]');
  const file = new dom.window.File(['example'], 'Receipt.pdf', { type: 'application/pdf' });
  Object.defineProperty(picker, 'files', { value: [file] });
  picker.dispatchEvent(new dom.window.Event('change'));
  document.querySelector('#open-settings').click();
  const choices = document.querySelectorAll('#settings-view input[name="panel-language"]');
  assert.deepEqual(
    Array.from(choices, (radio) => radio.value),
    ['auto', 'pt-BR', 'en'],
  );
  assert.ok(choices[0].checked);
  choices[1].click();
  await tick();
  assert.equal(stored.panelLanguage, 'pt-BR');
  assert.equal(document.documentElement.lang, 'pt-BR');
  assert.equal(document.querySelector('#settings-view').hidden, false);
  assert.equal(
    document.querySelector('#default-debug option[value="ask"]').textContent,
    'Perguntar',
  );
  assert.equal(
    document.querySelector('#quick-settings [data-capability="debug"]').selectedOptions[0]
      .textContent,
    'Permitir (padrão)',
  );
  assert.match(
    document.querySelector('.shortcut-row .secondary').getAttribute('aria-label'),
    /Abrir barra lateral/,
  );
  assert.equal(document.querySelector('.request-capabilities').textContent, 'Ler páginas');
  assert.ok(
    document.querySelector('.request-reason').textContent.includes(state.pending[0].reason),
  );
  document.querySelector('#close-settings').click();
  assert.equal(document.querySelector('#upload-list input[type="file"]'), picker);
  assert.equal(picker.files[0], file);
  assert.equal(document.querySelector('.file-selection').textContent, file.name);
  assert.equal(document.querySelector('#upload-list label').textContent, 'Receipts');
  assert.equal(
    document.querySelector('#upload-list .request-actions button').textContent,
    'Anexar',
  );
  assert.equal(document.querySelector('#access-status').textContent, 'Acesso ativo');
  assert.ok(messages.every((message) => message.action === 'state'));
  const reopened = await panel({}, 'en', stored);
  t.after(() => reopened.dom.window.close());
  assert.equal(reopened.document.documentElement.lang, 'pt-BR');
  reopened.document.querySelector('#open-settings').click();
  const choice = (value) =>
    reopened.document.querySelector(`input[name="panel-language"][value="${value}"]`);
  assert.equal(choice('pt-BR').checked, true);
  choice('auto').click();
  await reopened.tick();
  assert.equal(stored.panelLanguage, 'auto');
  assert.equal(reopened.document.documentElement.lang, 'en');
});

test('active tab controls and audit entries track language changes without mutating sessions', async (t) => {
  const origin = 'https://example.com';
  const { dom, document, events, tick, messages } = await panel({
    pending: [],
    recordings: { console: 0, network: 1 },
    tabs: [{ tabId: 7, origin, console: [], network: { expires: Date.now() + 120000 } }],
    audit: [
      {
        origin,
        operation: 'firefox_read_page',
        time: new Date().toISOString(),
        outcome: 'allowed',
      },
    ],
  });
  t.after(() => dom.window.close());
  document.querySelector('#managed-section summary').click();
  events.storage({ panelLanguage: { newValue: 'pt-BR' } }, 'local');
  await tick();
  assert.equal(document.querySelector('#managed-section').open, true);
  assert.equal(document.querySelector('.tab-heading button').textContent, 'Liberar');
  assert.equal(document.querySelector('.tab-session button').textContent, 'Parar');
  assert.equal(document.querySelector('#recording-summary').textContent, 'Gravando');
  assert.match(document.querySelector('#audit-list').textContent, /Ler página/);
  assert.ok(messages.every((m) => m.action === 'state'));
});

test('a preference from another panel updates shortcut labels without interrupting editing', async (t) => {
  const { dom, document, events, tick } = await panel({}, 'pt_BR');
  t.after(() => dom.window.close());
  document.querySelector('#open-settings').click();
  document.querySelector('#shortcuts-section').open = true;
  const shortcut = document.querySelector('.shortcut-row .secondary');
  shortcut.click();
  assert.equal(shortcut.getAttribute('aria-pressed'), 'true');
  events.storage({ panelLanguage: { newValue: 'en' } }, 'local');
  await tick();
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(document.querySelector('input[name="panel-language"]:checked').value, 'en');
  assert.equal(document.querySelectorAll('.shortcut-row').length, 2);
  assert.equal(document.activeElement, shortcut);
  assert.equal(shortcut.getAttribute('aria-pressed'), 'true');
  assert.match(shortcut.getAttribute('aria-label'), /Open sidebar/);
  shortcut.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );
  assert.equal(shortcut.getAttribute('aria-pressed'), 'false');
  assert.equal(document.querySelector('#settings-view').hidden, false);
});

test('a failed language save restores the selected language and shows a localized error', async (t) => {
  const { dom, document, tick } = await panel({}, 'pt_BR');
  t.after(() => dom.window.close());
  document.querySelector('#open-settings').click();
  dom.window.browser.storage.local.set = async () => {
    throw new Error('Storage unavailable');
  };
  document.querySelector('input[name="panel-language"][value="en"]').click();
  await tick();
  assert.equal(document.documentElement.lang, 'pt-BR');
  assert.equal(document.querySelector('input[name="panel-language"]:checked').value, 'auto');
  const error = document.querySelector('#language-error');
  assert.equal(error.hidden, false);
  assert.equal(error.textContent, (await stringsFor('pt_BR')).languageSaveError.message);
});

test('shortcuts are assigned, canceled, cleared, and reset, with conflicts and Firefox failures shown inline', async (t) => {
  const { dom, document, shortcuts, tick, events } = await panel();
  t.after(() => dom.window.close());
  document.querySelector('#open-settings').click();
  document.querySelector('#shortcuts-section').open = true;
  const [sidebar, popup] = document.querySelectorAll('.shortcut-row .secondary');
  const status = document.querySelector('#shortcut-status');

  const type = async (button, key, options = {}) => {
    button.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key, ...options, bubbles: true, cancelable: true }),
    );
    await tick();
  };

  assert.equal(sidebar.textContent, 'Ctrl+Shift+Y');
  assert.equal(popup.textContent, 'Not set');
  popup.click();
  await type(popup, 'y', { ctrlKey: true, shiftKey: true });
  assert.match(status.textContent, /another Fox Bridge/);
  await type(popup, 'k');
  assert.match(status.textContent, /Ctrl or Alt/);
  await type(popup, 'Escape');
  assert.equal(popup.getAttribute('aria-pressed'), 'false');
  assert.equal(shortcuts._execute_browser_action, '');
  popup.click();
  await type(popup, 'k', { altKey: true });
  assert.equal(shortcuts._execute_browser_action, 'Alt+K');
  assert.equal(popup.textContent, 'Alt+K');
  sidebar.click();
  await type(sidebar, 'Backspace');
  assert.equal(shortcuts._execute_sidebar_action, '');
  events.shortcut({ name: '_execute_browser_action', newShortcut: 'Ctrl+Shift+Y' });
  assert.equal(popup.textContent, 'Ctrl+Shift+Y');
  document.querySelector('.shortcut-row .quiet').click();
  await tick();
  assert.equal(shortcuts._execute_sidebar_action, '');
  assert.match(status.textContent, /another Fox Bridge/);
  events.shortcut({ name: '_execute_browser_action', newShortcut: 'Alt+K' });
  document.querySelector('.shortcut-row .quiet').click();
  await tick();
  assert.equal(sidebar.textContent, 'Ctrl+Shift+Y');
  dom.window.browser.commands.update = async () => {
    throw new Error('Reserved shortcut');
  };
  sidebar.click();
  await type(sidebar, 'F9');
  assert.match(status.textContent, /could not save/);
  assert.equal(sidebar.textContent, 'Ctrl+Shift+Y');
});

test('denied optional Firefox permissions immediately restore the toggle', async (t) => {
  const { dom, document, tick } = await panel();
  t.after(() => dom.window.close());
  document.querySelector('#open-settings').click();
  document.querySelector('#features-section').open = true;
  const checkbox = document.querySelector('#extra-history');
  checkbox.click();
  await tick();
  assert.equal(checkbox.checked, false);
  assert.equal(checkbox.disabled, false);
});

test('tab activity preserves controls through transfer progress and targets each session and release', async (t) => {
  const origin = 'https://example.com';
  const expires = Date.now() + 120000;
  const { dom, state, document, messages, events, reads, tick } = await panel({
    controlledTabs: 2,
    recordings: { console: 2, network: 1 },
    tabs: [
      {
        tabId: 7,
        origin,
        active: true,
        console: [
          { origin, expires, frameId: 0 },
          { origin: 'https://frame.test', frameId: 4, expires, pendingReload: true },
        ],
        network: { expires },
        operation: 'firefox_read_page',
      },
      { tabId: 12, origin, console: [], upload: { count: 2, stage: 'reading', progress: 10 } },
    ],
  });
  t.after(() => dom.window.close());
  const managed = document.querySelector('#managed-section');
  const summary = managed.querySelector('summary');
  const progress = summary.querySelector('#upload-summary');
  assert.equal(managed.open, false);
  assert.equal(summary.querySelector('#recording-summary').hidden, false);
  assert.match(summary.textContent, /2 tabs in use/);
  assert.match(summary.textContent, /Recording/);
  assert.equal(progress.hidden, false);
  assert.match(progress.textContent, /10%/);
  summary.click();
  assert.equal(managed.open, true);
  const [first, second] = document.querySelectorAll('.tab-row');
  assert.match(first.textContent, /Tab 7 · Current tab · Read page/);
  assert.match(first.textContent, /Frame 4 · Resuming.*https:\/\/frame.test/);
  assert.match(second.textContent, /Reading files · 2 files · 10%/);
  const [main, frame, network] = first.querySelectorAll('.tab-session button');
  frame.focus();
  state.tabs[1].upload = { count: 2, stage: 'transferring', progress: 73 };
  const before = reads();
  events.message({ action: 'activity_changed' });
  events.message({ action: 'activity_changed' });
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(reads(), before + 1);
  assert.equal(document.activeElement, frame);
  assert.equal(managed.open, true);
  assert.match(progress.textContent, /73%/);
  assert.equal(second.querySelector('progress').value, 73);
  assert.match(second.textContent, /Transferring files/);
  frame.click();
  await tick();
  network.click();
  await tick();
  assert.deepEqual(
    messages.filter((m) => m.action === 'stop_recordings'),
    [
      { action: 'stop_recordings', tabId: 7, kind: 'console', frameId: 4 },
      { action: 'stop_recordings', tabId: 7, kind: 'network' },
    ],
  );
  assert.equal(first.querySelector('.tab-session button'), main);
  assert.equal(first.querySelectorAll('.tab-session').length, 1);
  second.querySelector('.tab-heading button').click();
  await tick();
  assert.deepEqual(
    messages.find((m) => m.action === 'release_tab'),
    { action: 'release_tab', tabId: 12 },
  );
  assert.equal(second.isConnected, false);
  assert.equal(progress.hidden, true);
  assert.equal(document.querySelector('#release-all').hidden, true);
  assert.equal(first.isConnected, true);
  assert.equal(state.recordings.console, 1);
});

test('a temporarily empty tab list retains the expansion choice for the open panel', async (t) => {
  const { dom, document, state, poll, tick } = await panel();
  t.after(() => dom.window.close());
  const managed = document.querySelector('#managed-section');
  managed.querySelector('summary').click();
  state.controlledTabs = 0;
  poll();
  await tick();
  assert.equal(managed.hidden, true);
  state.controlledTabs = 1;
  poll();
  await tick();
  assert.equal(managed.hidden, false);
  assert.equal(document.querySelector('#release-all').hidden, true);
  assert.equal(managed.open, true);
});

test('manual upload guidance and size validation match the shared limit', async (t) => {
  const { dom, document, tick, messages } = await panel({
    uploads: [{ id: 'u', origin: 'https://upload.test' }],
  });
  t.after(() => dom.window.close());
  const list = document.querySelector('#upload-list');
  assert.ok(list.textContent.includes(`${UPLOAD_MIB} MiB`));
  Object.defineProperty(list.querySelector('input'), 'files', {
    value: [{ name: 'too-large.txt', size: UPLOAD_BYTES + 1 }],
  });
  list.querySelector('.request-actions button').click();
  await tick();
  assert.ok(document.querySelector('#notice').textContent.includes(`${UPLOAD_MIB} MiB`));
  assert.equal(
    messages.some((message) => message.action === 'upload_files'),
    false,
  );
});

test('tab switches invalidate quick actions immediately and late responses cannot restore an old origin', async (t) => {
  const { dom, state, document, tick, events, messages } = await panel();
  t.after(() => dom.window.close());
  const site = document.querySelector('#current-site');
  const action = document.querySelector('#current-action');
  const origin = document.querySelector('#current-origin');
  const previous = state.currentOrigin;
  state.currentOrigin = 'https://next.test';
  state.currentTabId++;
  action.click();
  await tick();
  assert.deepEqual(state.policy.rules[previous], { read: 'block' });
  assert.equal(messages.find((item) => item.action === 'decision').currentTabId, 7);
  assert.equal(origin.textContent, state.currentOrigin);
  events.activate();
  assert.equal(site.hidden, true);
  events.storage({ panelLanguage: { newValue: 'pt-BR' } }, 'local');
  assert.equal(site.hidden, true);
  state.currentOrigin = 'https://latest.test';
  events.update(state.currentTabId, { url: state.currentOrigin }, { active: true });
  await tick();
  assert.equal(site.hidden, false);
  assert.equal(origin.textContent, state.currentOrigin);
  const debug = document.querySelector('#quick-settings [data-capability="debug"]');
  debug.value = 'block';
  debug.dispatchEvent(new dom.window.Event('change'));
  await tick();
  assert.equal(messages.findLast((item) => item.action === 'decision').currentTabId, 8);
  assert.deepEqual(state.policy.rules[state.currentOrigin], { debug: 'block' });
  state.currentOrigin = null;
  events.focus();
  await tick();
  assert.equal(site.hidden, true);
});

test('browsing and debugging defaults are independent and preserve site rules', async () => {
  const { dom, state, document, tick, poll } = await panel();
  document.querySelector('#open-settings').click();
  document.querySelector('#sites-section').open = true;
  const browse = document.querySelector('#default-browse');
  const debug = document.querySelector('#default-debug');
  assert.equal(browse.value, 'allow');
  assert.equal(debug.value, 'allow');
  debug.focus();
  debug.value = 'ask';
  poll();
  await tick();
  assert.equal(debug.value, 'ask');
  debug.dispatchEvent(new dom.window.Event('change'));
  await tick();
  assert.equal(state.policy.defaultDebug, 'ask');
  assert.equal(state.policy.defaultBrowse, 'allow');
  assert.equal(debug.selectedOptions[0].textContent, 'Ask');
  assert.equal(
    document.querySelector('#quick-settings select[data-capability="debug"]').selectedOptions[0]
      .textContent,
    'Ask (default)',
  );
  browse.value = 'ask';
  browse.dispatchEvent(new dom.window.Event('change'));
  await tick();
  assert.equal(state.policy.defaultBrowse, 'ask');
  assert.deepEqual(state.policy.rules, { 'https://example.com': { read: 'block' } });
  dom.window.close();
});

test('quick access edits only the displayed origin and follows changes of tab', async (t) => {
  const { dom, state, document, tick, poll } = await panel();
  t.after(() => dom.window.close());
  const current = () => document.querySelector('#quick-settings select[data-capability="debug"]');
  const debug = current();
  assert.equal(debug.selectedOptions[0].textContent, 'Allow (default)');
  debug.focus();
  debug.value = 'block';
  debug.dispatchEvent(new dom.window.Event('change'));
  await tick();
  assert.deepEqual(state.policy.rules[state.currentOrigin], { read: 'block', debug: 'block' });
  assert.equal(current().value, 'block');
  assert.equal(document.activeElement, current());
  state.currentOrigin = 'https://second.test';
  poll();
  await tick();
  assert.equal(current().value, 'inherit');
  assert.equal(current().dataset.origin, 'https://second.test');
  state.policy.defaultDebug = 'ask';
  poll();
  await tick();
  assert.equal(current().selectedOptions[0].textContent, 'Ask (default)');
});

test('global and current-site upload controls describe path access and respect overrides', async (t) => {
  const { dom, state, document, tick, poll } = await panel({ currentOrigin: 'https://files.test' });
  t.after(() => dom.window.close());
  const uploads = document.querySelector('#default-upload');
  const current = () => document.querySelector('#quick-settings [data-capability="upload"]');
  const help = document.querySelector('#upload-help');

  const change = async (control, value) => {
    control.value = value;
    control.dispatchEvent(new dom.window.Event('change'));
    await tick();
  };

  assert.equal(uploads.value, 'allow');
  assert.equal(current().selectedOptions[0].textContent, 'Allow (default)');
  assert.equal(help.getAttribute('popover'), 'auto');
  assert.equal(document.querySelector('#current-upload-help'), null);
  for (const control of [
    uploads,
    current(),
    document.querySelector('#sites-list [data-capability="upload"]'),
  ]) {
    const field = control.closest('.upload-field');
    const info = field.querySelector('.info-button');
    assert.equal(field.querySelector('label').control, control);
    assert.equal(info.getAttribute('popovertarget'), help.id);
    assert.equal(info.getAttribute('aria-label'), 'About uploads');
    assert.equal(control.getAttribute('aria-describedby'), help.id);
    info.querySelector('svg').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    assert.equal(help.style.getPropertyValue('--anchor-x'), '0px');
    assert.equal(control.value, control === uploads ? 'allow' : 'inherit');
  }

  assert.match(help.textContent, /any readable local file by path.*immediately/);
  document.querySelector('#open-settings').click();
  document.querySelector('#sites-section').open = true;
  uploads.focus();
  uploads.value = 'ask';
  poll();
  await tick();
  assert.equal(uploads.value, 'ask');
  await change(uploads, 'ask');
  assert.equal(state.policy.defaultUpload, 'ask');
  assert.equal(current().selectedOptions[0].textContent, 'Ask (default)');
  await change(uploads, 'block');
  assert.equal(current().selectedOptions[0].textContent, 'Block (default)');
  document.querySelector('#close-settings').click();
  await change(current(), 'allow');
  assert.deepEqual(state.policy.rules[state.currentOrigin], { upload: 'allow' });
  assert.equal(state.policy.defaultUpload, 'block');
  await change(current(), 'inherit');
  assert.deepEqual(state.policy.rules['https://example.com'], { read: 'block' });
  assert.equal(state.policy.defaultDebug, 'allow');
  state.currentOrigin = 'https://example.com';
  document.querySelector('#open-settings').click();
  await change(uploads, 'allow');
  assert.ok(current().closest('.upload-field').querySelector('.info-button'));
});

test('active recordings are visible and can be stopped without releasing tabs', async (t) => {
  const { dom, document, tick, state } = await panel({ recordings: { console: 1, network: 2 } });
  t.after(() => dom.window.close());
  assert.equal(document.querySelector('#recording-summary').hidden, false);
  document.querySelector('#managed-section summary').click();
  assert.equal(document.querySelector('#recordings-section').hidden, false);
  assert.match(
    document.querySelector('#recordings-description').textContent,
    /1 console.*2 network/,
  );
  document.querySelector('#stop-recordings').click();
  await tick();
  assert.equal(document.querySelector('#recordings-section').hidden, true);
  assert.equal(document.querySelector('#recording-summary').hidden, true);
  assert.equal(state.controlledTabs, 1);
  assert.equal(state.policy.enabled, true);
});

test('the current site can be blocked in one click and reviewed without resetting other rules', async () => {
  const origin = 'https://a-very-long-subdomain.example.org:8443';
  const { dom, state, document, tick, poll } = await panel({ currentOrigin: origin });
  const action = document.querySelector('#current-action');
  assert.equal(document.querySelector('#current-origin').textContent, origin);
  assert.equal(action.textContent, 'Block this site');
  assert.ok(action.getAttribute('aria-label').includes(origin));
  action.click();
  await tick();
  assert.deepEqual(state.policy.rules[origin], {
    read: 'block',
    interact: 'block',
    navigate: 'block',
    capture: 'block',
    debug: 'block',
    download: 'block',
    upload: 'block',
  });
  assert.equal(action.textContent, 'Edit rule');
  assert.equal(document.querySelector('#site-summary').textContent, '2 rules');
  action.click();
  await tick();
  assert.equal(document.querySelector('#settings-view').hidden, false);
  assert.equal(document.querySelector('#sites-section').open, true);
  assert.equal(document.activeElement.dataset.origin, origin);
  document.activeElement.closest('.site-row').querySelector('button').click();
  await tick();
  assert.deepEqual(state.policy.rules, { 'https://example.com': { read: 'block' } });
  assert.equal(action.textContent, 'Block this site');
  state.currentOrigin = null;
  poll();
  await tick();
  assert.equal(document.querySelector('#current-site').hidden, true);
  dom.window.close();
});

test('panel preserves focus and disclosures, names actions and disables released tabs', async () => {
  const { dom, state, document, tick, poll, reads } = await panel({ controlledTabs: 2 });
  const approve = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === 'Allow once',
  );
  assert.match(approve.getAttribute('aria-label'), /https:\/\/docs.example.org/);
  const remove = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === 'Remove',
  );
  assert.equal(
    remove.getAttribute('aria-label'),
    'Remove the rule for https://example.com and restore default access',
  );
  approve.focus();
  const before = reads();
  poll();
  await tick();
  assert.equal(reads(), before + 1);
  assert.equal(document.activeElement, approve);
  document.querySelector('#open-settings').click();
  document.querySelector('#sites-section').open = true;
  const select = document.querySelector('#sites-list select[data-capability="browse"]');
  select.focus();
  select.value = 'block';
  select.dispatchEvent(new dom.window.Event('change'));
  await tick();
  const replacement = document.querySelector('#sites-list select[data-capability="browse"]');
  assert.notEqual(replacement, select);
  assert.equal(replacement.value, 'block');
  assert.equal(document.activeElement, replacement);
  assert.equal(document.querySelector('#sites-section').open, true);
  [...document.querySelectorAll('button')]
    .find((button) => button.textContent === 'Remove')
    .click();
  await tick();
  assert.deepEqual(state.policy.rules, {});
  assert.match(document.querySelector('#sites-list').textContent, /No site exceptions/);
  document.querySelector('#close-settings').click();
  document.querySelector('#managed-section summary').click();
  assert.equal(document.querySelector('#release-all').hidden, false);
  document.querySelector('#release-all').click();
  await tick();
  assert.equal(document.querySelector('#release-all').disabled, true);
  assert.equal(document.querySelector('#managed-section').hidden, true);
  dom.window.close();
});

test('native connection needs no token form and exposes recovery only on failure', async () => {
  const { dom, document, messages, tick } = await panel({
    connection: {
      paired: false,
      mode: 'native',
      error: 'Native host is not installed. Run the installer.',
    },
  });
  assert.equal(document.querySelector('#connection-form'), null);
  assert.equal(document.querySelector('input[type="password"]'), null);
  assert.equal(document.querySelector('#connection-help').hidden, false);
  assert.match(document.querySelector('#connection-error').textContent, /Run the installer/);
  document.querySelector('#retry-connection').click();
  await tick();
  assert.ok(messages.some((message) => message.action === 'retry_connection'));
  assert.equal(document.querySelector('#connection-state').textContent, 'Connected');
  assert.equal(document.querySelector('#connection-help').hidden, true);
  assert.equal(document.querySelector('#version').textContent, `v${VERSION}`);
  dom.window.close();
});

test('updated permission scope preserves focus and submits the capabilities shown', async () => {
  const { dom, document, state, messages, poll, tick } = await panel({
    pending: [
      {
        id: 'p',
        origin: 'https://example.org',
        capabilities: ['read', 'debug'],
        reason: 'Inspect page',
      },
    ],
  });
  const button = document.querySelector('.request-actions button');
  button.focus();
  state.pending[0].capabilities = ['upload'];
  poll();
  await tick();
  assert.equal(document.querySelector('.upload-hint').hidden, false);
  assert.match(
    document.querySelector('.upload-hint').textContent,
    /any readable local file by path/,
  );
  state.pending[0].capabilities = ['debug'];
  poll();
  await tick();
  assert.equal(document.querySelector('.upload-hint').hidden, true);
  assert.equal(document.activeElement, button);
  assert.equal(document.querySelector('.request-capabilities').textContent, 'Debug this site');
  assert.doesNotMatch(button.getAttribute('aria-label'), /Read pages/);
  assert.match(button.getAttribute('aria-label'), /Debug this site/);
  button.click();
  await tick();
  assert.deepEqual(messages.find((m) => m.requestId === 'p').capabilities, ['debug']);
  dom.window.close();
});

test('polling leaves unchanged controls and selected uploads intact', async () => {
  const { dom, state, document, tick, poll } = await panel({
    uploads: [
      { id: 'upload-1', origin: 'https://example.com', label: 'Attachment', multiple: false },
    ],
  });
  const select = document.querySelector('select[data-capability="browse"]');
  const input = document.querySelector('input[type="file"]');
  poll();
  await tick();
  assert.equal(document.querySelector('select[data-capability="browse"]'), select);
  assert.equal(document.querySelector('input[type="file"]'), input);
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [{ name: 'selected.txt', size: 1 }],
  });
  document.querySelector('#toggle-access').click();
  await tick();
  assert.equal(document.querySelector('input[type="file"]'), input);
  assert.equal(document.querySelector('#access-status').textContent, 'Access paused');
  state.uploads = [];
  Object.defineProperty(input, 'files', { value: [] });
  document.activeElement.blur();
  poll();
  await tick();
  assert.equal(document.querySelector('#upload-section').hidden, true);
  assert.equal(document.querySelector('input[type="file"]'), null);
  dom.window.close();
});

test('untrusted request content stays text and first-run keeps secondary settings collapsed', async () => {
  const { dom, document } = await panel({
    pending: [
      {
        id: 'p',
        origin: 'https://a-very-long-subdomain.example.org:8443',
        capabilities: ['debug'],
        reason: '<img src=x onerror="alert(1)">Debug this page',
      },
    ],
    controlledTabs: 0,
  });
  assert.equal(document.querySelector('.request-row img'), null);
  assert.match(document.querySelector('.request-reason').textContent, /Assistant’s reason: <img/);
  assert.equal(
    document.querySelector('.request-origin').textContent,
    'https://a-very-long-subdomain.example.org:8443',
  );
  for (const id of ['sites-section', 'features-section', 'activity-section']) {
    assert.equal(document.getElementById(id).open, false);
  }
  assert.equal(document.querySelector('#managed-section').hidden, true);
  dom.window.close();
});

test('keyboard focus and selected files do not hide incoming requests or connection changes', async () => {
  const { dom, state, document, tick, poll } = await panel({ pending: [] });
  document.querySelector('#open-settings').click();
  const pending = document.querySelector('#return-to-requests');
  assert.equal(pending.hidden, true);
  const summary = document.querySelector('#sites-section summary');
  summary.focus();
  state.pending.push({
    id: 'new',
    origin: 'https://example.com',
    capabilities: ['debug'],
    reason: 'Inspect this page',
  });
  state.uploads.push({ id: 'file', origin: 'https://example.com', label: 'Attachment' });
  state.connection = { paired: false, error: 'Reconnecting automatically.' };
  poll();
  await tick();
  assert.equal(document.querySelector('#pending-section').hidden, false);
  assert.equal(document.querySelector('#upload-section').hidden, false);
  assert.equal(document.querySelector('#connection-help').hidden, false);
  assert.equal(document.activeElement, summary);
  assert.equal(pending.hidden, false);
  assert.match(pending.textContent, /2/);
  pending.click();
  const approve = document.querySelector('#pending-list button');
  assert.equal(document.querySelector('#home-view').hidden, false);
  assert.equal(document.activeElement, approve);
  const input = document.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: [{ name: 'selected.txt', size: 1 }] });
  state.pending.push({
    id: 'another',
    origin: 'https://example.org',
    capabilities: ['read'],
    reason: 'Read the page',
  });
  poll();
  await tick();
  assert.equal(document.querySelectorAll('#pending-list .request-row').length, 2);
  assert.equal(document.activeElement, approve);
  assert.equal(document.querySelector('input[type="file"]'), input);
  assert.equal(input.files[0].name, 'selected.txt');
  dom.window.close();
});
