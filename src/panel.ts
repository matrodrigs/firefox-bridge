import { MAX_UPLOADS, UPLOAD_BYTES, UPLOAD_MIB } from './file-limits.ts';
import { $, node } from './panel-dom.ts';
import { language, localizeSiteControl, PanelError, setupLanguage, t } from './panel-language.ts';
import { setupShortcuts } from './panel-shortcuts.ts';
import { renderTabs } from './panel-tabs.ts';
import type { PanelMessage, PanelState } from './panel-types.ts';
import { BROWSE, type Capability, type Decision, type PolicyState } from './policy.ts';

type Control = HTMLButtonElement | HTMLSelectElement | HTMLInputElement;
type Job = () => Promise<unknown>;
type Rule = PolicyState['rules'][string];

const labels = {
  read: 'read',
  interact: 'interact',
  navigate: 'navigate',
  capture: 'capture',
  download: 'downloadRequest',
  upload: 'attachFiles',
  debug: 'debugRequest',
};

const siteCapabilities = Object.keys(labels) as Capability[];

const quickFields = [
  ['browse', 'defaultBrowse'],
  ['debug', 'defaultDebug'],
  ['upload', 'defaultUpload'],
] as const;

const siteFields = [...quickFields, ['download']] as const;
const features = ['bookmarks', 'history', 'downloads', 'tabGroups'] as const;
const rendered = new Map<string, string>();
const busy = new WeakSet<HTMLElement>();
let state: PanelState;
let refreshing = false;
let refreshAgain = false;
let siteRevision = 0;
let uploadFieldId = 0;
let lastError: PanelError | undefined;

function statusText(selector: string, message: string) {
  const status = $(selector);
  if (status.textContent !== message) {
    status.textContent = message;
  }
}

function notice(error?: unknown) {
  lastError =
    error === undefined || error instanceof PanelError
      ? error
      : new PanelError('genericError', [], error instanceof Error ? error.message : undefined);
  statusText('#notice', lastError?.localizedMessage() ?? '');
  $('#notice').hidden = !lastError;
}

async function send(message: { action: 'state' }): Promise<PanelState>;
async function send(message: PanelMessage): Promise<unknown>;

async function send(message: PanelMessage) {
  const result: PanelState | { ok: true } | { error: string; code?: string } | undefined =
    await browser.runtime.sendMessage(message);
  if (!result) {
    throw new PanelError('noResponse');
  }

  if ('error' in result) {
    throw new PanelError(result.code ?? 'genericError', [], result.error);
  }

  return result;
}

async function perform(control: Control, job: Job) {
  const focusKey = document.activeElement === control ? control.dataset.focusKey : null;
  busy.add(control);
  control.disabled = true;
  try {
    await job();
    notice();
    await refresh();
  } catch (error) {
    notice(error);
    if (error instanceof PanelError && error.code === 'CURRENT_SITE_CHANGED') {
      siteChanged();
    }
  } finally {
    busy.delete(control);
    if (control.isConnected) {
      control.disabled = control.id === 'release-all' && state.controlledTabs < 2;
    }

    if (
      focusKey &&
      (document.activeElement === document.body || document.activeElement === control)
    ) {
      [...document.querySelectorAll<HTMLElement>('[data-focus-key]')]
        .find((element) => element.dataset.focusKey === focusKey)
        ?.focus();
    }
  }
}

function button(key: string, className: string, job: Job) {
  const element = node('button', t(key), className);
  element.type = 'button';
  element.dataset.text = key;
  element.addEventListener('click', () => {
    void perform(element, job);
  });
  return element;
}

function changed(key: string, value: unknown) {
  const serialized = JSON.stringify(value);
  if (rendered.get(key) === serialized) {
    return false;
  }
  rendered.set(key, serialized);
  return true;
}

function selectedDecision(select: HTMLSelectElement): Decision {
  const { value } = select;
  if (value === 'allow' || value === 'block' || value === 'ask') {
    return value;
  }
  throw new PanelError('genericError');
}

