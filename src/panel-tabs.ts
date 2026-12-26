import { $, node } from './panel-dom.ts';
import { t } from './panel-language.ts';
import type { PanelMessage, PanelTab, PanelState } from './panel-types.ts';

type ActionButton = (key: string, message: PanelMessage) => HTMLButtonElement;
type Session = { expires: number; pendingReload?: boolean; frameId?: number; origin?: string };

function indexedRows(container: HTMLElement, key: string) {
  const rows = container.querySelectorAll<HTMLElement>(':scope > div');
  return new Map(Array.from(rows, (row) => [row.dataset[key], row]));
}

function remaining(session: Session) {
  if (session.pendingReload) {
    return t('resuming');
  }
  const seconds = Math.max(0, Math.ceil((session.expires - Date.now()) / 1000));
  return seconds > 60 ? t('minute', Math.ceil(seconds / 60)) : t('seconds', seconds);
}

function updateUpload(row: HTMLElement, upload: PanelTab['upload']) {
  const section = $('.tab-upload', row);
  section.hidden = !upload;
  if (!upload) {
    return;
  }
  const stage = {
    reading: 'uploadReading',
    transferring: 'uploadTransferring',
    attaching: 'uploadAttaching',
  }[upload.stage];
  const count = t(upload.count === 1 ? 'fileCount' : 'filesCount', upload.count);
  const label = [t(stage), count].join(' · ');
  const progress = $<HTMLProgressElement>('progress', section);
  progress.setAttribute('aria-label', label);
  progress.value = upload.progress;
  $('span', section).textContent = `${label} · ${upload.progress}%`;
}

function updateSessions(container: HTMLElement, tab: PanelTab, actionButton: ActionButton) {
  const { tabId, network } = tab;
  const sessions: Session[] = [...tab.console, ...(network ? [network] : [])];
  const stale = indexedRows(container, 'session');
  for (const session of sessions) {
    const target =
      session.frameId === undefined
        ? ({ kind: 'network' } as const)
        : ({ kind: 'console', frameId: session.frameId } as const);
    const key = target.kind + (target.frameId ?? '');
    const title = [t('firefox_' + target.kind), target.frameId && t('frame', target.frameId)]
      .filter(Boolean)
      .join(' · ');
    const origin = session.origin || tab.origin;
    let row = stale.get(key);
    if (!row) {
      row = node('div', undefined, 'tab-session');
      row.dataset.session = key;
      const stop = actionButton('stop', { action: 'stop_recordings', tabId, ...target });
      row.append(node('span'), stop);
      container.append(row);
    }

    stale.delete(key);
    $('button', row).setAttribute(
      'aria-label',
      t('stopLabel', title, tabId, origin || t('noOrigin')),
    );
    $('span', row).textContent = [title, remaining(session), origin !== tab.origin && origin]
      .filter(Boolean)
      .join(' · ');
  }

  for (const item of stale.values()) {
    item.remove();
  }
}

export function renderTabs(container: HTMLElement, state: PanelState, actionButton: ActionButton) {
  const stale = indexedRows(container, 'tabId');
  for (const tab of state.tabs ?? []) {
    const { tabId, operation, upload } = tab;
    const origin = tab.origin || t('noOrigin');
    let row = stale.get(String(tabId));
    if (!row) {
      row = node('div', undefined, 'tab-row');
      row.dataset.tabId = String(tabId);
      const heading = node('div', undefined, 'tab-heading');
      const title = node('div');
      title.append(node('span'), node('div', undefined, 'site-origin'));
      const release = actionButton('release', { action: 'release_tab', tabId });
      heading.append(title, release);
      const transfer = node('div', undefined, 'tab-upload');
      const progress = node('progress');
      progress.max = 100;
      transfer.append(node('span'), progress);
      row.append(heading, transfer, node('div', undefined, 'tab-sessions'));
      container.append(row);
    }

    stale.delete(String(tabId));
    const current = tab.active && tabId === state.currentTabId;
    $('.tab-heading span', row).textContent = [
      t('tabNumber', tabId),
      current && t('currentTab'),
      operation && !upload && t(operation),
    ]
      .filter(Boolean)
      .join(' · ');
    $('.site-origin', row).textContent = origin;
    $('.tab-heading button', row).setAttribute('aria-label', t('releaseLabel', tabId, origin));
    updateUpload(row, upload);
    updateSessions($('.tab-sessions', row), tab, actionButton);
  }

  for (const item of stale.values()) {
    item.remove();
  }
}
