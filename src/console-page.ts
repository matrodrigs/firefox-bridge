export type ConsoleRequest = {
  sessionId: string;
  action: 'start' | 'read' | 'clear' | 'stop';
  expectedUrl?: string;
  expires?: number;
  maxResults?: number;
  levels?: string[];
};

type ConsoleMethod = 'log' | 'info' | 'warn' | 'error' | 'debug';
type ConsoleLevel = ConsoleMethod | 'exception' | 'rejection';
type ConsoleSource = { source?: string | null; line?: number; column?: number; stack?: string };

type ConsoleEntry = ConsoleSource & {
  sequence: number;
  time: number;
  level: ConsoleLevel;
  text: string;
};

type ConsoleState = {
  sessionId: string;
  document: Document;
  entries: ConsoleEntry[];
  expires: number;
  timer?: ReturnType<typeof setTimeout>;
  stop: () => void;
  dropped: () => number;
  clear: () => void;
};

export function consoleOperation(request: ConsoleRequest) {
  const key = '__firefoxBridgeConsole';
  const scope = globalThis as typeof globalThis & { [key]?: ConsoleState };
  let state = scope[key];
  if (request.action === 'stop') {
    if (state?.sessionId === request.sessionId) {
      state.stop();
    }
    return { recording: false, entries: [] };
  }

  if (location.href !== request.expectedUrl) {
    throw new Error('The page changed. Restart console recording.');
  }

  if (request.action === 'start') {
    state?.stop?.();
    const entries: ConsoleEntry[] = [];
    const original = new Map<ConsoleMethod, (...values: unknown[]) => void>();
    const wrappers = new Map<ConsoleMethod, (...values: unknown[]) => void>();
    const expires = Math.min(request.expires ?? Infinity, Date.now() + 900000);
    if (expires <= Date.now()) {
      return { recording: false, entries: [] };
    }
    let sequence = 0;
    let dropped = 0;

    const nativeGetter = (prototype: object, name: string) => {
      const getter = Object.getOwnPropertyDescriptor(prototype, name)?.get;
      if (
        !getter ||
        !/^function \w+\(\)\s*\{\s*\[native code\]\s*\}$/.test(
          Function.prototype.toString.call(getter),
        )
      ) {
        return;
      }

      return (value: unknown): unknown => {
        try {
          return getter.call(value);
        } catch {
          return undefined;
        }
      };
    };

    const eventError = nativeGetter(ErrorEvent.prototype, 'error');
    const errorStack = nativeGetter(Error.prototype, 'stack');

    const stackOf = (error: unknown) => {
      const stack = Error.isError?.(error) ? errorStack?.(error) : undefined;
      return typeof stack === 'string' ? stack.slice(0, 1000) : undefined;
    };

    const plain = (value: unknown): string => {
      if (value === null) {
        return 'null';
      }
      if (['string', 'number', 'boolean', 'undefined', 'bigint'].includes(typeof value)) {
        return String(value).slice(0, 2000);
      }

      if (value instanceof Error) {
        const message = Object.getOwnPropertyDescriptor(value, 'message');
        if (typeof message?.value === 'string') {
          return message.value.slice(0, 2000);
        }
      }

      return `[${typeof value}]`;
    };

    const append = (level: ConsoleLevel, values: unknown[], source: ConsoleSource = {}) => {
      if (Date.now() >= expires) {
        stop();
        return;
      }
      entries.push({
        sequence: ++sequence,
        time: Date.now(),
        level,
        text: values.slice(0, 10).map(plain).join(' ').slice(0, 2000),
        ...source,
      });
      if (entries.length > 200) {
        entries.shift();
        dropped++;
      }
    };

    const sourceUrl = (value: string) => {
      try {
        const url = new URL(value);
        if (/^https?:$/.test(url.protocol)) {
          return (url.origin + url.pathname).slice(0, 2000);
        }
      } catch {}

      return null;
    };

    const onError = (event: Event) => {
      if (event instanceof ErrorEvent) {
        append('exception', [event.message], {
          source: sourceUrl(event.filename),
          line: event.lineno,
          column: event.colno,
          stack: stackOf(eventError?.(event)),
        });
        return;
      }

      const element = event.target;
      if (!(
        element instanceof HTMLScriptElement ||
        element instanceof HTMLLinkElement ||
        element instanceof HTMLImageElement ||
        element instanceof HTMLMediaElement ||
        element instanceof HTMLSourceElement
      )) {
        return;
      }

      const source = sourceUrl(
        element instanceof HTMLLinkElement
          ? element.href
          : ('currentSrc' in element && element.currentSrc) || element.src,
      );
      if (source) {
        append('error', ['Failed to load', element.tagName.toLowerCase()], { source });
      }
    };

    const onRejection = ({ reason }: PromiseRejectionEvent) =>
      append('rejection', [reason], { stack: stackOf(reason) });

    const stop = () => {
      clearTimeout(state?.timer);
      for (const [level, fn] of original) {
        if (console[level] === wrappers.get(level)) {
          console[level] = fn;
        }
      }

      removeEventListener('error', onError, true);
      removeEventListener('unhandledrejection', onRejection);
      removeEventListener('pagehide', stop);
      entries.length = 0;
      if (scope[key] === state) {
        delete scope[key];
      }
    };

    state = {
      sessionId: request.sessionId,
      document,
      entries,
      stop,
      expires,
      dropped: () => dropped,
      clear: () => {
        entries.length = 0;
        dropped = 0;
      },
    };
    scope[key] = state;
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      const fn = console[level];
      if (typeof fn !== 'function') {
        continue;
      }

      const wrapper = function (this: unknown, ...values: unknown[]) {
        append(level, values);
        return Reflect.apply(fn, this, values);
      };

      original.set(level, fn);
      wrappers.set(level, wrapper);
      console[level] = wrapper;
    }

    addEventListener('error', onError, true);
    addEventListener('unhandledrejection', onRejection);
    addEventListener('pagehide', stop);
    state.timer = setTimeout(stop, expires - Date.now());
  }

  if (!state || state.sessionId !== request.sessionId || state.document !== document) {
    return { recording: false, entries: [] };
  }
  if (Date.now() >= state.expires) {
    state.stop();
    return { recording: false, entries: [] };
  }
  if (request.action === 'clear') {
    state.clear();
  }
  return {
    recording: true,
    expires: state.expires,
    dropped: state.dropped(),
    entries: state.entries
      .filter((x) => !request.levels || request.levels.includes(x.level))
      .slice(-(request.maxResults ?? 100)),
  };
}
