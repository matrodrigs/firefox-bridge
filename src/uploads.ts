import type { createDownloads } from './downloads.ts';
import { MAX_UPLOADS, UPLOAD_BYTES, UPLOAD_MIB } from './file-limits.ts';
import { BridgeError, originOf } from './policy.ts';
import type { ToolArgs } from './tool-types.ts';
import type { ControllerHooks, PageResult, Target, UploadFile, UploadSource } from './types.ts';

type UploadHooks = Omit<ControllerHooks, 'browser'> & {
  downloads: ReturnType<typeof createDownloads>;
};

type UploadName = 'firefox_upload' | 'firefox_upload_status';

type UploadCall = {
  [K in UploadName]: [
    name: K,
    args: ToolArgs<K>,
    upload: UploadSource | undefined,
    checkActive: () => void,
  ];
}[UploadName];

type UploadTarget = Pick<PageResult<'upload_probe'>, 'multiple' | 'accept' | 'label'>;

type PanelUpload = UploadTarget & {
  id: string;
  origin: string;
  expires: number;
  args: ToolArgs<'firefox_upload'>;
  destination: Omit<Target, 'ticket' | 'frameTicket'>;
  status:
    | 'pending_user'
    | 'sending'
    | 'attached'
    | 'drop_dispatched'
    | 'failed'
    | 'cancelled'
    | 'expired';
  files?: PageResult<'upload_files'>['attached'];
  error?: string;
};

function checkFileCount(count: number, multiple: boolean) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_UPLOADS) {
    throw new BridgeError('INVALID_FILE', `Select 1–${MAX_UPLOADS} files.`);
  }
  if (!multiple && count !== 1) {
    throw new BridgeError('INVALID_FILE', 'This field accepts one file.');
  }
}

function accepts(file: UploadFile, accept: string) {
  if (!accept) {
    return true;
  }
  const rules = accept
    .toLowerCase()
    .split(',')
    .map((x) => x.trim())
    .filter((x) => /^\.[^/\s]+$|^[\w.+-]+\/(?:\*|[\w.+-]+)$/.test(x));
  const type = file.type.split(';')[0]?.toLowerCase().trim() ?? '';
  return (
    !rules.length ||
    rules.some((rule) => {
      if (rule.startsWith('.')) {
        return file.name.toLowerCase().endsWith(rule);
      }
      if (rule.endsWith('/*')) {
        return type.startsWith(rule.slice(0, -1));
      }
      return type === rule;
    })
  );
}

