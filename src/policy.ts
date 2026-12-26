export const BROWSE = Object.freeze(['read', 'interact', 'navigate', 'capture'] as const);
const CAPABILITIES = Object.freeze([...BROWSE, 'download', 'upload', 'debug'] as const);
export type Capability = (typeof CAPABILITIES)[number];
export type Decision = 'allow' | 'ask' | 'block';
type Rules = Record<string, Partial<Record<Capability, Decision>>>;

export type PolicyState = {
  enabled: boolean;
  defaultBrowse: Exclude<Decision, 'block'>;
  defaultDebug: Exclude<Decision, 'block'>;
  defaultUpload: Decision;
  rules: Rules;
};

type Grant = { origin: string; capabilities: Capability[]; expires: number };
type DefaultKey = 'defaultBrowse' | 'defaultDebug' | 'defaultUpload';

export type Ticket = {
  origin: string;
  capabilities: Capability[];
  version: number;
  expires: number;
};

export class BridgeError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export function originOf(value: unknown) {
  if (typeof value !== 'string') {
    throw new BridgeError('INVALID_URL', 'Provide a complete HTTP or HTTPS URL.');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new BridgeError('INVALID_URL', 'Provide a complete HTTP or HTTPS URL.');
  }

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    !url.hostname
  ) {
    throw new BridgeError(
      'INVALID_URL',
      'Only HTTP/HTTPS URLs without embedded credentials are allowed.',
    );
  }

  return url.origin;
}

function capabilitiesOf(value: readonly string[]) {
  if (!Array.isArray(value) || !value.length || value.some((x) => !CAPABILITIES.includes(x))) {
    throw new BridgeError('INVALID_CAPABILITIES', 'Choose a supported capability.');
  }
  return CAPABILITIES.filter((cap) => value.includes(cap));
}

export class Policy implements PolicyState {
  clock: () => number;
  enabled: boolean;
  rules: Rules;
  defaultBrowse: PolicyState['defaultBrowse'];
  defaultDebug: PolicyState['defaultDebug'];
  defaultUpload: Decision;
  once: Grant[];
  version: number;

  constructor({ clock = Date.now } = {}) {
    this.clock = clock;
    this.enabled = false;
    this.rules = {};
    this.defaultBrowse = 'ask';
    this.defaultDebug = 'ask';
    this.defaultUpload = 'ask';
    this.once = [];
    this.version = 0;
  }

  load(value: Partial<PolicyState>) {
    this.enabled = value?.enabled === true;
    this.defaultBrowse = value?.defaultBrowse === 'allow' ? 'allow' : 'ask';
    this.defaultDebug = value?.defaultDebug === 'allow' ? 'allow' : 'ask';
    this.defaultUpload =
      value?.defaultUpload === 'allow' || value?.defaultUpload === 'block'
        ? value.defaultUpload
        : 'ask';
    this.rules = {};
    for (const [origin, rule] of Object.entries(value?.rules ?? {})) {
      try {
        if (originOf(origin) !== origin) {
          continue;
        }
        this.rules[origin] = Object.fromEntries(
          CAPABILITIES.filter((cap) => Object.hasOwn(rule, cap)).map((cap) => [
            cap,
            rule[cap] === 'allow' || rule[cap] === 'block' ? rule[cap] : 'ask',
          ]),
        );
      } catch {}
    }

    this.once = [];
    this.version++;
  }

  serialize(): PolicyState {
    return {
      enabled: this.enabled,
      defaultBrowse: this.defaultBrowse,
      defaultDebug: this.defaultDebug,
      defaultUpload: this.defaultUpload,
      rules: this.rules,
    };
  }

  decision(origin: string, cap: string): Decision {
    const rule = this.rules[origin]?.[cap as Capability];
    if (rule) {
      return rule;
    }
    if (cap === 'upload') {
      return this.defaultUpload;
    }
    if (cap === 'debug') {
      return this.defaultDebug;
    }
    return BROWSE.some((item) => item === cap) ? this.defaultBrowse : 'ask';
  }

  setDefault(key: DefaultKey, value: Decision) {
    const allowed = key === 'defaultUpload' ? ['allow', 'ask', 'block'] : ['allow', 'ask'];
    if (
      !['defaultBrowse', 'defaultDebug', 'defaultUpload'].includes(key) ||
      !allowed.includes(value)
    ) {
      throw new BridgeError('INVALID_DECISION', 'Invalid site access default.');
    }

    if (key === 'defaultUpload') {
      this.defaultUpload = value;
    } else if (value !== 'block') {
      this[key] = value;
    }

    this.once = [];
    this.version++;
  }