function siteField(
  origin: string,
  rule: Rule,
  [capability, setting]: (typeof siteFields)[number],
  quick = false,
) {
  const field = capability === 'upload' ? node('div', undefined, 'upload-field') : node('label');
  const select = document.createElement('select');
  if (capability === 'upload') {
    const title = $('#sites-section .main-permissions .field-title').cloneNode(true) as HTMLElement;
    select.id = `upload-rule-${++uploadFieldId}`;
    $<HTMLLabelElement>('label', title).htmlFor = select.id;
    select.setAttribute('aria-describedby', 'upload-help');
    field.append(title);
  } else {
    const label = node('span', t(capability));
    label.dataset.text = capability;
    field.append(label);
  }

  if (quick && setting) {
    select.dataset.tabId = String(state.currentTabId);
    select.dataset.defaultDecision = state.policy[setting];
    const template = $<HTMLTemplateElement>('#permission-icons');
    field.prepend($(`.${capability}`, template.content).cloneNode(true));
  }
  select.dataset.origin = origin;
  select.dataset.capability = capability;
  select.dataset.focusKey = `${quick ? 'current' : 'rule'}:${origin}:${capability}`;
  const capabilities: readonly Capability[] = capability === 'browse' ? BROWSE : [capability];
  const values = new Set(capabilities.map((cap) => rule[cap] ?? 'inherit'));
  for (const value of ['inherit', 'allow', 'ask', 'block']) {
    const option = node('option');
    option.value = value;
    select.append(option);
  }

  if (values.size > 1) {
    const custom = node('option');
    custom.value = 'custom';
    custom.disabled = true;
    select.append(custom);
  }

  localizeSiteControl(select);
  select.value = values.size > 1 ? 'custom' : (values.values().next().value ?? 'inherit');
  const current = quick ? { currentTabId: state.currentTabId } : {};
  select.addEventListener('change', () => {
    void perform(select, () =>
      send({
        action: 'decision',
        ...current,
        origin,
        capabilities,
        decision: select.value === 'inherit' ? 'inherit' : selectedDecision(select),
      }),
    );
  });
  field.append(select);
  return field;
}

function renderAccess(passive: boolean) {
  const { enabled, defaultBrowse, defaultDebug, defaultUpload, rules } = state.policy;
  const defaults = [defaultBrowse, defaultDebug, defaultUpload];
  $('#access-status').textContent = enabled ? t('accessActive') : t('accessPaused');
  $('.access-bar').classList.toggle('paused', !enabled);
  $('#toggle-access').textContent = enabled ? t('pause') : t('enable');
  $<HTMLButtonElement>('#toggle-access').disabled = busy.has($('#toggle-access'));
  for (const [capability, setting] of quickFields) {
    const control = $<HTMLSelectElement>(`#default-${capability}`);
    if (!passive || document.activeElement !== control) {
      control.value = state.policy[setting];
    }
  }

  const origin = state.currentOrigin;
  $('#current-site').hidden = !origin;
  $('#use-current').hidden = !origin;
  if (!origin) {
    return;
  }
  const rule = rules[origin] ?? {};
  const blocked = siteCapabilities.every((cap) => rule[cap] === 'block');
  $('#current-origin').textContent = origin;
  $('#current-blocked').hidden = !blocked;
  const action = $('#current-action');
  action.className = blocked ? 'quiet' : 'danger';
  action.textContent = blocked ? t('editRule') : t('blockSite');
  action.setAttribute('aria-label', `${action.textContent} · ${origin}`);
  const quick = $('#quick-settings');
  quick.hidden = blocked;
  const focused = document.activeElement;
  if (
    passive &&
    focused instanceof HTMLSelectElement &&
    quick.contains(focused) &&
    focused.dataset.origin === origin &&
    focused.dataset.tabId === String(state.currentTabId) &&
    !blocked
  ) {
    return;
  }

  if (changed('quick', [state.currentTabId, origin, rule, ...defaults])) {
    quick.replaceChildren(...quickFields.map((item) => siteField(origin, rule, item, true)));
  }
}

