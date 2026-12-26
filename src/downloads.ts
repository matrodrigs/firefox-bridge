import { MAX_UPLOADS, UPLOAD_BYTES, UPLOAD_MIB } from './file-limits.ts';
import { BridgeError, originOf } from './policy.ts';
import type { ToolArgs } from './tool-types.ts';
import type { ControllerHooks, Ticket, UploadFile } from './types.ts';

type DownloadHooks = Pick<ControllerHooks, 'browser' | 'policy'> & {
  optional: (permission: 'downloads') => Promise<void>;
};

type DownloadItem = {
  id: number;
  origin: string;
  name: string;
  bytes: number;
  cache?: { blob: Blob; expires: number; timer: ReturnType<typeof setTimeout>; stop: () => void };
};

type DownloadCall = {
  [K in 'firefox_download' | 'firefox_downloads']: [
    name: K,
    args: ToolArgs<K>,
    checkActive?: () => void,
  ];
}['firefox_download' | 'firefox_downloads'];

const ACCESS = ['read', 'download'];
const MAX_FILE = 20 * 1024 * 1024;
const MAX_CACHE = 50 * 1024 * 1024;
const RETENTION = 10 * 60 * 1000;

async function fetchFile(url: string, origin: string, check: () => void) {
  let response;
  try {
    response = await fetch(url, {
      credentials: 'include',
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
    });
  } catch {
    throw new BridgeError(
      'DOWNLOAD_FETCH_FAILED',
      'File fetch failed. Use a direct URL without redirects.',
    );
  }

  if (!response.ok || !response.body || originOf(response.url || url) !== origin) {
    throw new BridgeError(
      'DOWNLOAD_FETCH_FAILED',
      'The file could not be downloaded from this origin.',
    );
  }

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    check();
    if (Number(response.headers.get('content-length')) > MAX_FILE) {
      throw new BridgeError('FILE_TOO_LARGE', 'Download limit is 20 MiB.');
    }
    for (;;) {
      const { done, value } = await reader.read();
      check();
      if (done) {
        break;
      }
      size += value.length;
      if (size > MAX_FILE) {
        throw new BridgeError('FILE_TOO_LARGE', 'Download limit is 20 MiB.');
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  }

  const type = response.headers.get('content-type')?.split(';', 1)[0]?.trim();
  return new Blob(chunks, { type: type && type.length <= 255 ? type : 'application/octet-stream' });
}

async function base64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.toBase64) {
    return bytes.toBase64();
  }
  const parts = [];
  for (let i = 0; i < bytes.length; i += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return parts.join('');
}

