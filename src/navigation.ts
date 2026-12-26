import { BridgeError, originOf } from './policy.ts';
import type { ControllerHooks, Target, Ticket } from './types.ts';

export function createFrameTracker(browserApi: typeof browser) {
  const tabs = new Map<number, Map<number, number>>();
  let revision = 0;

  function change({ tabId, frameId }: { tabId: number; frameId: number }) {
    const updates = tabs.get(tabId) ?? new Map();
    if (frameId === 0 || updates.size >= 512) {
      updates.clear();
      updates.set(0, ++revision);
    }
    updates.set(frameId, ++revision);
    tabs.set(tabId, updates);
  }

  async function locate(tabId: number, frameId: number, ancestors: number[]) {
    let first;
    while (frameId > 0) {
      if (ancestors.includes(frameId) || ancestors.length > 100) {
        throw new BridgeError('FRAME_MISSING', 'Could not verify the frame hierarchy.');
      }
      ancestors.push(frameId);
      const frame = await browserApi.webNavigation.getFrame({ tabId, frameId });
      if (!frame) {
        throw new BridgeError('FRAME_MISSING', 'The frame no longer exists. List frames again.');
      }
      first ??= frame;
      frameId = frame.parentFrameId;
    }

    return first;
  }

  function documentRevision(tabId: number, ancestors: number[]) {
    const updates = tabs.get(tabId);
    return Math.max(...ancestors.map((frameId) => updates?.get(frameId) ?? 0));
  }

  function changed({ tab, revision: previous, ancestors, allFrames }: Target) {
    const updates = tabs.get(tab.id);
    if (!updates) {
      return false;
    }
    if (allFrames) {
      return [...updates.values()].some((value) => value > previous);
    }
    return ancestors.some((id) => (updates.get(id) ?? 0) > previous);
  }

  return {
    change,
    documentRevision,
    locate,
    changed,
    current: () => revision,
    remove: (tabId: number) => tabs.delete(tabId),
  };
}

function requestUrl(value: string) {
  const url = new URL(value);
  url.hash = '';
  return url.href;
}

type Route = {
  expected: string;
  authorized: string | null;
  id?: string;
  blocked?: boolean;
  committed?: string;
};

type NavigationHooks = Pick<ControllerHooks, 'browser' | 'policy' | 'managed' | 'log'> & {
  checkControl: (id: number, controlId?: string) => void;
  safeTab: (tab: browser.tabs.Tab) => object;
};

export function createNavigation({
  browser,
  policy,
  managed,
  log,
  checkControl,
  safeTab,
}: NavigationHooks) {
  const leases = new Map<number, { origin: string; expires: number; version: number }>();
  const pending = new Map<number, Route>();

  function lease(tabId: number, ticket: Ticket) {
    const item = { origin: ticket.origin, expires: Date.now() + 15000, version: ticket.version };
    leases.set(tabId, item);
    return () => {
      if (leases.get(tabId) === item) {
        leases.delete(tabId);
      }
    };
  }

  function gateRequest(details: browser.webRequest._OnBeforeRequestDetails) {
    const { tabId, type, requestId, url } = details;
    if (!managed.has(tabId) || !['main_frame', 'sub_frame'].includes(type)) {
      return {};
    }
    const route = type === 'main_frame' && pending.get(tabId);
    try {
      const origin = originOf(url);
      const current = leases.get(tabId);
      const leased =
        type === 'main_frame' &&
        policy.enabled &&
        current?.origin === origin &&
        current.expires > Date.now() &&
        current.version === policy.version;
      if (!leased && !policy.can(origin, ['read', 'navigate'])) {
        const ticket = policy.authorize(origin, ['read', 'navigate']);
        if (type === 'main_frame') {
          lease(tabId, ticket);
        }
      }

      if (
        route &&
        requestId &&
        route.expected === requestUrl(url) &&
        (!route.id || route.id === requestId)
      ) {
        route.id = requestId;
        route.authorized = origin;
      }

      return {};
    } catch (error) {
      if (route) {
        route.blocked = true;
      }
      let origin = null;
      try {
        origin = originOf(url);
      } catch {}
      void log(
        'navigation',
        origin,
        'blocked',
        error instanceof BridgeError ? error.code : 'INVALID_URL',
      );
      return { cancel: true };
    }
  }

  function listen() {
    browser.webRequest.onBeforeRedirect?.addListener(
      ({ tabId, requestId, url, redirectUrl, type }) => {
        const route = pending.get(tabId);
        if (
          !route ||
          type !== 'main_frame' ||
          !route.id ||
          route.id !== requestId ||
          requestUrl(url) !== route.expected
        ) {
          return;
        }

        try {
          originOf(redirectUrl);
          route.expected = requestUrl(redirectUrl);
          route.authorized = null;
        } catch {
          route.blocked = true;
        }
      },
      { urls: ['<all_urls>'], types: ['main_frame'] },
    );
    browser.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
      const route = pending.get(tabId);
      if (frameId !== 0 || !route || !/^https?:/.test(url)) {
        return;
      }
      route.committed = requestUrl(url);
    });
  }

  async function navigate(tabId: number, url: string, ticket: Ticket, controlId: string) {
    const route: Route = { expected: requestUrl(url), authorized: ticket.origin };
    pending.set(tabId, route);
    lease(tabId, ticket);
    try {
      await browser.tabs.update(tabId, { url: new URL(url).href });
      const until = Date.now() + 12000;
      while (Date.now() < until) {
        const tab = await browser.tabs.get(tabId);
        checkControl(tabId, controlId);
        if (tab.incognito) {
          throw new BridgeError('PRIVATE_TAB', 'Private tabs are excluded.');
        }
        policy.verify(ticket, url);
        if (route.blocked) {
          throw new BridgeError('NAVIGATION_CHANGED', 'A navigation destination was blocked.');
        }

        if (route.committed && tab.status === 'complete' && tab.url && tab.url !== 'about:blank') {
          const origin = originOf(tab.url);
          if (
            origin !== route.authorized ||
            originOf(route.committed) !== origin ||
            route.committed !== route.expected
          ) {
            throw new BridgeError('NAVIGATION_CHANGED', 'The tab left the authorized navigation.');
          }

          return { ...safeTab(tab), redirected: route.expected !== requestUrl(url) };
        }

        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      throw new BridgeError(
        'NAVIGATION_TIMEOUT',
        'Navigation did not finish. Inspect the tab before trying again.',
      );
    } finally {
      pending.delete(tabId);
      leases.delete(tabId);
    }
  }

  return {
    navigate,
    gateRequest,
    listen,
    lease,
    release(tabId: number) {
      pending.delete(tabId);
      leases.delete(tabId);
    },
  };
}