function renderSites(passive: boolean) {
  const entries = Object.entries(state.policy.rules).sort(([a], [b]) => a.localeCompare(b));
  $('#site-count').textContent = String(entries.length);
  if (entries.length) {
    $('#site-summary').textContent = t(
      entries.length === 1 ? 'ruleCount' : 'rulesCount',
      entries.length,
    );
  } else if (
    quickFields.some(([, setting]) => state.policy[setting] !== state.policy.defaultBrowse)
  ) {
    $('#site-summary').textContent = t('customDefaults');
  } else {
    $('#site-summary').textContent =
      state.policy.defaultBrowse === 'allow' ? t('allSites') : t('askPerSite');
  }

  if (passive && $('#sites-list').contains(document.activeElement)) {
    return;
  }
  if (!changed('sites', entries)) {
    return;
  }
  const container = $('#sites-list');
  container.replaceChildren();
  if (!entries.length) {
    const empty = node('p', t('noRules'), 'empty');
    empty.dataset.text = 'noRules';
    container.append(empty);
  }
  for (const [origin, rule] of entries) {
    const row = node('div', undefined, 'site-row');
    const heading = node('div', undefined, 'site-title');
    const remove = button('remove', 'quiet', () => send({ action: 'revoke', origin }));
    remove.dataset.removeRule = origin;
    remove.setAttribute('aria-label', t('removeRule', origin));
    heading.append(node('span', origin, 'site-origin'), remove);
    const grid = node('div', undefined, 'capability-grid');
    grid.append(...siteFields.map((item) => siteField(origin, rule, item)));
    row.append(heading, grid);
    container.append(row);
  }
}

function renderPending() {
  const count = state.pending.length + (state.uploads?.length ?? 0);
  $('#return-to-requests').hidden = !count;
  statusText('#return-to-requests', t('pendingRequestsCount', count));
  $('#pending-section').hidden = !state.pending.length;
  $('#pending-count').textContent = String(state.pending.length);
  if (!changed('pending', [language, state.pending])) {
    return;
  }
  const container = $('#pending-list');
  for (const row of [...container.querySelectorAll<HTMLElement>('.request-row')]) {
    if (!state.pending.some((item) => item.id === row.dataset.requestId)) {
      row.remove();
    }
  }

  for (const item of state.pending) {
    const capabilities = item.capabilities.map((capability) => t(labels[capability])).join(' · ');
    let row = [...container.querySelectorAll<HTMLElement>('.request-row')].find(
      (row) => row.dataset.requestId === item.id,
    );
    if (!row) {
      row = node('div', undefined, 'request-row');
      row.dataset.requestId = item.id;
      const reason = node('p', undefined, 'request-reason');
      row.append(
        node('div', item.origin, 'request-origin'),
        node('p', undefined, 'request-capabilities'),
        reason,
        node('p', undefined, 'hint debug-hint'),
        node('p', undefined, 'hint upload-hint'),
      );
      const actions = node('div', undefined, 'request-actions');
      for (const [decision, text, style] of [
        ['once', 'once', ''],
        ['allow', 'always', 'secondary'],
        ['block', 'block', 'danger'],
      ] as const) {
        const control = button(text, style, async () => {
          const current = state.pending.find((request) => request.id === item.id);
          if (!current) {
            throw new PanelError('REQUEST_EXPIRED');
          }
          await send({
            action: 'decision',
            requestId: item.id,
            capabilities: current.capabilities,
            decision,
          });
        });
        actions.append(control);
      }

      row.append(actions);
      container.append(row);
    }

    $('.request-reason', row).textContent = t('reason', item.reason);
    $('.debug-hint', row).textContent = t('recordingHelp');
    $('.upload-hint', row).textContent = t('uploadHelp');
    $('.debug-hint', row).hidden = !item.capabilities.includes('debug');
    $('.upload-hint', row).hidden = !item.capabilities.includes('upload');
    $('.request-capabilities', row).textContent = capabilities;
    for (const control of row.querySelectorAll('button')) {
      control.setAttribute('aria-label', `${control.textContent}: ${item.origin}; ${capabilities}`);
    }
  }
}

