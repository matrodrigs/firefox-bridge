import type { PanelMessage } from './panel-types.ts';
import { BridgeError, type Capability, type Policy } from './policy.ts';

type AccessRequest = {
  id: string;
  origin: string;
  capabilities: Capability[];
  reason: string;
  created: number;
  expiresAt: number;
};

export function createAccessRequests(policy: Policy, setBadge: (text: string) => Promise<void>) {
  const pending = new Map<string, { item: AccessRequest; requested: Capability[] }>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function prune() {
    for (const [id, { item, requested }] of pending) {
      if (
        item.expiresAt <= Date.now() ||
        requested.some((cap) => policy.decision(item.origin, cap) === 'block')
      ) {
        pending.delete(id);
        continue;
      }

      const { missing, grant } = policy.access(item.origin, requested);
      if (!missing.length || grant) {
        pending.delete(id);
      } else {
        item.capabilities = missing;
      }
    }
  }

  function refresh() {
    prune();
    clearTimeout(timer);
    const next = pending.values().next().value?.item;
    if (next) {
      timer = setTimeout(refresh, Math.max(0, next.expiresAt - Date.now()));
      timer.unref?.();
    }
    return setBadge(pending.size ? String(pending.size) : '');
  }

  async function request({
    url,
    capabilities,
    reason,
  }: {
    url: string;
    capabilities: string[];
    reason: string;
  }) {
    prune();
    const { origin, missing, grant } = policy.access(url, capabilities);
    if (!missing.length || grant) {
      return {
        origin,
        status: 'already_allowed',
        scope: grant ? 'once' : 'persistent',
        enabled: policy.enabled,
      };
    }

    let item = [...pending.values()].find(
      ({ item }) => item.origin === origin && item.capabilities.join() === missing.join(),
    )?.item;
    if (!item) {
      if (pending.size >= 20) {
        throw new BridgeError('TOO_MANY_REQUESTS', 'Too many pending requests. Wait for the user.');
      }
      const created = Date.now();
      item = {
        id: crypto.randomUUID(),
        origin,
        capabilities: missing,
        reason,
        created,
        expiresAt: created + 600000,
      };
      pending.set(item.id, { item, requested: missing });
      await refresh();
    }

    return {
      requestId: item.id,
      status: 'pending_user',
      origin,
      capabilities: item.capabilities,
      expiresAt: item.expiresAt,
      next: 'Open Fox Bridge in Firefox and review the request.',
    };
  }

  function decide(message: Extract<PanelMessage, { action: 'decision' }>) {
    prune();
    const item = 'requestId' in message ? pending.get(message.requestId)?.item : message;
    if (!item) {
      throw new BridgeError('REQUEST_EXPIRED', 'The request expired.');
    }

    if (
      'requestId' in message &&
      message.capabilities &&
      item.capabilities.some((cap) => !message.capabilities.includes(cap))
    ) {
      throw new BridgeError(
        'REQUEST_CHANGED',
        'The requested permissions changed. Review the updated request.',
      );
    }

    if (message.decision === 'once') {
      policy.grantOnce(item.origin, item.capabilities);
    } else {
      policy.configure(item.origin, item.capabilities, message.decision);
    }

    if ('requestId' in message) {
      pending.delete(message.requestId);
    }
  }

  function list() {
    prune();
    return [...pending.values()].map(({ item }) => item);
  }

  return { request, decide, list, refresh };
}
