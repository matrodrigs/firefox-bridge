import type { createAdvanced } from './advanced.ts';
import { consoleOperation } from './console-page.ts';
import { debugPageOperation } from './debug-page.ts';
import { diagnosis } from './diagnose.ts';
import { BridgeError, originOf } from './policy.ts';
import type { ToolArgs, ToolName } from './tool-types.ts';
import type { ControllerHooks, Target } from './types.ts';

const NAMES = [
  'firefox_console',
  'firefox_inspect',
  'firefox_performance',
  'firefox_diagnose',
] as const satisfies readonly ToolName[];

const LEVELS = ['log', 'info', 'warn', 'error', 'debug', 'exception', 'rejection'];
type DebugName = (typeof NAMES)[number];

export type DebugCall = {
  [K in DebugName]: [name: K, args: ToolArgs<K>, recordingSignal?: AbortSignal];
}[DebugName];

type DebugHooks = Pick<ControllerHooks, 'browser' | 'policy' | 'managed' | 'getTab' | 'verify'> &
  Pick<ReturnType<typeof createAdvanced>, 'networkSnapshot'>;

type Navigation = { tabId: number; frameId: number; url: string; documentId?: string };
type Reload = { deadline: number; phase: 'requested' | 'navigating' | 'installing' };

type Session = Navigation & {
  id: string;
  origin: string;
  topOrigin: string;
  version: number;
  expires: number;
  reload?: Reload;
};

export type ConsoleSnapshot = {
  recording: boolean;
  pendingReload?: boolean;
  expires?: number;
  dropped?: number;
  frameId?: number;
  contentTrust: 'untrusted_webpage';
  source?: 'page_instrumentation';
  entries: {
    sequence: number | null;
    time: number | null;
    level: string;
    text: string;
    source?: string | null;
    line?: number | null;
    column?: number | null;
    stack?: string;
  }[];
};

function documentId(result: object) {
  return 'documentId' in result && typeof result.documentId === 'string'
    ? result.documentId
    : undefined;
}