function createUpload(item: PanelState['uploads'][number]) {
  const row = node('div', undefined, 'request-row');
  row.dataset.requestId = item.id;
  row.append(node('div', item.origin, 'request-origin'));
  const label = node('label');
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = item.accept ?? '';
  input.multiple = item.multiple;
  input.id = `upload-file-${item.id}`;
  input.hidden = true;
  label.htmlFor = input.id;

  const picker = node('div', undefined, 'file-picker');
  const selection = node('span', undefined, 'file-selection');
  selection.setAttribute('aria-live', 'polite');
  const choose = node('button', undefined, 'secondary');
  choose.type = 'button';

  choose.addEventListener('click', () => input.click());
  function updateSelection() {
    selection.textContent =
      [...(input.files ?? [])].map((file) => file.name).join(', ') || t('noFile');
  }
  input.addEventListener('change', updateSelection);
  picker.append(choose, selection, input);
  const attach = button('attach', '', async () => {
    const files = [...(input.files ?? [])];
    if (!files.length) {
      throw new PanelError('chooseFirst');
    }

    if (
      files.length > MAX_UPLOADS ||
      files.reduce((total, file) => total + file.size, 0) > UPLOAD_BYTES
    ) {
      throw new PanelError('tooLarge', [MAX_UPLOADS, UPLOAD_MIB]);
    }

    const encoded = await Promise.all(
      files.map(
        (file) =>
          new Promise<{ name: string; type: string; data: string }>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const data = String(reader.result).split(',')[1];
              if (data === undefined) {
                reject(new PanelError('fileReadError'));
                return;
              }
              resolve({ name: file.name, type: file.type, data });
            };
            reader.onerror = () => reject(new PanelError('fileReadError'));
            reader.readAsDataURL(file);
          }),
      ),
    );
    await send({ action: 'upload_files', requestId: item.id, files: encoded });
    input.value = '';
  });
  const actions = node('div', undefined, 'request-actions');
  const cancel = button('cancel', 'quiet', async () => {
    await send({ action: 'dismiss_upload', requestId: item.id });
    input.value = '';
  });
  actions.append(attach, cancel);
  const hint = node('p', undefined, 'hint');
  row.append(label, picker, hint, actions);

  function localize() {
    label.textContent = item.label || t('files');
    input.setAttribute('aria-label', t('chooseFor', item.origin));
    choose.textContent = t(item.multiple ? 'chooseMany' : 'chooseOne');
    choose.setAttribute('aria-label', t('chooseFor', item.origin));
    attach.setAttribute('aria-label', t('attachFor', item.origin));
    cancel.setAttribute('aria-label', t('cancelFor', item.origin));
    hint.textContent = t('attachHelp', UPLOAD_MIB);
    updateSelection();
  }
  return { row, localize };
}

const uploadRows = new Map<string, ReturnType<typeof createUpload>>();

function renderUploads() {
  const items = state.uploads ?? [];
  $('#upload-section').hidden = !items.length;
  const container = $('#upload-list');
  for (const [id, { row }] of uploadRows) {
    if (!items.some((item) => item.id === id)) {
      row.remove();
      uploadRows.delete(id);
    }
  }

  for (const item of items) {
    if (uploadRows.has(item.id)) {
      continue;
    }
    const view = createUpload(item);
    uploadRows.set(item.id, view);
    view.localize();
    container.append(view.row);
  }
}

function renderAudit() {
  if (!changed('audit', [language, state.audit])) {
    return;
  }
  const container = $('#audit-list');
  container.replaceChildren();
  if (!state.audit.length) {
    container.append(node('li', t('noActivity'), 'empty'));
  }
  for (const item of state.audit) {
    const row = node('li');
    const time = node(
      'time',
      new Date(item.time).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' }),
    );
    time.dateTime = item.time;
    const allowed = item.outcome === 'allowed';
    row.append(
      node(
        'strong',
        t(item.operation) || item.operation.replace(/^firefox_/, '').replaceAll('_', ' '),
      ),
      node('span', allowed ? t('allowed') : t('stopped'), allowed ? 'allowed' : 'stopped'),
      time,
    );
    if (item.origin) {
      row.append(node('div', item.origin, 'audit-origin'));
    }
    if (item.code) {
      row.append(node('div', item.code, 'audit-origin'));
    }
    container.append(row);
  }
}

function renderConnection() {
  statusText(
    '#connection-state',
    state.connection.paired
      ? t('connected')
      : state.connection.error
        ? t('unavailable')
        : t('connecting'),
  );
  $('#connection-state').classList.toggle('connected', state.connection.paired);
  $('#connection-help').hidden = !state.connection.error;
  $('#connection-error').textContent = state.connection.error
    ? language === 'en'
      ? state.connection.error
      : t(state.connection.error.includes('interrupted') ? 'interrupted' : 'installHost')
    : '';
}

