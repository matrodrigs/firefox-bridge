import { createDownloads } from './downloads.ts';
import { BridgeError, originOf } from './policy.ts';
import type { ToolArgs, ToolName } from './tool-types.ts';
import type { ControllerHooks, Geometry, UploadSource } from './types.ts';
import { createUploads } from './uploads.ts';

const NAMES = [
  'firefox_frames',
  'firefox_point',
  'firefox_find',
  'firefox_context',
  'firefox_media',
  'firefox_tab_group',
  'firefox_download',
  'firefox_downloads',
  'firefox_upload',
  'firefox_upload_status',
  'firefox_network',
  'firefox_tab_history',
] as const satisfies readonly ToolName[];

type AdvancedName = (typeof NAMES)[number];
type CallOptions = { recordingSignal: AbortSignal; upload?: UploadSource; checkActive: () => void };

export type AdvancedCall = {
  [K in AdvancedName]: [name: K, args: ToolArgs<K>, options: CallOptions];
}[AdvancedName];

type Screenshot = {
  tabId: number;
  observation: Geometry;
  imageWidth: number;
  imageHeight: number;
  version: number;
  expires: number;
};

type RequestDetails = Pick<
  browser.webRequest._OnBeforeRequestDetails,
  'tabId' | 'incognito' | 'url' | 'type' | 'requestId' | 'method' | 'timeStamp'
> & { statusCode?: number; error?: string; fromCache?: boolean };

type RequestState = 'pending' | 'completed' | 'redirected' | 'failed';

type NetworkEntry = Pick<RequestDetails, 'url' | 'type' | 'requestId' | 'method' | 'fromCache'> & {
  origin: string;
  time: number;
  startedAt: number | null;
  endedAt?: number;
  status: number | null;
  error: string | null;
  durationMs: number | null;
  state: RequestState;
};

type NetworkSession = {
  origin: string;
  entries: NetworkEntry[];
  version: number;
  expires: number;
  dropped: number;
};

type NetworkFilter = Partial<ToolArgs<'firefox_network'>> & { origin?: string };

export type NetworkSnapshot = {
  recording: boolean;
  expires: number | null;
  dropped: number;
  entries: NetworkEntry[];
  truncated: boolean;
  source: 'webRequest';
};

