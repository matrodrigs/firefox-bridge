import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { join } from 'node:path';

import { VERSION } from '../src/version.ts';
import { firefoxBinary, testDirectory } from './test-support.mjs';

const runDir = await mkdtemp(join(await testDirectory(), 'ui-'));
const longOrigin = 'https://research-preview.accessibility-and-interactions.example.org:8443';

const baseState = {
  version: VERSION,
  policy: {
    enabled: true,
    defaultBrowse: 'allow',
    defaultDebug: 'allow',
    defaultUpload: 'allow',
    rules: {
      'https://example.com': {
        read: 'block',
        interact: 'block',
        navigate: 'block',
        capture: 'block',
      },
    },
  },
  pending: [
    {
      id: 'demo',
      origin: 'https://docs.example.org',
      capabilities: ['download'],
      reason: 'Save the report you requested.',
    },
  ],
  uploads: [
    {
      id: 'upload-demo',
      origin: 'https://docs.example.org',
      label: 'Report attachment',
      accept: '.txt,.pdf',
      multiple: false,
    },
  ],
  audit: [
    {
      time: '2026-11-05T14:30:00Z',
      operation: 'firefox_read_page',
      origin: 'https://example.com',
      outcome: 'allowed',
    },
  ],
  controlledTabs: 1,
  currentOrigin: 'https://example.com',
  extras: { bookmarks: false, history: false, downloads: true, tabGroups: true },
  connection: { paired: true, error: '', mode: 'native' },
};

const cases = [
  { name: 'first-run-light-420', width: 420, height: 364, theme: 'light', kind: 'first' },
  {
    name: 'first-run-pt-BR-420',
    locale: 'pt_BR',
    width: 420,
    height: 364,
    theme: 'light',
    kind: 'first',
  },
  {
    name: 'active-collapsed-pt-BR-420',
    locale: 'pt_BR',
    width: 420,
    height: 414,
    theme: 'light',
    kind: 'active-collapsed',
  },
  { name: 'activity-light-420', width: 420, height: 675, theme: 'light', kind: 'activity' },
  {
    name: 'activity-pt-BR-420',
    locale: 'pt_BR',
    width: 420,
    height: 670,
    theme: 'dark',
    kind: 'activity',
  },
  {
    name: 'activity-pt-BR-320',
    locale: 'pt_BR',
    width: 320,
    height: 665,
    theme: 'dark',
    kind: 'activity',
  },
  {
    name: 'upload-info-pt-BR-410',
    locale: 'pt_BR',
    width: 410,
    height: 364,
    theme: 'light',
    kind: 'help',
  },
  { name: 'first-run-light-340', width: 340, height: 360, theme: 'light', kind: 'first' },
  { name: 'upload-info-light-420', width: 420, height: 364, theme: 'light', kind: 'help' },
  { name: 'upload-info-dark-320', width: 320, height: 360, theme: 'dark', kind: 'help' },
  { name: 'uploads-dark-410', width: 410, height: 364, theme: 'dark', kind: 'upload-block' },
  { name: 'requests-light-420', width: 420, height: 885, theme: 'light', kind: 'requests' },
  {
    name: 'settings-pt-BR-420',
    locale: 'pt_BR',
    width: 420,
    height: 526,
    theme: 'light',
    kind: 'settings',
  },
  { name: 'settings-light-800', width: 800, height: 1300, theme: 'light', kind: 'expanded' },
  { name: 'settings-dark-340', width: 340, height: 1510, theme: 'dark', kind: 'expanded' },
  { name: 'blocked-dark-320', width: 320, height: 225, theme: 'dark', kind: 'blocked' },
  { name: 'first-run-dark-420', width: 420, height: 364, theme: 'dark', kind: 'first' },
  { name: 'settings-dark-800', width: 800, height: 1300, theme: 'dark', kind: 'expanded' },
  { name: 'connection-error-light-420', width: 420, height: 465, theme: 'light', kind: 'error' },
  {
    name: 'long-origin-pt-BR-320',
    locale: 'pt_BR',
    width: 320,
    height: 405,
    theme: 'light',
    kind: 'long-origin',
  },
];

const measurements = new Map();

function installPreview(state, strings, panelLanguage) {
  globalThis.browser = {
    i18n: {
      getMessage: (key) => strings[key]?.message ?? '',
    },
    storage: {
      local: { get: async () => ({ panelLanguage }) },
      onChanged: { addListener() {} },
    },
    commands: {
      getAll: async () => [
        { name: '_execute_sidebar_action', shortcut: 'Ctrl+Shift+Y' },
        { name: '_execute_browser_action', shortcut: '' },
      ],
    },
    runtime: {
      sendMessage: async (message) => (message.action === 'state' ? state : { ok: true }),
    },
    permissions: { request: async () => true, remove: async () => true },
  };
}