function renderActivity() {
  const { console: consoleCount, network } = state.recordings;
  $('#recording-summary').hidden = !consoleCount && !network;
  const upload = state.tabs?.find((tab) => tab.upload)?.upload;
  const progress = $('#upload-summary');
  progress.hidden = !upload;
  if (upload) {
    statusText('#upload-summary span', `${upload.progress}%`);
    progress.title = t('uploadPercent', upload.progress);
    progress.setAttribute('aria-label', progress.title);
  }
  $('#recordings-section').hidden = !consoleCount && !network;
  statusText(
    '#recordings-description',
    [consoleCount && t('consoleCount', consoleCount), network && t('networkCount', network)]
      .filter(Boolean)
      .join(' · '),
  );
  $('#recording-summary').title = $('#recordings-description').textContent;
  $('#managed-section').hidden = !state.controlledTabs;
  $('#managed-description').textContent = t(
    state.controlledTabs === 1 ? 'tabCount' : 'tabsCount',
    state.controlledTabs,
  );
  const releaseAll = $<HTMLButtonElement>('#release-all');
  releaseAll.hidden = state.controlledTabs < 2;
  releaseAll.disabled = releaseAll.hidden || busy.has(releaseAll);
  releaseAll.setAttribute('aria-label', t('releaseAllLabel', state.controlledTabs));
  renderTabs($('#managed-list'), state, (key, message) =>
    button(key, 'quiet', () => send(message)),
  );
}

function renderFeatures() {
  $('#version').textContent = state.version ? `v${state.version}` : '';
  const enabledFeatures = features.filter((key) => state.extras[key]).length;
  $('#feature-summary').textContent = enabledFeatures
    ? t(enabledFeatures === 1 ? 'oneFeatureEnabled' : 'featuresEnabled', enabledFeatures)
    : t('allOff');
  for (const key of features) {
    const control = $<HTMLInputElement>(`#extra-${key}`);
    if (!busy.has(control)) {
      control.checked = Boolean(state.extras[key]);
    }
  }
}

function renderPanel(passive: boolean) {
  renderAccess(passive);
  renderConnection();
  renderActivity();
  renderFeatures();
  renderPending();
  renderSites(passive);
  renderUploads();
  renderAudit();
}

async function refresh({ passive = false } = {}) {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  const revision = siteRevision;
  try {
    const result = await send({ action: 'state' });
    if (revision !== siteRevision) {
      return;
    }
    state = result;
    if (lastError?.code === 'noResponse') {
      notice();
    }
    renderPanel(passive);
  } catch (error) {
    notice(error);
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      void refresh({ passive: true });
    }
  }
}

function siteChanged() {
  siteRevision++;
  if (state) {
    state.currentOrigin = null;
    state.currentTabId = null;
  }
  $('#current-site').hidden = true;
  $('#use-current').hidden = true;
  void refresh();
}

browser.tabs?.onActivated?.addListener(siteChanged);

browser.tabs?.onUpdated?.addListener((id, changes, tab) => {
  if (changes.url && (tab.active || id === state?.currentTabId)) {
    siteChanged();
  }
});

browser.windows?.onFocusChanged?.addListener(siteChanged);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    siteChanged();
  }
});

let activityTimer: ReturnType<typeof setTimeout> | null = null;

browser.runtime.onMessage?.addListener((message) => {
  if (message.action !== 'activity_changed' || document.hidden || activityTimer) {
    return;
  }
  activityTimer = setTimeout(() => {
    activityTimer = null;
    void refresh({ passive: true });
  }, 100);
});

const uploadHelp = $('#upload-help');

document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) {
    return;
  }
  const button = event.target.closest('[popovertarget="upload-help"]');
  if (!button) {
    return;
  }
  const rect = button.getBoundingClientRect();
  const below = rect.top < 130 && innerHeight - rect.bottom > rect.top;
  uploadHelp.classList.toggle('below', below);
  uploadHelp.style.setProperty('--anchor-x', `${rect.left + rect.width / 2}px`);
  uploadHelp.style.setProperty('--anchor-y', `${below ? rect.bottom : rect.top}px`);
});

function isUploadHelpOpen() {
  return typeof uploadHelp.hidePopover === 'function' && uploadHelp.matches(':popover-open');
}

function closeUploadHelp() {
  if (isUploadHelpOpen()) {
    uploadHelp.hidePopover();
  }
}