export function createAdvanced({
  browser,
  policy,
  managed,
  getTab,
  verify,
  page,
  log,
  activity,
}: ControllerHooks) {
  const images = new Map<string, Screenshot>();
  const downloads = createDownloads({ browser, policy, optional });
  const uploads = createUploads({
    policy,
    managed,
    getTab,
    verify,
    page,
    log,
    activity,
    downloads,
  });
  const network = new Map<number, NetworkSession>();

  function recordRequest(
    details: RequestDetails,
    stage: Exclude<RequestState, 'pending'> | 'start' = 'start',
  ) {
    const session = network.get(details.tabId);
    if (!session) {
      return;
    }

    if (
      session.expires <= Date.now() ||
      session.version !== policy.version ||
      !managed.has(details.tabId) ||
      !policy.can(session.origin, ['read', 'debug'])
    ) {
      network.delete(details.tabId);
      return;
    }

    if (details.incognito) {
      return;
    }
    let origin;
    try {
      origin = originOf(details.url);
    } catch {
      return;
    }

    if (!policy.can(origin, ['read', 'debug'])) {
      return;
    }
    const url = new URL(details.url);
    let item = session.entries.find(
      (x) => x.requestId === details.requestId && x.url === url.origin + url.pathname,
    );
    if (!item) {
      item = {
        requestId: details.requestId,
        origin,
        url: url.origin + url.pathname,
        method: details.method,
        type: details.type,
        time: details.timeStamp,
        startedAt: stage === 'start' ? details.timeStamp : null,
        status: null,
        error: null,
        durationMs: null,
        state: 'pending',
      };
      session.entries.push(item);
      if (session.entries.length > 300) {
        session.entries.shift();
        session.dropped++;
      }
    }

    if (stage !== 'start') {
      item.status = details.statusCode ?? null;
      item.error = details.error ?? null;
      item.endedAt = details.timeStamp;
      item.durationMs =
        item.startedAt !== null
          ? Math.max(0, Math.round((details.timeStamp - item.startedAt) * 100) / 100)
          : null;
      item.fromCache = details.fromCache === true;
      item.state = stage;
    }
  }

  browser.webRequest.onBeforeRequest.addListener(recordRequest, { urls: ['<all_urls>'] });
  for (const [name, stage] of [
    ['onCompleted', 'completed'],
    ['onErrorOccurred', 'failed'],
    ['onBeforeRedirect', 'redirected'],
  ] as const) {
    browser.webRequest[name]?.addListener(
      (details: RequestDetails) => recordRequest(details, stage),
      {
        urls: ['<all_urls>'],
      },
    );
  }

  function networkSnapshot(tabId: number, args: NetworkFilter = {}): NetworkSnapshot {
    let session = network.get(tabId);
    if (
      session &&
      (session.expires <= Date.now() ||
        session.version !== policy.version ||
        (args.origin && session.origin !== args.origin))
    ) {
      network.delete(tabId);
      session = undefined;
    }

    if (args.action === 'clear' && session) {
      session.entries = [];
      session.dropped = 0;
    }
    const entries = (session?.entries ?? []).filter(
      (x) =>
        policy.can(x.origin, ['read', 'debug']) &&
        (!args.type || x.type === args.type) &&
        (args.statusMin === undefined || (x.status !== null && x.status >= args.statusMin)) &&
        (!args.errorsOnly || x.error || (x.status !== null && x.status >= 400)),
    );
    return {
      recording: !!session,
      expires: session?.expires ?? null,
      dropped: session?.dropped ?? 0,
      entries: entries.slice(-(args.maxResults ?? 100)),
      truncated: entries.length > (args.maxResults ?? 100),
      source: 'webRequest',
    };
  }

  async function optional(permission: 'downloads' | 'tabGroups') {
    if (!(await browser.permissions.contains({ permissions: [permission] }))) {
      throw new BridgeError(
        'BROWSER_PERMISSION_REQUIRED',
        `Enable ${permission} in the Fox Bridge panel.`,
      );
    }
  }

  async function authorizedTabs(ids: number[], capabilities: string[]) {
    if (!ids?.length) {
      throw new BridgeError('INVALID_ARGUMENT', 'Provide tab IDs.');
    }
    const targets = [];
    for (const id of ids) {
      targets.push(await getTab(id, capabilities));
    }
    for (const target of targets) {
      await verify(target);
    }
    return targets;
  }

  async function group(args: ToolArgs<'firefox_tab_group'>) {
    await optional('tabGroups');
    if (!browser.tabGroups || !browser.tabs.group) {
      throw new BridgeError(
        'UNSUPPORTED_API',
        'This Firefox version does not expose tab groups to extensions.',
      );
    }

    if (args.action === 'list') {
      const groups = await browser.tabGroups.query({});
      const result = [];
      for (const group of groups) {
        const tabs = await browser.tabs.query({ groupId: group.id });
        if (
          !tabs.length ||
          tabs.some((t) => t.incognito || !t.url || !policy.can(t.url, ['read']))
        ) {
          continue;
        }

        result.push({ ...group, tabIds: tabs.map((t) => t.id) });
      }

      return { groups: result, hiddenGroups: groups.length - result.length };
    }

    let ids = args.tabIds;
    if (args.groupId !== undefined) {
      const members = await browser.tabs.query({ groupId: args.groupId });
      if (!members.length) {
        throw new BridgeError('GROUP_MISSING', 'Group not found.');
      }
      const memberIds = members.map((tab) => {
        if (tab.id === undefined) {
          throw new BridgeError('GROUP_MISSING', 'A group member is no longer available.');
        }
        return tab.id;
      });
      await authorizedTabs(memberIds, ['read', 'interact']);
      if (!ids) {
        ids = memberIds;
      }
    }

    if (!ids) {
      throw new BridgeError('INVALID_ARGUMENT', 'Provide tab IDs.');
    }
    const targets = await authorizedTabs(ids, ['read', 'interact']);
    if (new Set(targets.map((t) => t.tab.windowId)).size !== 1) {
      throw new BridgeError('INVALID_ARGUMENT', 'Tabs must belong to the same window.');
    }
    if (args.action === 'ungroup') {
      await browser.tabs.ungroup(ids);
      return { ungrouped: ids };
    }
    let groupId = args.groupId;
    if (args.action === 'create') {
      groupId = await browser.tabs.group({
        tabIds: ids,
        ...(groupId !== undefined ? { groupId } : {}),
      });
    }

    if (groupId === undefined) {
      throw new BridgeError('INVALID_ARGUMENT', 'Provide a group ID.');
    }
    const properties = Object.fromEntries(
      (['title', 'color', 'collapsed'] as const)
        .filter((key) => args[key] !== undefined)
        .map((key) => [key, args[key]]),
    );
    if (Object.keys(properties).length) {
      return browser.tabGroups.update(groupId, properties);
    }
    return { groupId, tabIds: ids };
  }

  async function call(...[name, args, options]: AdvancedCall) {
    if (name === 'firefox_network' && args.action === 'stop') {
      network.delete(args.tabId);
      return { recording: false, stopped: true };
    }
    const { recordingSignal, upload, checkActive } = options;
    if (name === 'firefox_tab_group') {
      return group(args);
    }
    if (name === 'firefox_download') {
      return downloads.call(name, args, checkActive);
    }
    if (name === 'firefox_downloads') {
      return downloads.call(name, args, checkActive);
    }
    if (name === 'firefox_upload') {
      return uploads.call(name, args, upload, checkActive);
    }
    if (name === 'firefox_upload_status') {
      return uploads.call(name, args, upload, checkActive);
    }

    if (name === 'firefox_frames') {
      const target = await getTab(args.tabId, ['read']);
      const frames = await browser.webNavigation.getAllFrames({ tabId: args.tabId });
      await verify(target);
      return {
        frames: frames
          .filter((f) => {
            try {
              const origin = originOf(f.url);
              return origin === target.ticket.origin || policy.can(origin, ['read']);
            } catch {
              return false;
            }
          })
          .map((f) => ({ frameId: f.frameId, parentFrameId: f.parentFrameId, url: f.url })),
      };
    }

    if (name === 'firefox_network') {
      const target = await getTab(args.tabId, ['read', 'debug'], 0, {
        continuousDebug: args.action === 'start',
      });
      await verify(target);
      if (args.action === 'start') {
        recordingSignal.throwIfAborted();
        for (const [id, session] of network) {
          if (session.expires <= Date.now()) {
            network.delete(id);
          }
        }

        if (!network.has(args.tabId) && network.size >= 20) {
          throw new BridgeError(
            'TOO_MANY_SESSIONS',
            'Stop another network recording before starting a new one.',
          );
        }

        network.set(args.tabId, {
          origin: target.ticket.origin,
          entries: [],
          version: policy.version,
          expires: Date.now() + 900000,
          dropped: 0,
        });
      }

      return networkSnapshot(args.tabId, { ...args, origin: target.ticket.origin });
    }

    if (name === 'firefox_point') {
      const image = images.get(args.screenshotId);
      images.delete(args.screenshotId);
      if (
        !image ||
        image.tabId !== args.tabId ||
        image.expires < Date.now() ||
        image.version !== policy.version
      ) {
        throw new BridgeError(
          'STALE_SCREENSHOT',
          'Capture the tab again before using coordinates.',
        );
      }

      if (args.x >= image.imageWidth || args.y >= image.imageHeight) {
        throw new BridgeError('INVALID_COORDINATE', 'The point is outside the image.');
      }
      const target = await getTab(args.tabId, ['read', 'interact']);
      return page(target, 'point', {
        command: args.action,
        x: (args.x * image.observation.width) / image.imageWidth,
        y: (args.y * image.observation.height) / image.imageHeight,
        observation: image.observation,
      });
    }

    if (name === 'firefox_tab_history') {
      const target = await getTab(args.tabId, ['read', 'navigate']);
      await verify(target);
      await browser.tabs[args.direction === 'back' ? 'goBack' : 'goForward'](args.tabId);
      return { performed: args.direction, readAgain: true };
    }

    const target = await getTab(
      args.tabId,
      name === 'firefox_media' && args.action !== 'inspect' ? ['read', 'interact'] : ['read'],
      args.frameId ?? 0,
    );
    if (name === 'firefox_context') {
      return page(target, 'context');
    }
    if (name === 'firefox_media') {
      return page(target, 'media', { command: args.action, index: args.index, time: args.time });
    }
    if (name === 'firefox_find') {
      return page(target, 'find', args);
    }
    throw new BridgeError('UNKNOWN_TOOL', 'Unknown tool.');
  }

  return {
    handles: (name: string): name is AdvancedName => NAMES.some((item) => item === name),
    call,
    pendingUploads: uploads.pendingUploads,
    uploadFromUser: uploads.uploadFromUser,
    dismissUpload: uploads.dismissUpload,
    networkSnapshot,
    networkRecordings: () =>
      [...network]
        .filter(([, item]) => item.expires > Date.now())
        .map(([tabId, { expires }]) => ({ tabId, expires })),
    recordingCount: () => [...network.values()].filter((item) => item.expires > Date.now()).length,
    stopRecordings: (tabId?: number) =>
      tabId === undefined ? network.clear() : network.delete(tabId),
    onPolicyChanged() {
      for (const [id, session] of network) {
        if (!managed.has(id) || !policy.can(session.origin, ['read', 'debug'])) {
          network.delete(id);
        } else {
          session.version = policy.version;
          session.entries = session.entries.filter((item) =>
            policy.can(item.origin, ['read', 'debug']),
          );
        }
      }

      images.clear();
      uploads.onPolicyChanged();
      downloads.onPolicyChanged();
    },
    clear(tabId?: number) {
      for (const id of network.keys()) {
        if (tabId === undefined || id === tabId) {
          network.delete(id);
        }
      }

      for (const [id, item] of images) {
        if (tabId === undefined || item.tabId === tabId) {
          images.delete(id);
        }
      }

      uploads.clear(tabId);
    },
    onNavigation(details: { tabId: number; frameId: number; url: string }) {
      for (const [id, item] of images) {
        if (item.tabId === details.tabId) {
          images.delete(id);
        }
      }

      uploads.onNavigation(details);
      const session = network.get(details.tabId);
      if (session && details.frameId === 0) {
        try {
          if (originOf(details.url) !== session.origin) {
            network.delete(details.tabId);
          }
        } catch {
          network.delete(details.tabId);
        }
      }
    },
    recordScreenshot(tabId: number, observation: Geometry, data: string) {
      const bytes = Uint8Array.from(atob(data.slice(0, 64)), (c) => c.charCodeAt(0));
      const view = new DataView(bytes.buffer);
      const imageWidth = view.getUint32(16);
      const imageHeight = view.getUint32(20);
      const id = crypto.randomUUID();
      if (images.size > 50) {
        images.clear();
      }
      images.set(id, {
        tabId,
        observation,
        imageWidth,
        imageHeight,
        version: policy.version,
        expires: Date.now() + 60000,
      });
      return {
        screenshotId: id,
        width: imageWidth,
        height: imageHeight,
        coordinateSpace: 'image_pixels',
      };
    },
  };
}