export function createDebugging({
  browser,
  policy,
  managed,
  getTab,
  verify,
  networkSnapshot,
}: DebugHooks) {
  const sessions = new Map<string, Session>();
  const keyOf = (tabId: number, frameId = 0) => `${tabId}:${frameId}`;
  const expired = (session: Session) => (session.reload?.deadline ?? session.expires) <= Date.now();

  async function inject<Q extends { action: string }, R extends object>(
    target: Target,
    func: (request: Q) => R,
    args: Q,
    world: browser.scripting.ExecutionWorld = 'ISOLATED',
    recordingSignal?: AbortSignal,
  ) {
    await verify(target);
    recordingSignal?.throwIfAborted();
    const result = await browser.scripting.executeScript({
      target: { tabId: target.tab.id, frameIds: [target.frame.frameId] },
      world,
      func,
      injectImmediately: args.action === 'start',
      args: [args],
    });
    await verify(target);
    const injection = result[0];
    if (result.length !== 1 || !injection || injection.error || !injection.result) {
      throw new BridgeError('DEBUG_ERROR', injection?.error?.message ?? 'The debug query failed.');
    }
    return {
      ...injection.result,
      ...(world === 'MAIN' ? { documentId: documentId(injection) } : {}),
    };
  }

  async function stopSession(session: Session) {
    const key = keyOf(session.tabId, session.frameId);
    if (sessions.get(key) === session) {
      sessions.delete(key);
    }
    if (session.reload?.phase === 'navigating') {
      return;
    }
    try {
      await browser.scripting.executeScript({
        target: { tabId: session.tabId, frameIds: [session.frameId] },
        world: 'MAIN',
        func: consoleOperation,
        args: [{ action: 'stop', sessionId: session.id, expectedUrl: session.url }],
      });
    } catch {}
  }

  async function clear(tabId?: number, frameId?: number) {
    const targets = [...sessions.values()].filter(
      (x) =>
        (tabId === undefined || x.tabId === tabId) &&
        (frameId === undefined || x.frameId === frameId),
    );
    await Promise.all(targets.map(stopSession));
  }

  function prepareReload(target: Target) {
    const key = keyOf(target.tab.id);
    const session = sessions.get(key);
    if (!session || session.reload || session.url !== target.tab.url || expired(session)) {
      return;
    }
    const reload: Reload = {
      deadline: Math.min(session.expires, Date.now() + 15000),
      phase: 'requested',
    };
    session.reload = reload;
    return () => {
      const current = sessions.get(key);
      if (current?.reload !== reload) {
        return;
      }

      if (reload.phase === 'requested') {
        delete current.reload;
      } else {
        void stopSession(current);
      }
    };
  }

  function onRouteChanged({ tabId, frameId, url, documentId }: Navigation) {
    const session = sessions.get(keyOf(tabId, frameId));
    if (!session || session.reload || !managed.has(tabId)) {
      return;
    }

    if (
      (session.documentId && documentId && session.documentId !== documentId) ||
      !policy.can(url, ['read', 'debug']) ||
      originOf(url) !== session.origin ||
      expired(session)
    ) {
      return void stopSession(session);
    }

    session.url = url;
  }

  browser.webNavigation.onHistoryStateUpdated?.addListener(onRouteChanged);
  browser.webNavigation.onReferenceFragmentUpdated?.addListener(onRouteChanged);

  function onNavigation({ tabId, frameId, url }: Navigation) {
    if (frameId !== 0) {
      return void clear(tabId, frameId);
    }
    const key = keyOf(tabId);
    const session = sessions.get(key);
    void clear(tabId);
    if (session?.reload?.phase === 'requested' && session.url === url && !expired(session)) {
      session.reload.phase = 'navigating';
      sessions.set(key, { ...session, id: crypto.randomUUID() });
    }
  }

  browser.webNavigation.onCommitted.addListener(async ({ tabId, frameId, url, transitionType }) => {
    if (frameId !== 0) {
      return;
    }
    const key = keyOf(tabId);
    const session = sessions.get(key);
    if (session?.reload?.phase !== 'navigating') {
      return;
    }

    if (
      transitionType !== 'reload' ||
      url !== session.url ||
      expired(session) ||
      session.version !== policy.version ||
      !managed.has(tabId) ||
      !policy.can(url, ['read', 'debug'])
    ) {
      sessions.delete(key);
      return;
    }

    session.reload.phase = 'installing';
    try {
      const [result] = await browser.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        world: 'MAIN',
        injectImmediately: true,
        func: consoleOperation,
        args: [
          { action: 'start', sessionId: session.id, expectedUrl: url, expires: session.expires },
        ],
      });
      if (
        result?.result?.recording &&
        sessions.get(key) === session &&
        !expired(session) &&
        session.version === policy.version &&
        managed.has(tabId)
      ) {
        session.documentId = documentId(result);
        delete session.reload;
        return;
      }
    } catch {}

    await stopSession(session);
  });

  function resourceTimings<T extends { url: string | null }>(
    items: T[],
    frameOrigin: string,
    limit = 100,
  ) {
    const access = new Map([[frameOrigin, true]]);
    const resources = [];
    let hiddenResources = 0,
      truncated = false;
    for (const item of items.toReversed()) {
      const origin = item.url && originOf(item.url);
      if (origin && !access.has(origin)) {
        try {
          if (resources.length < limit) {
            policy.authorize(origin, ['read', 'debug']);
          } else {
            policy.check(origin, ['read', 'debug']);
          }

          access.set(origin, true);
        } catch (error) {
          if (
            !(error instanceof BridgeError) ||
            !['APPROVAL_REQUIRED', 'SITE_BLOCKED'].includes(error.code)
          ) {
            throw error;
          }

          access.set(origin, false);
        }
      }

      if (!origin || !access.get(origin)) {
        hiddenResources++;
      } else if (resources.length < limit) {
        resources.push(item);
      } else {
        truncated = true;
      }
    }

    return { resources: resources.reverse(), hiddenResources, truncated };
  }

  async function call(...[name, args, recordingSignal]: DebugCall) {
    if (name === 'firefox_console' && args.action === 'stop') {
      const existing = sessions.get(keyOf(args.tabId, args.frameId));
      if (existing) {
        await stopSession(existing);
      }
      return { recording: false, entries: [] };
    }

    const frameId = name === 'firefox_diagnose' ? 0 : (args.frameId ?? 0);
    const target = await getTab(args.tabId, ['read', 'debug'], frameId, {
      continuousDebug: name === 'firefox_console' && args.action === 'start',
    });
    const document = { expectedUrl: target.frame.url, controlId: target.referenceId };
    if (name === 'firefox_inspect') {
      if (
        args.selector
          ? args.ref !== undefined || args.snapshotId !== undefined
          : !args.ref || !args.snapshotId
      ) {
        throw new BridgeError('INVALID_ARGUMENT', 'Use selector or the snapshotId/ref pair.');
      }

      return {
        ...(await inject(target, debugPageOperation, { ...args, ...document, action: 'inspect' })),
        frameId,
      };
    }

    if (name === 'firefox_performance') {
      const result = await inject(target, debugPageOperation, {
        ...document,
        action: 'performance',
      });
      if (!('resources' in result) || !result.resources) {
        throw new BridgeError('DEBUG_ERROR', 'Performance data is unavailable.');
      }
      return {
        ...result,
        ...resourceTimings(result.resources, target.frameTicket.origin, args.maxResults),
        frameId: target.frame.frameId,
      };
    }

    if (name === 'firefox_diagnose') {
      const { tabId, maxResults: limit = 10 } = args;
      const result = await inject(target, debugPageOperation, { ...document, action: 'diagnose' });
      if (!('page' in result) || !result.page || !result.resources) {
        throw new BridgeError('DEBUG_ERROR', 'Page information is unavailable.');
      }
      const { page, ...timings } = result;
      const session = sessions.get(keyOf(tabId));
      const logs = await consoleQuery(target, {
        tabId,
        action: 'read',
        levels: ['warn', 'error', 'exception', 'rejection'],
        maxResults: 200,
      });
      await verify(target);
      if (
        logs.recording &&
        (!session || sessions.get(keyOf(tabId)) !== session || expired(session))
      ) {
        throw new BridgeError('DEBUG_SESSION_ENDED', 'Recording stopped during diagnosis.');
      }

      const network = networkSnapshot(tabId, {
        origin: target.ticket.origin,
        errorsOnly: true,
        maxResults: limit,
      });
      const performance = {
        ...timings,
        ...resourceTimings(timings.resources, target.frameTicket.origin, limit),
      };
      return diagnosis({
        tabId,
        page: { ...page, title: cleanText(page.title) },
        logs,
        network,
        performance,
        limit,
      });
    }

    return consoleQuery(target, args, recordingSignal);
  }

  async function consoleQuery(
    target: Target,
    args: ToolArgs<'firefox_console'>,
    recordingSignal?: AbortSignal,
  ): Promise<ConsoleSnapshot> {
    const key = keyOf(args.tabId, args.frameId);
    let session = sessions.get(key);
    if (
      session &&
      (session.origin !== target.frameTicket.origin ||
        session.topOrigin !== target.ticket.origin ||
        session.version !== policy.version ||
        expired(session) ||
        !managed.has(args.tabId))
    ) {
      await stopSession(session);
      session = undefined;
    }

    if (session?.reload) {
      return {
        recording: false,
        pendingReload: true,
        entries: [],
        contentTrust: 'untrusted_webpage',
      };
    }

    if (args.action === 'start') {
      if (session) {
        await stopSession(session);
      }
      await Promise.all([...sessions.values()].filter(expired).map(stopSession));
      recordingSignal?.throwIfAborted();
      if (sessions.size >= 20) {
        throw new BridgeError(
          'TOO_MANY_SESSIONS',
          'Stop another recording before starting a new one.',
        );
      }

      session = {
        id: crypto.randomUUID(),
        tabId: args.tabId,
        frameId: target.frame.frameId,
        url: target.frame.url,
        origin: target.frameTicket.origin,
        topOrigin: target.ticket.origin,
        version: policy.version,
        expires: Date.now() + 900000,
      };
      sessions.set(key, session);
    }

    if (!session) {
      return { recording: false, entries: [], contentTrust: 'untrusted_webpage' };
    }
    let result;
    try {
      result = await inject(
        target,
        consoleOperation,
        { ...args, sessionId: session.id, expires: session.expires, expectedUrl: target.frame.url },
        'MAIN',
        recordingSignal,
      );
      if (sessions.get(key) !== session || !managed.has(args.tabId)) {
        throw new BridgeError(
          'DEBUG_SESSION_ENDED',
          'Recording was stopped while the request was in flight.',
        );
      }

      if (session.documentId && result.documentId !== session.documentId) {
        throw new BridgeError(
          'DEBUG_SESSION_ENDED',
          'The recorded document changed. Start a new recording.',
        );
      }

      session.documentId = result.documentId;
      session.url = target.frame.url;
    } catch (error) {
      if (
        error instanceof BridgeError &&
        error.code === 'NAVIGATION_CHANGED' &&
        args.action === 'read' &&
        sessions.get(key) === session &&
        session.url !== target.frame.url &&
        !expired(session) &&
        session.version === policy.version
      ) {
        throw error;
      }

      await stopSession(session);
      if (error instanceof BridgeError && error.code === 'TAB_RELEASED') {
        throw new BridgeError(
          'DEBUG_SESSION_ENDED',
          'Recording stopped when control of the tab was released.',
        );
      }

      throw error;
    }

    if (result.recording !== true || expired(session)) {
      await stopSession(session);
      return { recording: false, entries: [], contentTrust: 'untrusted_webpage' };
    }
    const entries = Array.isArray(result.entries)
      ? result.entries
          .slice(-200)
          .filter(
            (x) =>
              x &&
              LEVELS.includes(x.level) &&
              (!x.source || policy.can(x.source, ['read', 'debug'])),
          )
          .map((x) => ({
            sequence: Number.isSafeInteger(x.sequence) ? x.sequence : null,
            time: Number.isFinite(x.time) ? x.time : null,
            level: x.level,
            text: cleanText(x.text),
            ...(x.level === 'exception' || x.level === 'rejection'
              ? { stack: cleanStack(x.stack) }
              : {}),
            ...(typeof x.source === 'string'
              ? {
                  source: cleanSource(x.source),
                  line: Number.isSafeInteger(x.line) ? x.line : null,
                  column: Number.isSafeInteger(x.column) ? x.column : null,
                }
              : {}),
          }))
          .filter((x) => !args.levels || args.levels.includes(x.level))
          .slice(-(args.maxResults ?? 100))
      : [];
    const dropped = result.dropped ?? 0;
    return {
      recording: true,
      expires: session.expires,
      dropped: Number.isSafeInteger(dropped) && dropped >= 0 ? dropped : 0,
      entries,
      frameId: session.frameId,
      contentTrust: 'untrusted_webpage',
      source: 'page_instrumentation',
    };
  }

  function cleanSource(value: string) {
    try {
      const url = new URL(value);
      return policy.can(value, ['read', 'debug'])
        ? (url.origin + url.pathname).slice(0, 2000)
        : null;
    } catch {
      return null;
    }
  }

  function cleanText(value: unknown) {
    if (typeof value !== 'string') {
      return '';
    }
    return value
      .slice(0, 2000)
      .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => cleanSource(url) ?? '[hidden URL]')
      .slice(0, 2000);
  }

  function cleanStack(value: unknown) {
    if (typeof value !== 'string') {
      return;
    }
    const frames = [];
    for (const line of value.slice(0, 1000).split('\n', 8)) {
      const match = /^([^@]*)@(https?:\/\/\S+):(\d+):(\d+)$/.exec(line);
      if (!match) {
        continue;
      }
      const source = cleanSource(match[2] ?? '');
      if (source) {
        frames.push(cleanText(match[1] ?? '') + '@' + source + ':' + match[3] + ':' + match[4]);
      }
    }

    return frames.join('\n').slice(0, 1000) || undefined;
  }

  async function onPolicyChanged() {
    const stopped = [];
    for (const session of sessions.values()) {
      if (
        !managed.has(session.tabId) ||
        !policy.can(session.topOrigin, ['read']) ||
        !policy.can(session.url, ['read', 'debug'])
      ) {
        stopped.push(stopSession(session));
      } else {
        session.version = policy.version;
      }
    }

    await Promise.all(stopped);
  }

  function recordings() {
    return [...sessions.values()]
      .filter((session) => managed.has(session.tabId) && !expired(session))
      .map(({ tabId, frameId, origin, expires, reload }) => ({
        tabId,
        frameId,
        origin,
        expires,
        pendingReload: !!reload,
      }));
  }

  return {
    handles: (name: string): name is DebugName => NAMES.some((item) => item === name),
    call,
    clear,
    onPolicyChanged,
    prepareReload,
    onNavigation,
    recordings,
    recordingCount: () => recordings().length,
  };
}
