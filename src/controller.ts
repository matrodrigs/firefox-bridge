import { createAccessRequests } from './access-requests.ts';
import { createActivity } from './activity.ts';
import { createAdvanced, type AdvancedCall } from './advanced.ts';
import { TOOLS } from './contract.mjs';
import { createDebugging, type DebugCall } from './debugging.ts';
import { errorInfo } from './errors.ts';
import { createFrameTracker, createNavigation } from './navigation.ts';
import { pageOperation } from './page-operation.ts';
import type { PageRequest } from './page-types.ts';
import type { PanelState, PanelMessage } from './panel-types.ts';
import { Policy, BridgeError, originOf, type PolicyState } from './policy.ts';
import { parseCall } from './tool-types.ts';
import type { Target, PageResult, PageAction, PageArgs, UploadSource } from './types.ts';

type Firefox = typeof browser;
type CallOptions = {
  queuedAt?: number;
  expiresAt?: number;
  signal?: AbortSignal;
  upload?: UploadSource;
};
const normalizeText = (value: string) => value.toLocaleLowerCase().replace(/\s+/g, ' ');

export function trustedUiSender(browser: Firefox, sender: browser.runtime.MessageSender) {
  return (
    sender.id === browser.runtime.id &&
    (sender.frameId === undefined || sender.frameId === 0) &&
    sender.url === browser.runtime.getURL('panel.html')
  );
}

