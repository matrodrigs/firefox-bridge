import { MAX_UPLOADS } from './file-limits.ts';
import { BridgeError } from './policy.ts';
import { parseCall, type ToolCall } from './tool-types.ts';
import type { UploadFile } from './types.ts';
import { REQUEST_LIFETIME } from './version.ts';

export type NativeTask = ToolCall & {
  id: string;
  queuedAt: number;
  expiresAt: number;
  uploadCount?: number;
};
type NativeFailure = { code: string; message: string; details?: object };

export type NativeResult = { id: string } & (
  | { ok: true; result: unknown }
  | { ok: false; error: NativeFailure }
);

export type UploadChunk = {
  type: 'upload_data';
  id: string;
  index: number;
  chunk: string;
  last: boolean;
  total: number;
};

export type HostMessage =
  | { type: 'status'; connected: boolean; version?: string; error?: string }
  | { type: 'task'; task: NativeTask }
  | UploadChunk
  | { type: 'upload_data'; id: string; error: NativeFailure };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseTask(value: unknown, source: 'broker' | 'native'): NativeTask {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) {
    throw new BridgeError('INVALID_REQUEST', 'Invalid task ID.');
  }
  const { id, queuedAt, expiresAt, uploadCount } = value;
  if (
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Date.now()
  ) {
    throw new BridgeError('REQUEST_TIMEOUT', 'The request expired before execution.');
  }

  if (
    typeof queuedAt !== 'number' ||
    !Number.isSafeInteger(queuedAt) ||
    queuedAt < 0 ||
    queuedAt >= expiresAt ||
    expiresAt - queuedAt > REQUEST_LIFETIME
  ) {
    throw new BridgeError('INVALID_REQUEST', 'Invalid request lifetime.');
  }

  const call = parseCall(value.name, value.args);
  if (source === 'native' && call.name === 'firefox_upload' && call.args.filePaths) {
    throw new BridgeError(
      'RUNTIME_UPDATE_REQUIRED',
      'Update the local runtime before attaching local files.',
    );
  }

  if (uploadCount === undefined) {
    return { ...call, id, queuedAt, expiresAt };
  }

  if (
    source !== 'native' ||
    call.name !== 'firefox_upload' ||
    call.args.downloadIds ||
    typeof uploadCount !== 'number' ||
    !Number.isInteger(uploadCount) ||
    uploadCount < 1 ||
    uploadCount > MAX_UPLOADS
  ) {
    throw new BridgeError('INVALID_FILE', 'Invalid local attachment request.');
  }

  return { ...call, id, queuedAt, expiresAt, uploadCount };
}

export function isFailure(value: unknown): value is NativeFailure {
  return (
    isRecord(value) &&
    typeof value.code === 'string' &&
    typeof value.message === 'string' &&
    (value.details === undefined || isRecord(value.details))
  );
}

export function isResult(value: unknown): value is NativeResult {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    (value.ok === true
      ? Object.hasOwn(value, 'result')
      : value.ok === false && isFailure(value.error))
  );
}

export function isFileList(value: unknown): value is UploadFile[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_UPLOADS &&
    value.every(
      (item: unknown) =>
        isRecord(item) &&
        Object.keys(item).length === 3 &&
        typeof item.name === 'string' &&
        typeof item.type === 'string' &&
        typeof item.data === 'string',
    )
  );
}
