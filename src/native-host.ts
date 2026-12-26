import { connectBroker } from './connection.ts';
import { errorInfo } from './errors.ts';
import { createMessageDecoder, encodeMessage } from './native-protocol.ts';
import {
  isRecord,
  isResult,
  parseTask,
  type HostMessage,
  type NativeResult,
  type NativeTask,
} from './native-types.ts';
import { loadRuntime, BASE_URL } from './runtime.ts';
import { readUploadFiles } from './upload-files.ts';
import { uploadMessages } from './upload-transfer.ts';
import { VERSION, PROTOCOL_VERSION } from './version.ts';

type Pending = {
  id: string;
  expiresAt: number;
  paths?: string[];
  signal: AbortSignal;
  resolve: (result: NativeResult | null) => void;
};

const lifetime = new AbortController();
let pending: Pending | null = null;
let started = false;
let stopped = false;

const send = (message: HostMessage) => {
  if (!stopped) {
    process.stdout.write(encodeMessage(message));
  }
};

const stop = () => {
  stopped = true;
  lifetime.abort();
  pending?.resolve(null);
};

process.stdin.on('end', stop);
process.stdout.on('error', stop);

async function deliver(task: NativeTask, localUploads: boolean): Promise<NativeResult | null> {
  const paths = task.name === 'firefox_upload' ? task.args.filePaths : undefined;
  if (task.name === 'firefox_upload' && paths) {
    if (!localUploads) {
      return {
        id: task.id,
        ok: false,
        error: {
          code: 'VERSION_MISMATCH',
          message: 'Update the Firefox extension to attach local files.',
        },
      };
    }

    task.uploadCount = paths.length;
    delete task.args.filePaths;
  }

  const request = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<NativeResult | null>((resolve) => {
      pending = { id: task.id, expiresAt: task.expiresAt, paths, signal: request.signal, resolve };
      timer = setTimeout(() => resolve(null), Math.max(0, task.expiresAt - Date.now()) + 1000);
      send({ type: 'task', task });
    });
  } finally {
    clearTimeout(timer);
    request.abort();
    pending = null;
  }
}

async function transferUpload(request: Pending) {
  const { id, paths, signal, expiresAt } = request;
  request.paths = undefined;
  const active = () => !stopped && pending === request && !signal.aborted && Date.now() < expiresAt;
  if (!active()) {
    return;
  }
  try {
    const files = await readUploadFiles(paths, signal);
    for (const message of uploadMessages(id, files)) {
      if (!active()) {
        return;
      }
      send(message);
    }
  } catch (error) {
    const { code, message } = errorInfo(error);
    if (active()) {
      send({ type: 'upload_data', id, error: { code: code ?? 'FILE_READ_FAILED', message } });
    }
  }
}

async function brokerFailure(response: Response) {
  const value: unknown = await response.json();
  if (isRecord(value)) {
    if (value.error === 'ANOTHER_PROFILE_CONNECTED') {
      return new Error('Another Firefox profile is connected. Close that profile first.');
    }
    if (typeof value.message === 'string') {
      return new Error(value.message);
    }
    if (typeof value.error === 'string') {
      return new Error(value.error);
    }
  }

  return new Error('The local broker rejected the request.');
}

async function run(hello: Record<string, unknown>) {
  if (hello.version !== VERSION || hello.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error('Update the extension and run setup from the matching release.');
  }
  if (typeof hello.clientId !== 'string' || !/^[a-f0-9-]{36}$/.test(hello.clientId)) {
    throw new Error('Invalid Firefox profile identifier.');
  }
  const { token } = await loadRuntime();
  const headers = {
    Authorization: `Bearer ${token}`,
    'X-Firefox-Client': hello.clientId,
    'X-Firefox-Protocol': String(PROTOCOL_VERSION),
    'X-Firefox-Version': VERSION,
    'X-Firefox-Local-Uploads': '1',
  };
  let retry = 500;
  let connected = false;
  while (!stopped) {
    try {
      await connectBroker();
      if (!connected) {
        const helloResponse = await fetch(`${BASE_URL}/extension/hello`, {
          method: 'POST',
          headers,
          signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]),
        });
        if (!helloResponse.ok) {
          throw await brokerFailure(helloResponse);
        }
        connected = true;
        send({ type: 'status', connected: true, version: VERSION });
      }

      const response = await fetch(`${BASE_URL}/extension/poll`, {
        headers,
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(30000)]),
      });
      if (!response.ok) {
        throw await brokerFailure(response);
      }
      send({ type: 'status', connected: true, version: VERSION });
      retry = 500;
      if (response.status === 204) {
        continue;
      }
      const result = await deliver(
        parseTask(await response.json(), 'broker'),
        hello.localUploads === true,
      );
      if (!result || stopped) {
        continue;
      }
      const posted = await fetch(`${BASE_URL}/extension/result`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(result),
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]),
      });
      if (!posted.ok && posted.status !== 410) {
        throw new Error(
          'The result could not be delivered. Check the page before repeating the action.',
        );
      }
    } catch (error) {
      connected = false;
      if (stopped) {
        break;
      }
      send({ type: 'status', connected: false, error: errorInfo(error).message });
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          lifetime.signal.removeEventListener('abort', done);
          resolve();
        };

        const timer = setTimeout(done, retry);
        lifetime.signal.addEventListener('abort', done, { once: true });
      });
      retry = Math.min(retry * 2, 8000);
    }
  }
}

const decode = createMessageDecoder((message) => {
  if (message.type === 'hello' && !started) {
    started = true;
    void run(message).catch((error: unknown) => {
      send({ type: 'status', connected: false, error: errorInfo(error).message });
      stop();
      process.stdin.destroy();
    });
  } else if (message.type === 'read_upload' && pending?.paths && pending.id === message.id) {
    void transferUpload(pending);
  } else if (
    message.type === 'result' &&
    pending &&
    isResult(message.result) &&
    pending.id === message.result.id
  ) {
    pending.resolve(message.result);
  }
});

process.stdin.on('data', (chunk: Buffer) => {
  try {
    decode(chunk);
  } catch (error) {
    process.stderr.write(`${errorInfo(error).message}\n`);
    stop();
    process.stdin.destroy();
  }
});