export function createController(
  browser: Firefox,
  { defaults = {} }: { defaults?: Partial<PolicyState> } = {},
) {
  const policy = new Policy();
  const managed = new Map<number, string>();
  let releaseEpoch = 0;
  const activity = createActivity(browser);
  const frames = createFrameTracker(browser);
  const accessRequests = createAccessRequests(policy, (text) =>
    browser.browserAction.setBadgeText({ text }),
  );
  let audit: PanelState['audit'] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const ready = (async () => {
    const stored = await browser.storage.local.get(['policy', 'audit']);
    policy.load({ ...defaults, ...stored.policy });
    audit = Array.isArray(stored.audit) ? stored.audit.slice(-200) : [];
  })();
  const savePolicy = () => browser.storage.local.set({ policy: policy.serialize() });

  const optionalPermissions = async () =>
    Object.fromEntries(
      await Promise.all(
        ['bookmarks', 'history', 'downloads', 'tabGroups'].map(async (permission) => [
          permission,
          await browser.permissions.contains({ permissions: [permission] }),
        ]),
      ),
    );

  const log = async (operation: string, origin: string | null, outcome: string, code?: string) => {
    audit.push({
      time: new Date().toISOString(),
      operation,
      origin: origin ?? null,
      outcome,
      code: code ?? null,
    });
    audit = audit.slice(-200);
    try {
      await browser.storage.local.set({ audit });
    } catch {
      // A failed audit write must not turn a delivered action into a retryable failure.
    }
  };

  const serialize = <T>(job: () => Promise<T>) => {
    const next = queue.then(job);
    queue = next.catch(() => {});
    return next;
  };

  const safeTab = (tab: browser.tabs.Tab) => ({
    id: tab.id,
    windowId: tab.windowId,
    url: tab.url,
    title: tab.title,
    active: tab.active,
    pinned: tab.pinned,
    controlled: tab.id !== undefined && managed.has(tab.id),
  });

  function manage(tabId: number) {
    const existing = managed.get(tabId);
    if (existing) {
      return existing;
    }
    const controlId = crypto.randomUUID();
    managed.set(tabId, controlId);
    activity.notify();
    return controlId;
  }

  function checkControl(tabId: number, controlId?: string) {
    if (managed.get(tabId) !== controlId) {
      throw new BridgeError('TAB_RELEASED', 'The tab was released. Read it again before acting.');
    }
  }

  async function getTab(
    tabId: number,
    capabilities: string[],
    frameId = 0,
    { continuousDebug = false } = {},
  ): Promise<Target> {
    const previous = managed.get(tabId);
    const epoch = releaseEpoch;
    const revision = frames.current();
    const ancestors = [0];
    const tab = await browser.tabs.get(tabId);
    if (tab.incognito) {
      throw new BridgeError('PRIVATE_TAB', 'Private tabs are not exposed by this extension.');
    }
    if (tab.id !== tabId || !tab.url) {
      throw new BridgeError('TAB_UNAVAILABLE', 'The tab has no accessible document.');
    }
    let frame = { frameId: 0, url: tab.url };
    let topAccess;
    if (frameId !== 0) {
      topAccess = policy.check(tab.url, ['read']);
      const version = policy.version;
      const located = await frames.locate(tabId, frameId, ancestors);
      if (!located) {
        throw new BridgeError('FRAME_MISSING', 'The frame no longer exists. List frames again.');
      }
      frame = { frameId, url: located.url };
      if (policy.version !== version) {
        throw new BridgeError(
          'AUTHORIZATION_CHANGED',
          'Permissions changed while locating the frame.',
        );
      }
    }

    if (epoch !== releaseEpoch) {
      throw new BridgeError('TAB_RELEASED', 'Control was released during this operation.');
    }
    checkControl(tabId, previous);
    const crossOrigin = frameId !== 0 && originOf(frame.url) !== originOf(tab.url);
    const frameAccess =
      crossOrigin || continuousDebug ? policy.check(frame.url, capabilities) : null;
    if (continuousDebug && (topAccess?.grant || frameAccess?.grant)) {
      throw new BridgeError(
        'PERSISTENT_DEBUG_REQUIRED',
        'Continuous recording requires persistent read and debug access. One-operation grants only allow individual queries.',
      );
    }

    const ticket = policy.authorize(tab.url, crossOrigin ? ['read'] : capabilities);
    const frameTicket = crossOrigin ? policy.authorize(frame.url, capabilities) : ticket;
    const controlId = manage(tabId);
    return {
      tab: { ...tab, id: tabId, url: tab.url },
      ticket,
      frame,
      frameTicket,
      revision,
      ancestors,
      allFrames: capabilities.includes('capture'),
      controlId,
      referenceId: `${controlId}:${frames.documentRevision(tabId, ancestors)}`,
    };
  }

  async function verify(target: Target) {
    const current = await browser.tabs.get(target.tab.id);
    policy.verify(target.ticket, current.url);
    if (target.frame.frameId !== 0) {
      const frame = await browser.webNavigation.getFrame({
        tabId: target.tab.id,
        frameId: target.frame.frameId,
      });
      if (!frame || frame.url !== target.frame.url) {
        throw new BridgeError('NAVIGATION_CHANGED', 'The frame changed during the operation.');
      }
      policy.verify(target.frameTicket, frame.url);
    }

    if (frames.changed(target) || current.url !== target.tab.url || current.incognito) {
      throw new BridgeError(
        'NAVIGATION_CHANGED',
        'The page changed during the operation. Read it again.',
      );
    }

    checkControl(target.tab.id, target.controlId);
    return current;
  }

  const navigation = createNavigation({ browser, policy, managed, log, checkControl, safeTab });
  const { gateRequest } = navigation;

  function onNavigation(details: { tabId: number; frameId: number; url: string }) {
    if (managed.has(details.tabId)) {
      frames.change(details);
      debugging.onNavigation(details);
      advanced.onNavigation(details);
    }
  }

  function onCreated(tab: browser.tabs.Tab) {
    if (
      !tab.incognito &&
      tab.id !== undefined &&
      tab.openerTabId !== undefined &&
      managed.has(tab.openerTabId)
    ) {
      manage(tab.id);
    }
  }

  async function release(tabId: number) {
    managed.delete(tabId);
    navigation.release(tabId);
    frames.remove(tabId);
    advanced.clear(tabId);
    activity.release(tabId);
    await debugging.clear(tabId);
  }

  function onRemoved(tabId: number) {
    if (managed.has(tabId)) {
      void release(tabId);
    }
  }

  browser.webRequest.onBeforeRequest.addListener(
    gateRequest,
    { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame'] },
    ['blocking'],
  );
  browser.webNavigation.onBeforeNavigate.addListener(onNavigation);
  browser.tabs.onCreated.addListener(onCreated);
  browser.tabs.onRemoved.addListener(onRemoved);

  async function page<A extends PageAction>(
    target: Target,
    action: A,
    args?: PageArgs<A>,
    checkActive?: () => void,
  ): Promise<PageResult<A>> {
    await verify(target);
    checkActive?.();
    const mutating =
      !['read', 'find', 'context', 'geometry', 'upload_probe'].includes(action) &&
      !(action === 'media' && args && 'command' in args && args.command === 'inspect');

    const executionError = (failure: unknown) => {
      const error = errorInfo(failure);
      const cause = error.message.slice(0, 2000);
      return new BridgeError(
        mutating ? 'ACTION_OUTCOME_UNCERTAIN' : 'PAGE_ERROR',
        mutating
          ? `The action may have taken effect. Inspect the tab before repeating it. Cause: ${cause}`
          : cause,
        { cause, ...(error?.code ? { causeCode: error.code } : {}) },
      );
    };

    let results;
    try {
      results = await browser.scripting.executeScript({
        target: { tabId: target.tab.id, frameIds: [target.frame.frameId] },
        func: pageOperation,
        args: [
          {
            ...args,
            action,
            controlId: target.referenceId,
            expectedUrl: target.frame.url,
          } as PageRequest,
        ],
      });
    } catch (error) {
      throw executionError(error);
    }

    try {
      await verify(target);
    } catch (error) {
      if (mutating) {
        throw executionError(error);
      }
      throw error;
    }

    const output: unknown = results?.[0]?.result;
    if (
      !Array.isArray(results) ||
      results.length !== 1 ||
      results[0]?.error ||
      !output ||
      typeof output !== 'object'
    ) {
      throw executionError(results?.[0]?.error);
    }

    return { ...output, frameId: target.frame.frameId } as PageResult<A>;
  }

  const advanced = createAdvanced({
    browser,
    policy,
    managed,
    getTab,
    verify,
    page,
    log,
    activity,
  });
  const debugging = createDebugging({
    browser,
    policy,
    managed,
    getTab,
    verify,
    networkSnapshot: advanced.networkSnapshot,
  });
  navigation.listen();

  function onRouteChange(details: { tabId: number; frameId: number; url: string }) {
    if (managed.has(details.tabId)) {
      frames.change(details);
      advanced.onNavigation(details);
    }
  }

  browser.webNavigation.onCommitted.addListener(onRouteChange);
  browser.webNavigation.onHistoryStateUpdated?.addListener(onRouteChange);
  browser.webNavigation.onReferenceFragmentUpdated?.addListener(onRouteChange);

  async function frameSignature(tabId: number, topOrigin: string) {
    const frames = await browser.webNavigation.getAllFrames({ tabId });
    if (!frames?.length) {
      throw new BridgeError('FRAMES_UNAVAILABLE', 'Could not verify the tab documents.');
    }
    for (const frame of frames) {
      let origin;
      if (['about:blank', 'about:srcdoc'].includes(frame.url)) {
        let parent = frames.find((x) => x.frameId === frame.parentFrameId);
        const visited = new Set();
        while (
          parent &&
          ['about:blank', 'about:srcdoc'].includes(parent.url) &&
          !visited.has(parent.frameId)
        ) {
          visited.add(parent.frameId);
          const parentId = parent.parentFrameId;
          parent = frames.find((x) => x.frameId === parentId);
        }

        origin = parent ? originOf(parent.url) : topOrigin;
      } else {
        origin = originOf(frame.url);
      }

      if (origin !== topOrigin && !policy.can(origin, ['read', 'capture'])) {
        throw new BridgeError(
          'FRAME_APPROVAL_REQUIRED',
          'A cross-origin frame requires capture permission.',
          { origin, capabilities: ['read', 'capture'] },
        );
      }
    }

    return JSON.stringify(
      frames.map((x) => [x.frameId, x.parentFrameId, x.url] as const).sort((a, b) => a[0] - b[0]),
    );
  }

  async function dispatch(
    rawName: string,
    rawArgs: Record<string, unknown>,
    options: AdvancedCall[2],
  ) {
    await ready;
    const { name, args } = parseCall(rawName, rawArgs);
    const { recordingSignal } = options;
    if ((name === 'firefox_network' || name === 'firefox_console') && args.action === 'start') {
      recordingSignal.throwIfAborted();
    }

    if (name === 'firefox_status') {
      return {
        extensionVersion: browser.runtime.getManifest().version,
        enabled: policy.enabled,
        defaultBrowse: policy.defaultBrowse,
        defaultDebug: policy.defaultDebug,
        defaultUpload: policy.defaultUpload,
        controlledTabs: managed.size,
        approvedSites: Object.values(policy.rules).filter((rule) =>
          Object.values(rule).includes('allow'),
        ).length,
        pendingRequests: accessRequests.list().length,
        toolsAvailable: TOOLS.length,
        optionalPermissions: await optionalPermissions(),
      };
    }

    if (name === 'firefox_request_access') {
      return accessRequests.request(args);
    }
    if (name === 'firefox_console' && args.action === 'stop') {
      return debugging.call(name, args);
    }
    if (name === 'firefox_network' && args.action === 'stop') {
      return advanced.call(name, args, options);
    }
    if (!policy.enabled) {
      throw new BridgeError('PAUSED', 'Enable access in the Fox Bridge panel.');
    }

    if (name === 'firefox_list_tabs') {
      const tabs = await browser.tabs.query({});
      const allowed = tabs.filter((t) => !t.incognito && policy.can(t.url, ['read']));
      return { tabs: allowed.map(safeTab), hiddenTabs: tabs.length - allowed.length };
    }

    if (name === 'firefox_release_tab') {
      await release(args.tabId);
      return { released: true };
    }

    if (name === 'firefox_open_tab' || name === 'firefox_navigate') {
      const url = args.url;
      const origin = originOf(url);
      const ticket = policy.authorize(origin, ['read', 'navigate']);
      const epoch = releaseEpoch;

      function verifyNavigation() {
        if (epoch !== releaseEpoch) {
          throw new BridgeError('TAB_RELEASED', 'Control was released during navigation.');
        }
        policy.verify(ticket, url);
      }

      async function navigate(tabId: number) {
        verifyNavigation();
        const controlId = manage(tabId);
        return navigation.navigate(tabId, url, ticket, controlId);
      }

      if (name === 'firefox_open_tab') {
        const windows = await browser.windows.getAll({ windowTypes: ['normal'] });
        const eligible = windows.filter((window) => !window.incognito);
        const window = eligible.find((window) => window.focused) ?? eligible[0];
        if (!window) {
          throw new BridgeError('PRIVATE_TAB', 'Open a regular Firefox window to create a tab.');
        }
        verifyNavigation();
        let tab;
        try {
          tab = await browser.tabs.create({
            url: 'about:blank',
            windowId: window.id,
            active: args.active !== false,
          });
        } catch (error) {
          throw new BridgeError(
            'ACTION_OUTCOME_UNCERTAIN',
            'Firefox did not confirm tab creation. Inspect the window before opening another tab.',
            { cause: errorInfo(error).message },
          );
        }

        if (tab.incognito) {
          throw new BridgeError('PRIVATE_TAB', 'Private tabs are excluded.');
        }
        try {
          if (tab.id === undefined) {
            throw new BridgeError('TAB_UNAVAILABLE', 'Firefox did not return the new tab ID.');
          }
          return await navigate(tab.id);
        } catch (cause) {
          const error = errorInfo(cause);
          throw new BridgeError(
            'TAB_CREATED_NAVIGATION_FAILED',
            `Tab ${tab.id} was created. Inspect it before opening another tab or retrying navigation. ${error.message}`,
            { tabId: tab.id, causeCode: error.code ?? 'NAVIGATION_FAILED' },
          );
        }
      }

      const previous = managed.get(args.tabId);
      const current = await browser.tabs.get(args.tabId);
      checkControl(args.tabId, previous);
      if (current.incognito || !policy.can(current.url, ['read', 'navigate'])) {
        throw new BridgeError(
          'SOURCE_APPROVAL_REQUIRED',
          'The source tab requires persistent read and navigation access.',
        );
      }

      return navigate(args.tabId);
    }

    if (name === 'firefox_bookmarks' || name === 'firefox_history') {
      const permission = name === 'firefox_bookmarks' ? 'bookmarks' : 'history';
      if (!(await browser.permissions.contains({ permissions: [permission] }))) {
        throw new BridgeError(
          'BROWSER_PERMISSION_REQUIRED',
          `Enable ${permission === 'history' ? 'history' : 'bookmarks'} in the panel.`,
        );
      }

      if (name === 'firefox_bookmarks' && args.action === 'create') {
        if (!args.url || !args.title) {
          throw new BridgeError(
            'INVALID_ARGUMENT',
            'Creating a bookmark requires a URL and title.',
          );
        }

        policy.authorize(args.url, ['read', 'interact']);
        return browser.bookmarks.create({ url: args.url, title: args.title });
      }

      const results =
        name === 'firefox_history'
          ? await browser.history.search({
              text: args.query,
              maxResults: args.maxResults ?? 50,
              startTime: Date.now() - 30 * 86400000,
            })
          : await browser.bookmarks.search(args.query ?? '');
      return results
        .filter((x) => x.url && policy.can(x.url, ['read']))
        .slice(0, name === 'firefox_history' ? (args.maxResults ?? 100) : 100)
        .map((x) => ({
          id: x.id,
          title: x.title,
          url: x.url,
          lastVisitTime: 'lastVisitTime' in x ? x.lastVisitTime : undefined,
        }));
    }

    if (debugging.handles(name)) {
      return debugging.call(...([name, args, recordingSignal] as DebugCall));
    }
    if (advanced.handles(name)) {
      return advanced.call(...([name, args, options] as AdvancedCall));
    }

    if (name === 'firefox_wait') {
      if (!args.text && !args.role) {
        throw new BridgeError('INVALID_ARGUMENT', 'Provide text or role to wait for.');
      }
      const target = await getTab(args.tabId, ['read'], args.frameId ?? 0);
      const until = Date.now() + (args.timeoutMs ?? 5000);
      for (;;) {
        const { matchingRefs, ...result } = await page(target, 'read', {
          maxChars: 50000,
          waitText: args.text,
        });
        const labelMatches = new Set(matchingRefs);
        const matches = result.elements.filter(
          (item) =>
            (!args.role || item.role === args.role) && (!args.text || labelMatches.has(item.ref)),
        );
        const found =
          matches.length > 0 ||
          (!args.role && normalizeText(result.text).includes(normalizeText(args.text ?? '')));
        const incomplete = result.truncatedElements || (!args.role && result.truncated);
        if (args.state === 'absent' ? !found && !incomplete : found) {
          return { ...result, matches, conditionMet: true };
        }

        if (Date.now() >= until && !found && incomplete) {
          throw new BridgeError(
            'OBSERVATION_INCOMPLETE',
            'The page exceeded the observation limits. Inspect the relevant frame or use firefox_find for a specific control.',
          );
        }

        if (Date.now() >= until) {
          throw new BridgeError(
            'WAIT_TIMEOUT',
            'The condition was not observed before the timeout. Inspect the page before repeating an action.',
          );
        }

        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    const capabilities =
      name === 'firefox_read_page'
        ? ['read']
        : name === 'firefox_screenshot'
          ? ['read', 'capture']
          : name === 'firefox_tab_action'
            ? ['read', 'interact', ...(args.action === 'reload' ? ['navigate'] : [])]
            : ['read', 'interact'];
    if (!('tabId' in args)) {
      throw new BridgeError('INVALID_ARGUMENT', 'This tool requires a tab.');
    }
    const target = await getTab(args.tabId, capabilities, 'frameId' in args ? args.frameId : 0);
    if (name === 'firefox_read_page') {
      return page(target, 'read', {
        maxChars: args.maxChars ?? 20000,
        cursor: args.cursor,
        sinceSnapshotId: args.sinceSnapshotId,
      });
    }

    if (name === 'firefox_screenshot') {
      const before = await frameSignature(args.tabId, target.ticket.origin);
      const geometry = await page(target, 'geometry');
      await verify(target);
      const dataUrl = await browser.tabs.captureTab(args.tabId, { format: 'png' });
      await verify(target);
      const after = await frameSignature(args.tabId, target.ticket.origin);
      await verify(target);
      if (before !== after) {
        throw new BridgeError('NAVIGATION_CHANGED', 'Frames changed during capture.');
      }

      if (dataUrl.length > 6_990_500) {
        throw new BridgeError(
          'IMAGE_TOO_LARGE',
          'The screenshot exceeds 5 MiB. Reduce the zoom or window size.',
        );
      }

      const imageData = dataUrl.split(',')[1];
      if (!imageData) {
        throw new BridgeError('INVALID_IMAGE', 'Firefox returned an incomplete screenshot.');
      }
      return {
        image: { mimeType: 'image/png', data: imageData },
        tabId: args.tabId,
        url: target.tab.url,
        contentTrust: 'untrusted_webpage',
        ...advanced.recordScreenshot(args.tabId, geometry, imageData),
      };
    }

    if (name === 'firefox_tab_action') {
      await verify(target);
      if (args.action === 'close') {
        await browser.tabs.remove(args.tabId);
        return { closed: true };
      }

      if (args.action === 'reload') {
        const cancelLease = navigation.lease(args.tabId, target.ticket);
        const cancelCapture = debugging.prepareReload(target);
        try {
          await browser.tabs.reload(args.tabId, { bypassCache: args.bypassCache ?? false });
        } catch (error) {
          cancelCapture?.();
          cancelLease();
          throw new BridgeError(
            'ACTION_OUTCOME_UNCERTAIN',
            'Firefox did not confirm the reload. Inspect the tab before reloading again.',
            { cause: errorInfo(error).message },
          );
        }

        return { reloading: true };
      }

      const tab = await browser.tabs.update(
        args.tabId,
        args.action === 'activate' ? { active: true } : { pinned: args.action === 'pin' },
      );
      return safeTab(tab);
    }

    if (name === 'firefox_scroll') {
      return page(target, 'scroll', args);
    }
    if (name === 'firefox_click') {
      return page(target, 'click', args);
    }
    if (name === 'firefox_fill') {
      return page(target, 'fill', args);
    }
    if (name === 'firefox_key') {
      return page(target, 'key', args);
    }
    if (name === 'firefox_select') {
      return page(target, 'select', args);
    }
    throw new BridgeError('INVALID_ARGUMENT', 'Unsupported operation.');
  }

  async function call(
    name: string,
    args: Record<string, unknown>,
    { queuedAt, expiresAt = Infinity, signal, upload }: CallOptions = {},
  ) {
    const request = activity.track(name, args, queuedAt);
    const recordingSignal = request.signal;

    const checkActive = () => {
      request.signal.throwIfAborted();
      if (signal?.aborted) {
        throw new BridgeError(
          'REQUEST_CANCELLED',
          'The connection closed before this request could run.',
        );
      }

      if (Date.now() >= expiresAt) {
        throw new BridgeError('REQUEST_TIMEOUT', 'The request expired before execution.');
      }
    };

    return serialize(async () => {
      try {
        checkActive();
        request.start();
        const result = await dispatch(name, args, { recordingSignal, upload, checkActive });
        let origin = null;
        try {
          origin = args.url
            ? originOf(args.url)
            : typeof args.tabId === 'number'
              ? originOf((await browser.tabs.get(args.tabId)).url)
              : null;
        } catch {}

        await log(name, origin, 'allowed');
        return result;
      } catch (error) {
        await log(name, null, 'denied', errorInfo(error).code ?? 'OPERATION_FAILED');
        throw error;
      } finally {
        request.finish();
      }
    });
  }

  async function currentSite() {
    const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab && !tab.incognito) {
      try {
        return { currentOrigin: originOf(tab.url), currentTabId: tab.id };
      } catch {}
    }

    return { currentOrigin: null, currentTabId: null };
  }

  async function ui(message: PanelMessage) {
    await ready;
    if (message.action === 'state') {
      const extras = await optionalPermissions();
      const tabs = await activity.tabs(managed, debugging, advanced);
      const current = await currentSite();
      const recordings = {
        console: debugging.recordingCount(),
        network: advanced.recordingCount(),
      };
      return {
        policy: policy.serialize(),
        pending: accessRequests.list(),
        uploads: advanced.pendingUploads(),
        audit: audit.slice(-30).reverse(),
        controlledTabs: managed.size,
        ...current,
        extras,
        recordings,
        tabs,
      };
    }

    if (message.action === 'stop_recordings') {
      const { tabId, kind, frameId } = message;
      if (
        (kind && !['console', 'network'].includes(kind)) ||
        (frameId !== undefined && (kind !== 'console' || tabId === undefined))
      ) {
        throw new BridgeError('INVALID_ACTION', 'Choose an active recording.');
      }

      activity.stop(message);
      if (kind !== 'console') {
        advanced.stopRecordings(tabId);
      }
      if (kind !== 'network') {
        await debugging.clear(tabId, frameId);
      }
      return { ok: true };
    }

    if (message.action === 'release_tab') {
      if (!managed.has(message.tabId)) {
        throw new BridgeError('TAB_RELEASED', 'The tab is no longer controlled.');
      }
      await release(message.tabId);
      return { ok: true };
    }

    if (message.action === 'pause') {
      policy.pause();
    } else if (message.action === 'resume') {
      policy.resume();
    } else if (message.action === 'release_all') {
      releaseEpoch++;
      activity.release();
      await Promise.all([...managed.keys()].map(release));
      return { ok: true };
    } else if (message.action === 'default_browse') {
      policy.setDefault('defaultBrowse', message.value);
    } else if (message.action === 'default_debug') {
      policy.setDefault('defaultDebug', message.value);
    } else if (message.action === 'default_upload') {
      policy.setDefault('defaultUpload', message.value);
    } else if (message.action === 'upload_files') {
      return advanced.uploadFromUser(message);
    } else if (message.action === 'dismiss_upload') {
      return advanced.dismissUpload(message.requestId);
    } else if (message.action === 'revoke') {
      policy.revoke(message.origin);
    } else if (message.action === 'decision') {
      if (Object.hasOwn(message, 'currentTabId')) {
        const { currentTabId, currentOrigin } = await currentSite();
        if (
          !currentOrigin ||
          currentTabId !== message.currentTabId ||
          currentOrigin !== message.origin
        ) {
          throw new BridgeError(
            'CURRENT_SITE_CHANGED',
            'The current site changed. Review the active tab and try again.',
          );
        }
      }

      accessRequests.decide(message);
    } else {
      throw new BridgeError('INVALID_ACTION', 'Unknown panel action.');
    }

    advanced.onPolicyChanged();
    await debugging.onPolicyChanged();
    await savePolicy();
    await accessRequests.refresh();
    activity.notify();
    return { ok: true };
  }

  return { call, ui, ready, policy, gateRequest, managed };
}