window.addEventListener('scroll', closeUploadHelp);
window.addEventListener('resize', closeUploadHelp);

function showSettings(open: boolean) {
  closeUploadHelp();
  $('#home-view').hidden = open;
  $('#settings-view').hidden = !open;
  $(open ? '#close-settings' : '#open-settings').focus();
}

$('#open-settings').addEventListener('click', () => showSettings(true));
$('#close-settings').addEventListener('click', () => showSettings(false));
$('#return-to-requests').addEventListener('click', () => {
  showSettings(false);
  document.querySelector<HTMLElement>('.requests:not([hidden]) button:not([disabled])')?.focus();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented || $('#settings-view').hidden) {
    return;
  }
  if (isUploadHelpOpen()) {
    return;
  }
  event.preventDefault();
  showSettings(false);
});

$('#toggle-access').addEventListener('click', () => {
  void perform($<HTMLButtonElement>('#toggle-access'), () =>
    send({ action: state.policy.enabled ? 'pause' : 'resume' }),
  );
});

$('#stop-recordings').addEventListener('click', () => {
  void perform($<HTMLButtonElement>('#stop-recordings'), () => send({ action: 'stop_recordings' }));
});

$('#release-all').addEventListener('click', () => {
  void perform($<HTMLButtonElement>('#release-all'), () => send({ action: 'release_all' }));
});

for (const [capability] of quickFields) {
  const control = $<HTMLSelectElement>(`#default-${capability}`);
  control.addEventListener('change', () => {
    void perform(control, () =>
      send({ action: `default_${capability}`, value: selectedDecision(control) }),
    );
  });
}

$('#current-action').addEventListener('click', () => {
  const origin = state.currentOrigin;
  if (!origin || $('#current-site').hidden) {
    return;
  }

  if (!$('#current-blocked').hidden) {
    showSettings(true);
    $<HTMLDetailsElement>('#sites-section').open = true;
    renderSites(false);
    [...document.querySelectorAll<HTMLSelectElement>('#sites-list select')]
      .find((select) => select.dataset.origin === origin)
      ?.focus();
    return;
  }

  void perform($<HTMLButtonElement>('#current-action'), () =>
    send({
      action: 'decision',
      currentTabId: state.currentTabId,
      origin,
      capabilities: siteCapabilities,
      decision: 'block',
    }),
  );
});

$('#retry-connection').addEventListener('click', () => {
  void perform($<HTMLButtonElement>('#retry-connection'), () =>
    send({ action: 'retry_connection' }),
  );
});

$<HTMLFormElement>('#site-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!(event.submitter instanceof HTMLButtonElement)) {
    return;
  }
  void perform(event.submitter, async () => {
    await send({
      action: 'decision',
      origin: $<HTMLInputElement>('#site-url').value,
      capabilities: BROWSE,
      decision: selectedDecision($<HTMLSelectElement>('#site-decision')),
    });
    $<HTMLInputElement>('#site-url').value = '';
    $<HTMLDetailsElement>('#add-site').open = false;
    $('#add-site summary').focus();
  });
});

$('#use-current').addEventListener('click', () => {
  $<HTMLInputElement>('#site-url').value = state.currentOrigin ?? '';
  $('#site-url').focus();
});

for (const permission of features) {
  const checkbox = $<HTMLInputElement>(`#extra-${permission}`);
  checkbox.addEventListener('change', () => {
    const requested = checkbox.checked;
    void perform(checkbox, async () => {
      const change = { permissions: [permission] };
      const changed = requested
        ? await browser.permissions.request(change)
        : await browser.permissions.remove(change);
      checkbox.checked = changed ? requested : !requested;
    });
  });
}

async function initialize() {
  let relabelShortcuts: (() => void) | undefined;
  await setupLanguage(() => {
    relabelShortcuts?.();
    notice(lastError);
    if (!state) {
      statusText('#connection-state', t('connecting'));
      statusText('#access-status', t('access'));
      statusText('#toggle-access', t('enable'));
      return;
    }
    for (const view of uploadRows.values()) {
      view.localize();
    }
    renderPanel(true);
  });
  void refresh();
  relabelShortcuts = await setupShortcuts();
}

void initialize();

setInterval(() => {
  if (!document.hidden) {
    void refresh({ passive: true });
  }
}, 3000);