function checkFiles(files: UploadFile[], { multiple, accept }: UploadTarget, count: number) {
  if (!Array.isArray(files) || files.length !== count) {
    throw new BridgeError('INVALID_FILE', 'The selected files were not received.');
  }
  checkFileCount(files.length, multiple);
  let bytes = 0;
  for (const file of files) {
    const { name, type, data } = file ?? {};
    if (
      typeof name !== 'string' ||
      !name ||
      name.length > 255 ||
      /[\\/:]/.test(name) ||
      typeof type !== 'string' ||
      type.length > 255 ||
      typeof data !== 'string' ||
      data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
    ) {
      throw new BridgeError('INVALID_FILE', 'Invalid file metadata or encoding.');
    }

    bytes += (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
    if (bytes > UPLOAD_BYTES) {
      throw new BridgeError(
        'INVALID_FILE',
        `Select up to ${MAX_UPLOADS} files totaling at most ${UPLOAD_MIB} MiB.`,
      );
    }

    if (!accepts(file, accept)) {
      throw new BridgeError(
        'FILE_TYPE_MISMATCH',
        'A file does not match the formats listed by the input. Check its accept field.',
      );
    }
  }
}

export function createUploads({
  policy,
  managed,
  getTab,
  verify,
  page,
  log,
  activity,
  downloads,
}: UploadHooks) {
  const uploads = new Map<string, PanelUpload>();

  async function call(...[name, args, source, checkActive]: UploadCall) {
    if (name === 'firefox_upload_status') {
      pruneUploads();
      const item = uploads.get(args.requestId);
      if (!item) {
        throw new BridgeError('REQUEST_MISSING', 'Upload request not found.');
      }
      policy.authorize(item.origin, ['read']);
      return {
        requestId: item.id,
        status: item.status,
        files: item.files ?? [],
        error: item.error ?? null,
      };
    }

    let upload = source;
    if (Object.hasOwn(args, 'filePaths')) {
      throw new BridgeError(
        'RUNTIME_UPDATE_REQUIRED',
        'Update the local Firefox Bridge runtime before attaching local files.',
      );
    }

    const { downloadIds } = args;
    if (downloadIds) {
      if (upload) {
        throw new BridgeError('INVALID_FILE', 'Choose only one source of files.');
      }
      upload = {
        count: downloadIds.length,
        read: () => downloads.files(downloadIds, checkActive),
      };
    }

    const target = await getTab(
      args.tabId,
      upload ? ['read', 'interact', 'upload'] : ['read'],
      args.frameId ?? 0,
    );
    if (policy.decision(target.frameTicket.origin, 'upload') === 'block') {
      throw new BridgeError('SITE_BLOCKED', 'Uploads are blocked on this site.');
    }
    const probe = await page(target, 'upload_probe', args, checkActive);
    if (upload) {
      checkFileCount(upload.count, probe.multiple);
      await verify(target);
      checkActive();
      const progress = (stage: 'reading' | 'transferring' | 'attaching', percent: number) =>
        activity.transfer(args.tabId, { stage, count: upload.count, progress: percent });
      try {
        progress('reading', 0);
        const files = await upload.read((percent) => progress('transferring', percent));
        checkActive();
        checkFiles(files, probe, upload.count);
        progress('attaching', 100);
        const result = await page(target, 'upload_files', { ...args, files }, checkActive);
        return {
          status: args.mode === 'drop' ? 'drop_dispatched' : 'attached',
          attached: result.attached,
          mayHaveSubmitted: true,
        };
      } finally {
        activity.transfer(args.tabId, null);
      }
    }

    pruneUploads();
    if ([...uploads.values()].filter((x) => x.status === 'pending_user').length >= 10) {
      throw new BridgeError('TOO_MANY_REQUESTS', 'Too many pending upload requests.');
    }
    const { tab, frame, revision, ancestors, controlId, referenceId } = target;
    const destination = { tab, frame, revision, ancestors, controlId, referenceId };
    const item: PanelUpload = {
      id: crypto.randomUUID(),
      origin: target.frameTicket.origin,
      args,
      destination,
      ...probe,
      status: 'pending_user',
      expires: Date.now() + 300000,
    };
    uploads.set(item.id, item);
    return {
      requestId: item.id,
      status: item.status,
      expiresAt: item.expires,
      next: 'Choose files in the Fox Bridge panel.',
    };
  }

  function pruneUploads() {
    const finished = [];
    for (const item of uploads.values()) {
      if (item.status === 'pending_user' && item.expires <= Date.now()) {
        item.status = 'expired';
      }
      if (item.status !== 'pending_user' && item.status !== 'sending') {
        finished.push(item.id);
      }
    }

    for (const id of finished.slice(0, Math.max(0, finished.length - 50))) {
      uploads.delete(id);
    }
  }

  function pendingUploads() {
    pruneUploads();
    return [...uploads.values()]
      .filter((x) => x.status === 'pending_user')
      .map(({ id, origin, label, accept, multiple }) => ({ id, origin, label, accept, multiple }));
  }

  async function uploadFromUser(message: { requestId: string; files: UploadFile[] }) {
    pruneUploads();
    const item = uploads.get(message.requestId);
    if (!item || item.status !== 'pending_user') {
      throw new BridgeError('REQUEST_EXPIRED', 'The upload request expired.');
    }
    checkFiles(message.files, item, message.files?.length);
    item.status = 'sending';
    try {
      const { tab, frame } = item.destination;
      const frameTicket = policy.authorizeConfirmedUpload(frame.url);
      const ticket =
        originOf(tab.url) === frameTicket.origin
          ? frameTicket
          : policy.authorize(tab.url, ['read']);
      const result = await page(
        { ...item.destination, frameTicket, ticket },
        'upload_files',
        { ...item.args, files: message.files },
        () => {
          if (item.expires <= Date.now()) {
            throw new BridgeError('REQUEST_EXPIRED', 'The upload request expired.');
          }
        },
      );
      item.status = item.args.mode === 'drop' ? 'drop_dispatched' : 'attached';
      item.files = result.attached;
      await log('firefox_upload', item.origin, 'allowed');
      return { ok: true };
    } catch (error) {
      item.status = 'failed';
      item.error = error instanceof Error ? error.message : 'Attachment failed.';
      throw error;
    }
  }

  return {
    call,
    pendingUploads,
    uploadFromUser,
    dismissUpload(id: string) {
      pruneUploads();
      const item = uploads.get(id);
      if (item?.status === 'pending_user') {
        item.status = 'cancelled';
      }
      return { ok: true };
    },
    onPolicyChanged() {
      for (const item of uploads.values()) {
        if (
          item.status === 'pending_user' &&
          (!managed.has(item.args.tabId) ||
            !policy.can(item.origin, ['read']) ||
            policy.decision(item.origin, 'upload') === 'block')
        ) {
          item.status = 'cancelled';
        }
      }
    },
    clear(tabId?: number) {
      for (const item of uploads.values()) {
        if ((tabId === undefined || item.args.tabId === tabId) && item.status === 'pending_user') {
          item.status = 'cancelled';
        }
      }
    },
    onNavigation(details: { tabId: number; frameId: number }) {
      for (const item of uploads.values()) {
        if (
          item.args.tabId === details.tabId &&
          item.destination.ancestors.includes(details.frameId) &&
          item.status === 'pending_user'
        ) {
          item.status = 'cancelled';
        }
      }
    },
  };
}
