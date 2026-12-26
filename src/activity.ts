import type { createAdvanced } from './advanced.ts';
import type { createDebugging } from './debugging.ts';
import type { PanelTab, PanelMessage } from './panel-types.ts';
import { BridgeError, originOf } from './policy.ts';
import { REQUEST_LIFETIME } from './version.ts';

type Operation = {
  name: string;
  tabId?: number;
  frameId: number;
  kind: string | null;
  abort: AbortController;
  running: boolean;
};

type Stop = Extract<PanelMessage, { action: 'stop_recordings' }>;
type Cancellation = { at: number; target: Stop | { action: 'release'; tabId?: number } };

function cancelMatching(item: Operation, target: Cancellation['target']) {
  if (target.tabId !== undefined && target.tabId !== item.tabId) {
    return;
  }
  if (target.action === 'release') {
    if (!item.running) {
      item.abort.abort(
        new BridgeError('TAB_RELEASED', 'Control was released before the request started.'),
      );
    }
    return;
  }
  if (
    !item.kind ||
    (target.kind && item.kind !== target.kind) ||
    (target.frameId !== undefined && item.frameId !== target.frameId)
  ) {
    return;
  }
  item.abort.abort(
    new BridgeError('DEBUG_SESSION_ENDED', 'Recording was stopped in the Firefox panel.'),
  );
}

export function createActivity(browserApi: typeof browser) {
  const requests = new Set<Operation>();
  const transfers = new Map<number, PanelTab['upload']>();
  let scheduled = false;
  let cancellations: Cancellation[] = [];

  function cancel(target: Cancellation['target']) {
    const at = Date.now();
    cancellations = cancellations.filter((entry) => at - entry.at < REQUEST_LIFETIME);
    cancellations.push({ at, target });
    for (const request of requests) {
      cancelMatching(request, target);
    }
    notify();
  }

  function notify() {
    if (scheduled || !browserApi.runtime.sendMessage) {
      return;
    }
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      browserApi.runtime.sendMessage({ action: 'activity_changed' }).catch(() => {});
    }, 60);
  }

  function track(
    name: string,
    args: { action?: string; tabId?: number; frameId?: number },
    queuedAt?: number,
  ) {
    const kind =
      args?.action === 'start' && ['firefox_console', 'firefox_network'].includes(name)
        ? name.slice(8)
        : null;
    const item = {
      name,
      tabId: args?.tabId,
      frameId: args?.frameId ?? 0,
      kind,
      abort: new AbortController(),
      running: false,
    };
    if (queuedAt !== undefined) {
      for (const { at, target } of cancellations) {
        if (queuedAt <= at) {
          cancelMatching(item, target);
        }
      }
    }

    requests.add(item);
    return {
      signal: item.abort.signal,
      start() {
        item.running = true;
        if (item.tabId !== undefined) {
          notify();
        }
      },
      finish() {
        requests.delete(item);
        if (item.running && item.tabId !== undefined) {
          notify();
        }
      },
    };
  }

  function stop(target: Stop) {
    cancel(target);
  }

  function release(tabId?: number) {
    cancel({ action: 'release', tabId });
    if (tabId === undefined) {
      transfers.clear();
    } else {
      transfers.delete(tabId);
    }
  }

  function transfer(tabId: number, info: PanelTab['upload']) {
    if (info) {
      transfers.set(tabId, info);
    } else {
      transfers.delete(tabId);
    }

    notify();
  }

  async function tabs(
    managed: Map<number, string>,
    debugging: ReturnType<typeof createDebugging>,
    advanced: ReturnType<typeof createAdvanced>,
  ): Promise<PanelTab[]> {
    const list = await browserApi.tabs.query({});
    const consoles = debugging.recordings();
    const networks = advanced.networkRecordings();
    const running = [...requests].filter((item) => item.running);
    return list
      .filter(
        (tab): tab is browser.tabs.Tab & { id: number } =>
          tab.id !== undefined && managed.has(tab.id) && !tab.incognito,
      )
      .map((tab) => {
        const tabId = tab.id;
        let origin = null;
        try {
          origin = originOf(tab.url);
        } catch {}
        return {
          tabId,
          origin,
          active: tab.active === true,
          operation: running.find((item) => item.tabId === tabId)?.name ?? null,
          console: consoles.filter((item) => item.tabId === tabId),
          network: networks.find((item) => item.tabId === tabId) ?? null,
          upload: transfers.get(tabId) ?? null,
        };
      });
  }

  return { track, tabs, stop, release, transfer, notify };
}
