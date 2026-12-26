import { UPLOAD_BYTES, UPLOAD_MIB } from './file-limits.ts';
import { isFailure, isFileList, isRecord, type UploadChunk } from './native-types.ts';
import { BridgeError } from './policy.ts';
import type { UploadFile } from './types.ts';

const chunkSize = 512 * 1024;
const maxLength = Math.ceil(UPLOAD_BYTES / 3) * 4 + 65536;

export function* uploadMessages(id: string, files: UploadFile[]): Generator<UploadChunk> {
  const payload = JSON.stringify(files);
  if (payload.length > maxLength) {
    throw new BridgeError('FILE_TOO_LARGE', `The combined upload limit is ${UPLOAD_MIB} MiB.`);
  }
  for (let offset = 0; offset < payload.length; offset += chunkSize) {
    yield {
      type: 'upload_data',
      id,
      index: offset / chunkSize,
      total: payload.length,
      chunk: payload.slice(offset, offset + chunkSize),
      last: offset + chunkSize >= payload.length,
    };
  }
}

export function receiveUpload(
  port: browser.runtime.Port,
  task: { id: string; expiresAt: number },
  signal: AbortSignal,
  onProgress?: (percent: number) => void,
) {
  return new Promise<UploadFile[]>((resolve, reject) => {
    const chunks: string[] = [];
    let length = 0;
    let total: number | undefined;

    const finish = (error: Error | null, files: UploadFile[] = []) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      port.onMessage.removeListener(receive);
      if (error) {
        reject(error);
      } else {
        resolve(files);
      }
    };

    const cancel = () =>
      finish(new BridgeError('REQUEST_CANCELLED', 'The connection closed during file transfer.'));
    const invalid = () =>
      finish(new BridgeError('INVALID_FILE', 'The file transfer was incomplete or invalid.'));

    const receive = (message: unknown) => {
      if (!isRecord(message) || message.type !== 'upload_data' || message.id !== task.id) {
        return;
      }

      if (message.error !== undefined) {
        if (!isFailure(message.error)) {
          return invalid();
        }
        return finish(new BridgeError(message.error.code, message.error.message));
      }

      const { index, chunk, last } = message;
      if (
        index !== chunks.length ||
        typeof last !== 'boolean' ||
        typeof chunk !== 'string' ||
        !chunk.length ||
        chunk.length > chunkSize ||
        (!last && chunk.length !== chunkSize) ||
        length + chunk.length > maxLength
      ) {
        return invalid();
      }

      if (message.total !== undefined && typeof message.total !== 'number') {
        return invalid();
      }

      if (index === 0) {
        total = message.total;
      } else if (total !== message.total) {
        return invalid();
      }

      if (
        total !== undefined &&
        (total !== message.total ||
          !Number.isSafeInteger(total) ||
          total > maxLength ||
          total < length + chunk.length ||
          last !== (total === length + chunk.length))
      ) {
        return invalid();
      }

      length += chunk.length;
      if (total) {
        onProgress?.(Math.floor((length * 100) / total));
      }
      chunks.push(chunk);
      if (last) {
        try {
          const files: unknown = JSON.parse(chunks.join(''));
          if (!isFileList(files)) {
            return invalid();
          }
          finish(null, files);
        } catch {
          invalid();
        }
      }
    };

    const timer = setTimeout(
      () => finish(new BridgeError('REQUEST_TIMEOUT', 'The file transfer expired.')),
      Math.max(0, task.expiresAt - Date.now()),
    );
    if (signal.aborted) {
      return cancel();
    }
    signal.addEventListener('abort', cancel, { once: true });
    port.onMessage.addListener(receive);
    try {
      port.postMessage({ type: 'read_upload', id: task.id });
    } catch {
      cancel();
    }
  });
}