function measurePanel({ name, kind }) {
  const managed = document.getElementById('managed-section');
  if (kind === 'activity') {
    managed.querySelector('summary').click();
  }

  if (kind === 'settings' || kind === 'expanded') {
    document.getElementById('open-settings').click();
  }

  if (kind === 'expanded') {
    for (const id of [
      'sites-section',
      'features-section',
      'shortcuts-section',
      'activity-section',
    ]) {
      document.getElementById(id).open = true;
    }
  }

  const help = document.getElementById('upload-help');
  const info = document.querySelector('#quick-settings .info-button');
  const initialHeight = document.body.scrollHeight;
  let helpFits = !help.matches(':popover-open');
  if (kind === 'help') {
    info.click();
    helpFits &&= help.matches(':popover-open');
    info.click();
    helpFits &&= !help.matches(':popover-open');
    info.click();
    const rect = help.getBoundingClientRect();
    helpFits &&=
      rect.width > 0 &&
      rect.left >= 0 &&
      rect.right <= innerWidth &&
      rect.top >= 0 &&
      rect.bottom <= info.getBoundingClientRect().top &&
      initialHeight === document.body.scrollHeight;
  }

  navigator.sendBeacon(
    '/metrics',
    JSON.stringify({
      name,
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      height: document.body.scrollHeight,
      theme: matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light',
      access: document.getElementById('access-status').textContent,
      helpFits,
      language: document.documentElement.lang,
      languageChoice: document.querySelector('input[name="panel-language"]:checked')?.value,
      settings: !document.getElementById('settings-view').hidden,
      expanded: managed.open,
      recording: !document.getElementById('recording-summary').hidden,
      summary: document.getElementById('upload-summary').textContent.trim(),
      shortcuts: document.querySelectorAll('.shortcut-row').length,
      progress: document.querySelector('.tab-upload:not([hidden]) progress')?.value,
    }),
  );
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/metrics' && request.method === 'POST') {
      let body = '';
      for await (const chunk of request) {
        body += chunk;
      }
      const report = JSON.parse(body);
      measurements.set(report.name, report);
      response.end('ok');
      return;
    }

    const file = url.pathname === '/' ? 'panel.html' : url.pathname.slice(1);
    if (
      ![
        'panel.html',
        'panel.css',
        'panel.js',
        'icon.svg',
        'bridge.svg',
        'preview-state.js',
      ].includes(file)
    ) {
      response.writeHead(404);
      response.end();
      return;
    }

    const variant = cases.find((item) => item.name === url.searchParams.get('case')) ?? cases[0];
    if (file === 'preview-state.js') {
      const state = structuredClone(baseState);
      const panelLanguage = variant.kind === 'settings' ? 'pt-BR' : 'auto';
      const locale = panelLanguage === 'auto' ? (variant.locale ?? 'en') : 'en';
      const strings = JSON.parse(
        await readFile(join('extension', '_locales', locale, 'messages.json'), 'utf8'),
      );
      state.recordings = { console: 0, network: 0 };
      state.currentTabId = 7;
      if (!['requests', 'expanded'].includes(variant.kind)) {
        state.policy.enabled = variant.kind !== 'error';
        state.policy.rules = {};
        state.pending = [];
        state.uploads = [];
        state.audit = [];
        state.controlledTabs = 0;
        state.extras = {};
      }

      if (variant.kind === 'upload-block') {
        state.policy.defaultUpload = 'block';
      }

      if (variant.kind === 'long-origin') {
        state.currentOrigin = longOrigin;
        state.policy.defaultDebug = 'ask';
      }

      if (variant.kind === 'blocked') {
        state.policy.rules[state.currentOrigin] = {
          read: 'block',
          interact: 'block',
          navigate: 'block',
          capture: 'block',
          upload: 'block',
          download: 'block',
          debug: 'block',
        };
      }

      if (variant.kind === 'error') {
        state.connection = {
          paired: false,
          mode: 'native',
          error: 'The local bridge is not installed. Run the installer, then retry.',
        };
      }

      if (variant.kind === 'expanded') {
        state.recordings = { console: 1, network: 1 };
        state.currentOrigin = longOrigin;
        state.policy.defaultDebug = 'ask';
        state.pending[0].capabilities = ['debug'];
        state.pending[0].reason = 'Inspect the console error on this page.';
        state.uploads = [];
        state.policy.rules = { [longOrigin]: { debug: 'allow', upload: 'ask', download: 'block' } };
      }

      const active = variant.kind === 'activity' || variant.kind === 'active-collapsed';
      if (active) {
        state.controlledTabs = 2;
        state.recordings = { console: 1, network: 1 };
      }

      if (variant.kind === 'help' && locale === 'pt_BR') {
        state.policy.defaultDebug = 'ask';
      }
      const expires = Date.now() + 840000;
      state.tabs = state.controlledTabs
        ? [
            {
              tabId: 7,
              active: true,
              origin: state.currentOrigin,
              operation: 'firefox_read_page',
              console: state.recordings.console
                ? [{ frameId: 0, expires, origin: state.currentOrigin }]
                : [],
              network: state.recordings.network ? { expires } : null,
            },
          ]
        : [];
      if (active) {
        state.tabs.push({
          tabId: 16,
          origin: 'https://docs.example.org',
          active: false,
          operation: 'firefox_upload',
          console: [],
          network: null,
          upload: { stage: 'transferring', progress: 64, count: 2 },
        });
      }

      response.setHeader('Content-Type', 'text/javascript');
      const fixture = JSON.stringify([state, strings, panelLanguage]);
      response.end(`(${installPreview})(...${fixture});
        document.addEventListener('DOMContentLoaded',()=> (${measurePanel})(${JSON.stringify(variant)}));`);
      return;
    }

    let data = await readFile(join('extension', file));
    if (file === 'panel.html') {
      data = Buffer.from(
        data
          .toString()
          .replace('<head>', `<head><script src="preview-state.js?case=${variant.name}"></script>`),
      );
    }

    response.setHeader(
      'Content-Type',
      file.endsWith('.html')
        ? 'text/html'
        : file.endsWith('.css')
          ? 'text/css'
          : file.endsWith('.svg')
            ? 'image/svg+xml'
            : 'text/javascript',
    );
    response.end(data);
  } catch {
    response.writeHead(500);
    response.end();
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

try {
  for (const variant of cases) {
    const profile = join(runDir, `profile-${variant.name}`);
    await mkdir(profile);
    await writeFile(
      join(profile, 'user.js'),
      `user_pref("browser.shell.checkDefaultBrowser", false);\nuser_pref("browser.aboutwelcome.enabled", false);\nuser_pref("browser.startup.homepage_override.mstone", "ignore");\nuser_pref("ui.systemUsesDarkTheme", ${variant.theme === 'dark' ? 1 : 0});\nuser_pref("layout.css.prefers-color-scheme.content-override", ${variant.theme === 'dark' ? 0 : 1});\n`,
    );
    const child = spawn(
      firefoxBinary(),
      [
        '-headless',
        '-no-remote',
        '-profile',
        profile,
        '--screenshot',
        join(runDir, `${variant.name}.png`),
        '--window-size',
        `${variant.width},${variant.height}`,
        `http://127.0.0.1:${server.address().port}/panel.html?case=${variant.name}`,
      ],
      { windowsHide: true, stdio: 'ignore' },
    );
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('UI screenshot timed out'));
      }, 20000);
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Firefox exited with ${code}`));
        }
      });
    });
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}

const report = {
  runDir,
  screenshots: cases.map((item) => join(runDir, `${item.name}.png`)),
  measurements: [...measurements.values()],
};

await writeFile(join(runDir, 'report.json'), JSON.stringify(report, null, 2));
process.stdout.write(JSON.stringify(report, null, 2) + '\n');

if (
  report.measurements.length !== cases.length ||
  report.measurements.some((item) => {
    const variant = cases.find((candidate) => candidate.name === item.name);
    return (
      !item.helpFits ||
      item.scrollWidth > item.width ||
      item.height > variant.height ||
      item.shortcuts !== 2 ||
      item.theme !== variant.theme ||
      item.language !== (variant.locale ?? 'en').replace('_', '-') ||
      item.languageChoice !== (variant.kind === 'settings' ? 'pt-BR' : 'auto') ||
      item.settings !== ['settings', 'expanded'].includes(variant.kind) ||
      item.expanded !== (variant.kind === 'activity') ||
      (['activity', 'active-collapsed'].includes(variant.kind) &&
        (!item.recording || item.progress !== 64 || !item.summary.includes('64%')))
    );
  })
) {
  process.exitCode = 1;
}
