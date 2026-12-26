import { constants, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';

import { MAX_UPLOADS, UPLOAD_BYTES, UPLOAD_MIB } from './file-limits.ts';

const types: Record<string, string> = {
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.md': 'text/markdown',
  '.html': 'text/html',
  '.css': 'text/css',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.js': 'text/javascript',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.xls': 'application/vnd.ms-excel',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.heic': 'image/heic',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
};

class UploadError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function localPath(path: unknown): path is string {
  if (
    typeof path !== 'string' ||
    path.length > 32767 ||
    !isAbsolute(path) ||
    /^[\\/]{2}|[\\/]$/.test(path)
  ) {
    return false;
  }

  if (basename(path).length > 255 || [...path].some((char) => char.charCodeAt(0) < 32)) {
    return false;
  }
  if (process.platform !== 'win32') {
    return !/[:\\]/.test(path);
  }
  if (!/^[a-z]:[\\/]/i.test(path) || /[:"<>|?*]/.test(path.slice(2))) {
    return false;
  }
  return path
    .slice(3)
    .split(/[\\/]/)
    .every(
      (part) =>
        part &&
        !/[. ]$/.test(part) &&
        !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(part),
    );
}

function verifyFile(before: BigIntStats, after: BigIntStats) {
  if (
    !after.isFile() ||
    (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'] as const).some(
      (key) => before[key] !== after[key],
    )
  ) {
    throw new UploadError('FILE_CHANGED', 'A selected file changed during the upload.');
  }
}

async function readFileBytes(path: string, remaining: number, signal?: AbortSignal) {
  const before = await lstat(path, { bigint: true });
  signal?.throwIfAborted();
  if (!before.isFile()) {
    throw new UploadError('INVALID_FILE', 'Select regular files without symbolic links.');
  }
  if (before.size > remaining) {
    throw new UploadError('FILE_TOO_LARGE', `The combined upload limit is ${UPLOAD_MIB} MiB.`);
  }
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    signal?.throwIfAborted();
    verifyFile(before, await handle.stat({ bigint: true }));
    const size = Number(before.size);
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset <= size) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        Math.min(bytes.length - offset, 65536),
        offset,
      );
      signal?.throwIfAborted();
      if (!bytesRead) {
        break;
      }
      offset += bytesRead;
    }

    if (offset !== size) {
      throw new UploadError('FILE_CHANGED', 'A selected file changed during the upload.');
    }
    verifyFile(before, await lstat(path, { bigint: true }));
    return bytes.subarray(0, size);
  } finally {
    await handle.close();
  }
}

export async function readUploadFiles(paths: unknown, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted();
    const selected: unknown[] =
      Array.isArray(paths) && paths.length <= MAX_UPLOADS ? Array.from(paths) : [];
    if (!selected.length || !selected.every(localPath)) {
      throw new UploadError(
        'INVALID_FILE',
        `Select 1–${MAX_UPLOADS} files using absolute local paths.`,
      );
    }
    const files = [];
    let remaining = UPLOAD_BYTES;
    for (const path of selected) {
      const bytes = await readFileBytes(path, remaining, signal);
      signal?.throwIfAborted();
      remaining -= bytes.length;
      const name = basename(path);
      files.push({
        name,
        type: types[extname(name).toLowerCase()] ?? 'application/octet-stream',
        data: bytes.toString('base64'),
      });
    }

    return files;
  } catch (error) {
    if (signal?.aborted) {
      throw new UploadError('REQUEST_CANCELLED', 'The upload was cancelled.');
    }
    if (error instanceof UploadError) {
      throw error;
    }
    throw new UploadError('FILE_READ_FAILED', 'A selected file could not be read.');
  }
}
