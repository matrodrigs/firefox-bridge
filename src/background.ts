import settings from '../extension/user-defaults.json' with { type: 'json' };
import { createController, trustedUiSender } from './controller.ts';
import { errorInfo } from './errors.ts';
import { isFileList, isRecord, parseTask, type NativeResult } from './native-types.ts';
import type { PanelMessage } from './panel-types.ts';
import type { PolicyState } from './policy.ts';
import type { UploadSource } from './types.ts';
import { receiveUpload } from './upload-transfer.ts';
import { VERSION, PROTOCOL_VERSION } from './version.ts';

const { enabled, defaultBrowse, defaultDebug, defaultUpload } = settings;

if (
  (defaultBrowse !== 'allow' && defaultBrowse !== 'ask') ||
  (defaultDebug !== 'allow' && defaultDebug !== 'ask') ||
  (defaultUpload !== 'allow' && defaultUpload !== 'ask' && defaultUpload !== 'block')
) {
  throw new Error('Invalid site access defaults.');
}

const defaults: Partial<PolicyState> = { enabled, defaultBrowse, defaultDebug, defaultUpload };
const controller = createController(browser, { defaults });
const hostName = 'io.github.matrodrigs.firefox_bridge';
let port: browser.runtime.Port | null = null;
let portLifetime: AbortController | null = null;
let clientId = '';
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 500;
let connection = { paired: false, label: 'Connecting', error: '', mode: 'native' };

function scheduleReconnect() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 10000);
}

function connect() {
  if (port || !clientId) {
    return;
  }
  try {
    const current = browser.runtime.connectNative(hostName);
    const lifetime = new AbortController();
    port = current;
    portLifetime = lifetime;
    current.onMessage.addListener(async (message: unknown) => {
      if (port !== current || !isRecord(message)) {
        return;
      }

      if (message.type === 'status') {
        if (typeof message.connected !== 'boolean') {
          return;
        }
        connection = {
          paired: message.connected,
          label: message.connected ? 'Connected' : 'Reconnecting',
          error: typeof message.error === 'string' ? message.error : '',
          mode: 'native',
        };
        if (message.connected) {
          retryDelay = 500;
        }
        return;
      }

      if (
        message.type !== 'task' ||
        !isRecord(message.task) ||
        typeof message.task.id !== 'string'
      ) {
        return;
      }

      let result: NativeResult;
      try {
        const task = parseTask(message.task, 'native');
        const upload: UploadSource | undefined =
          task.uploadCount !== undefined
            ? {
                count: task.uploadCount,
                read: (progress) => receiveUpload(current, task, lifetime.signal, progress),
              }
            : undefined;
        result = {
          id: task.id,
          ok: true,
          result: await controller.call(task.name, task.args, {
            queuedAt: task.queuedAt,
            expiresAt: task.expiresAt,
            signal: lifetime.signal,
            upload,
          }),
        };
      } catch (error) {
        const failure = errorInfo(error);
        result = {
          id: message.task.id,
          ok: false,
          error: {
            code: failure.code ?? 'OPERATION_FAILED',
            message: failure.message,
            details: failure.details ?? {},
          },
        };
      }

      if (port === current) {
        try {
          current.postMessage({ type: 'result', result });
        } catch {
          connection.paired = false;
        }
      }
    });
    current.onDisconnect.addListener(() => {
      lifetime.abort();
      if (port !== current) {
        return;
      }
      port = null;
      connection = {
        paired: false,
        label: 'Setup needed',
        error: current.error?.message
          ? 'Run the local setup, then keep its folder in place. Connection retries automatically.'
          : 'Local connection interrupted. Reconnecting automatically.',
        mode: 'native',
      };
      scheduleReconnect();
    });
    current.postMessage({
      type: 'hello',
      clientId,
      version: VERSION,
      protocolVersion: PROTOCOL_VERSION,
      localUploads: true,
    });
  } catch {
    portLifetime?.abort();
    port = null;
    connection = {
      paired: false,
      label: 'Setup needed',
      error: 'Run npm run setup in the project folder. Connection retries automatically.',
      mode: 'native',
    };
    scheduleReconnect();
  }
}

function panelMessage(message: unknown): message is PanelMessage {
  if (!isRecord(message)) {
    return false;
  }
  switch (message.action) {
    case 'state':
    case 'pause':
    case 'resume':
    case 'retry_connection':
    case 'release_all':
      return true;
    case 'release_tab':
      return Number.isSafeInteger(message.tabId);
    case 'stop_recordings':
      return (
        (message.tabId === undefined || Number.isSafeInteger(message.tabId)) &&
        (message.frameId === undefined || Number.isSafeInteger(message.frameId)) &&
        (message.kind === undefined || message.kind === 'network' || message.kind === 'console')
      );
    case 'default_browse':
    case 'default_debug':
    case 'default_upload':
      return message.value === 'allow' || message.value === 'ask' || message.value === 'block';
    case 'decision':
      return (
        (typeof message.origin === 'string' || typeof message.requestId === 'string') &&
        Array.isArray(message.capabilities) &&
        typeof message.decision === 'string'
      );
    case 'revoke':
      return typeof message.origin === 'string';
    case 'upload_files':
      return typeof message.requestId === 'string' && isFileList(message.files);
    case 'dismiss_upload':
      return typeof message.requestId === 'string';
    default:
      return false;
  }
}

browser.runtime.onMessage.addListener((message: unknown, sender) => {
  if (!trustedUiSender(browser, sender) || !panelMessage(message)) {
    return undefined;
  }
  return (async () => {
    try {
      if (message.action === 'retry_connection') {
        portLifetime?.abort();
        const previous = port;
        port = null;
        previous?.disconnect();
        clearTimeout(retryTimer);
        retryDelay = 500;
        connect();
        return { ok: true };
      }

      const result = await controller.ui(message);
      return message.action === 'state' ? { ...result, connection, version: VERSION } : result;
    } catch (error) {
      const { message, code } = errorInfo(error);
      return { error: message, code: code ?? 'OPERATION_FAILED' };
    }
  })();
});

async function initialize() {
  await controller.ready;
  const stored = await browser.storage.local.get(['clientId']);
  clientId =
    typeof stored.clientId === 'string' && /^[a-f0-9-]{36}$/.test(stored.clientId)
      ? stored.clientId
      : crypto.randomUUID();
  await browser.storage.local.set({ clientId });
  await browser.storage.local.remove('brokerToken');
  connect();
}

void initialize();