export function createDownloads({ browser, policy, optional }: DownloadHooks) {
  const items = new Map<number, DownloadItem>();
  let cachedBytes = 0;

  function forget(item: DownloadItem) {
    if (!item.cache) {
      return;
    }
    cachedBytes -= item.bytes;
    clearTimeout(item.cache.timer);
    item.cache.stop();
    delete item.cache;
  }

  function retain(item: DownloadItem, blob: Blob, url: string) {
    for (const previous of items.values()) {
      if (cachedBytes + blob.size <= MAX_CACHE) {
        break;
      }
      forget(previous);
    }

    const changes = browser.downloads.onChanged;

    const changed = (delta: browser.downloads._OnChangedDownloadDelta) => {
      if (delta.id !== item.id) {
        return;
      }

      if (delta.state?.current === 'interrupted' || delta.exists?.current === false) {
        forget(item);
      } else if (delta.state?.current === 'complete') {
        URL.revokeObjectURL(url);
      }
    };

    const stop = () => {
      URL.revokeObjectURL(url);
      changes?.removeListener(changed);
    };

    cachedBytes += blob.size;
    const timer = setTimeout(() => forget(item), RETENTION);
    timer.unref?.();
    item.cache = { blob, expires: Date.now() + RETENTION, timer, stop };
    changes?.addListener(changed);
  }

  function onPolicyChanged() {
    for (const item of items.values()) {
      if (!policy.can(item.origin, ACCESS)) {
        forget(item);
      }
    }
  }

  browser.permissions.onRemoved?.addListener(({ permissions }) => {
    if (permissions?.some((permission) => permission === 'downloads')) {
      for (const item of items.values()) {
        forget(item);
      }
    }
  });

  function owned(id: number | undefined) {
    if (id === undefined) {
      throw new BridgeError('INVALID_ARGUMENT', 'Provide a download ID.');
    }
    const item = items.get(id);
    if (!item) {
      throw new BridgeError(
        'DOWNLOAD_MISSING',
        'This download does not belong to the current extension session.',
      );
    }

    return item;
  }

  async function status(item: DownloadItem) {
    const [download] = await browser.downloads.search({ id: item.id });
    if (
      !download ||
      download.state === 'interrupted' ||
      (download.state === 'complete' && !download.exists) ||
      (item.cache && item.cache.expires <= Date.now())
    ) {
      forget(item);
    }

    if (!download) {
      return;
    }
    const { state, paused, bytesReceived, totalBytes } = download;
    return {
      id: item.id,
      origin: item.origin,
      filename: item.name,
      state,
      paused,
      bytesReceived,
      totalBytes,
      reusable: state === 'complete' && download.exists === true && !!item.cache,
    };
  }

  async function download(args: ToolArgs<'firefox_download'>, checkActive?: () => void) {
    const origin = originOf(args.url);
    const ticket = policy.authorize(origin, ACCESS);
    if (
      /[\\/:<>"|?*]/.test(args.filename) ||
      [...args.filename].some((character) => character.charCodeAt(0) < 32) ||
      args.filename === '.' ||
      args.filename === '..' ||
      /[. ]$/.test(args.filename) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(args.filename)
    ) {
      throw new BridgeError('INVALID_FILENAME', 'Use a valid file name without directories.');
    }

    const check = () => {
      checkActive?.();
      policy.verify(ticket, args.url);
    };

    const blob = await fetchFile(args.url, origin, check);
    check();
    const url = URL.createObjectURL(blob);
    try {
      const id = await browser.downloads.download({
        url,
        filename: args.filename,
        saveAs: args.saveAs !== false,
        conflictAction: 'uniquify',
      });
      const item = { id, origin, name: args.filename, bytes: blob.size };
      items.set(id, item);
      check();
      retain(item, blob, url);
      return { downloadId: id, filename: item.name, bytes: item.bytes };
    } catch {
      URL.revokeObjectURL(url);
      throw new BridgeError(
        'ACTION_OUTCOME_UNCERTAIN',
        'Check Firefox downloads before requesting another copy.',
      );
    }
  }

  async function call(...[name, args, checkActive]: DownloadCall) {
    await optional('downloads');
    checkActive?.();
    if (name === 'firefox_download') {
      return download(args, checkActive);
    }

    if (args.action === 'list') {
      const result = [];
      for (const item of items.values()) {
        if (!policy.can(item.origin, ACCESS)) {
          continue;
        }
        const current = await status(item);
        checkActive?.();
        if (current) {
          result.push(current);
        }
      }

      return { downloads: result.filter((item) => policy.can(item.origin, ACCESS)) };
    }

    const item = owned(args.downloadId);
    const ticket = policy.authorize(item.origin, ACCESS);

    const check = () => {
      checkActive?.();
      policy.verify(ticket, item.origin);
    };

    if (args.action === 'wait') {
      const deadline = Date.now() + (args.timeoutMs ?? 5000);
      for (;;) {
        const current = await status(item);
        check();
        if (!current) {
          throw new BridgeError('DOWNLOAD_MISSING', 'Firefox no longer has this download.');
        }
        const remaining = deadline - Date.now();
        if (current.state !== 'in_progress' || remaining <= 0) {
          return { ...current, timedOut: current.state === 'in_progress' };
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(remaining, 100)));
        check();
      }
    }

    if (!['pause', 'resume', 'cancel'].includes(args.action)) {
      throw new BridgeError('INVALID_ARGUMENT', 'Unknown download action.');
    }
    try {
      await browser.downloads[args.action](item.id);
      check();
    } catch {
      throw new BridgeError(
        'ACTION_OUTCOME_UNCERTAIN',
        'Check the download state in Firefox before trying again.',
      );
    }

    if (args.action === 'cancel') {
      forget(item);
    }
    return { performed: args.action, downloadId: item.id };
  }

  async function files(ids: readonly number[], checkActive?: () => void): Promise<UploadFile[]> {
    await optional('downloads');
    checkActive?.();
    if (!ids.length || ids.length > MAX_UPLOADS || new Set(ids).size !== ids.length) {
      throw new BridgeError('INVALID_FILE', 'Choose 1–10 distinct download IDs.');
    }
    const selected = ids.map(owned);
    const tickets = new Map<string, Ticket>();
    for (const { origin } of selected) {
      policy.check(origin, ACCESS);
    }
    for (const { origin } of selected) {
      if (!tickets.has(origin)) {
        tickets.set(origin, policy.authorize(origin, ACCESS));
      }
    }

    if (selected.reduce((sum, item) => sum + item.bytes, 0) > UPLOAD_BYTES) {
      throw new BridgeError(
        'FILE_TOO_LARGE',
        'The combined upload limit is ' + UPLOAD_MIB + ' MiB.',
      );
    }

    const check = () => {
      checkActive?.();
      for (const [origin, ticket] of tickets) {
        policy.verify(ticket, origin);
      }
      if (selected.some((item) => !item.cache || item.cache.expires <= Date.now())) {
        throw new BridgeError(
          'DOWNLOAD_UNAVAILABLE',
          'The original download is no longer available for attachment.',
        );
      }
    };

    const result = [];
    for (const item of selected) {
      const current = await status(item);
      check();
      if (!current?.reusable || !item.cache) {
        throw new BridgeError(
          'DOWNLOAD_UNAVAILABLE',
          'Only completed downloads still present in Firefox can be attached.',
        );
      }

      const { blob } = item.cache;
      const data = await base64(blob);
      check();
      result.push({ name: item.name, type: blob.type, data });
    }

    return result;
  }

  return { call, files, onPolicyChanged };
}