  configure(origin: string, input: readonly string[], decision: Decision | 'inherit') {
    origin = originOf(origin);
    const capabilities = capabilitiesOf(input);
    if (!['allow', 'ask', 'block', 'inherit'].includes(decision)) {
      throw new BridgeError('INVALID_DECISION', 'Invalid decision.');
    }
    const rule = this.rules[origin] ?? {};
    for (const cap of capabilities) {
      if (decision === 'inherit') {
        delete rule[cap];
      } else {
        rule[cap] = decision;
      }
    }

    if (Object.keys(rule).length) {
      this.rules[origin] = rule;
    } else {
      delete this.rules[origin];
    }

    this.once = this.once.filter((x) => x.origin !== origin);
    this.version++;
  }

  grantOnce(origin: string, input: readonly string[]) {
    origin = originOf(origin);
    const capabilities = capabilitiesOf(input);
    if (capabilities.some((cap) => this.decision(origin, cap) === 'block')) {
      throw new BridgeError(
        'SITE_BLOCKED',
        'Remove the block on this site before granting access.',
      );
    }

    this.once.push({ origin, capabilities, expires: this.clock() + 300_000 });
    this.version++;
  }

  revoke(origin: string) {
    origin = originOf(origin);
    delete this.rules[origin];
    this.once = this.once.filter((x) => x.origin !== origin);
    this.version++;
  }

  pause() {
    this.enabled = false;
    this.once = [];
    this.version++;
  }

  resume() {
    this.enabled = true;
    this.version++;
  }

  can(origin: string | undefined, capabilities: readonly string[]) {
    if (!this.enabled) {
      return false;
    }
    try {
      origin = originOf(origin);
    } catch {
      return false;
    }

    return capabilities.every((cap) => this.decision(origin, cap) === 'allow');
  }

  access(origin: string, input: readonly string[]) {
    origin = originOf(origin);
    const capabilities = capabilitiesOf(input);
    if (capabilities.some((cap) => this.decision(origin, cap) === 'block')) {
      throw new BridgeError('SITE_BLOCKED', 'The user blocked this operation on this site.', {
        origin,
        capabilities,
      });
    }

    const missing = capabilities.filter((cap) => this.decision(origin, cap) !== 'allow');
    this.once = this.once.filter((grant) => grant.expires > this.clock());
    const grant = missing.length
      ? this.once.find(
          (item) =>
            item.origin === origin && missing.every((cap) => item.capabilities.includes(cap)),
        )
      : null;
    return { origin, capabilities, missing, grant };
  }

  check(url: string, requested: readonly string[]) {
    if (!this.enabled) {
      throw new BridgeError(
        'PAUSED',
        'The extension is paused. Enable access in the Firefox panel.',
      );
    }

    const access = this.access(url, requested);
    if (access.missing.length && !access.grant) {
      throw new BridgeError('APPROVAL_REQUIRED', 'Authorize the site in the Firefox panel.', {
        origin: access.origin,
        capabilities: access.missing,
      });
    }

    return access;
  }

  authorize(url: string, requested: readonly string[]): Ticket {
    const { origin, capabilities, grant } = this.check(url, requested);
    if (grant) {
      this.once.splice(this.once.indexOf(grant), 1);
    }
    return { origin, capabilities, version: this.version, expires: this.clock() + 30_000 };
  }

  authorizeConfirmedUpload(url: string): Ticket {
    if (!this.enabled) {
      throw new BridgeError('PAUSED', 'The extension is paused.');
    }
    const { origin, capabilities } = this.access(url, ['read', 'interact', 'upload']);
    return { origin, capabilities, version: this.version, expires: this.clock() + 30_000 };
  }

  verify(ticket: Ticket, currentUrl: string | undefined) {
    if (!this.enabled || ticket.version !== this.version || ticket.expires < this.clock()) {
      throw new BridgeError(
        'AUTHORIZATION_CHANGED',
        'Permission changed or expired during the operation.',
      );
    }

    if (originOf(currentUrl) !== ticket.origin) {
      throw new BridgeError('NAVIGATION_CHANGED', 'The tab changed origin during the operation.');
    }
  }
}
