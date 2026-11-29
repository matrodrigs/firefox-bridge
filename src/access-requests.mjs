import { BridgeError } from './policy.mjs';

export function createAccessRequests(policy, setBadge) {
  const pending = new Map();
  let timer;

  function prune() {
    for (const [id, { item, requested }] of pending) {
      if (item.expiresAt <= Date.now() || requested.some(cap => policy.decision(item.origin, cap) === 'block')) {
        pending.delete(id);
        continue;
      }
      const { missing, grant } = policy.access(item.origin, requested);
      if (!missing.length || grant) pending.delete(id);
      else item.capabilities = missing;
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

  async function request({ url, capabilities, reason }) {
    prune();
    const { origin, missing, grant } = policy.access(url, capabilities);
    if (!missing.length || grant) return { origin, status: 'already_allowed', scope: grant ? 'once' : 'persistent', enabled: policy.enabled };
    let item = [...pending.values()].find(({ item }) => item.origin === origin && item.capabilities.join() === missing.join())?.item;
    if (!item) {
      if (pending.size >= 20) throw new BridgeError('TOO_MANY_REQUESTS', 'Too many pending requests. Wait for the user.');
      const created = Date.now();
      item = { id: crypto.randomUUID(), origin, capabilities: missing, reason, created, expiresAt: created + 600000 };
      pending.set(item.id, { item, requested: missing });
      await refresh();
    }
    return { requestId: item.id, status: 'pending_user', origin, capabilities: item.capabilities, expiresAt: item.expiresAt, next: 'Open Fox Bridge in Firefox and review the request.' };
  }

  function decide(message) {
    prune();
    const item = message.requestId ? pending.get(message.requestId)?.item : message;
    if (!item) throw new BridgeError('REQUEST_EXPIRED', 'The request expired.');
    if (message.requestId && message.capabilities && item.capabilities.some(cap => !message.capabilities.includes(cap))) throw new BridgeError('REQUEST_CHANGED', 'The requested permissions changed. Review the updated request.');
    if (message.decision === 'once') policy.grantOnce(item.origin, item.capabilities);
    else policy.configure(item.origin, item.capabilities, message.decision);
    if (message.requestId) pending.delete(message.requestId);
  }

  function list() {
    prune();
    return [...pending.values()].map(({ item }) => item);
  }
  return { request, decide, list, refresh };
}
