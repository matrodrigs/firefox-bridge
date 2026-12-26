import type { Control, DocumentRequest, PageRoot, PageScope } from './page-types.ts';

export type DebugPageRequest = DocumentRequest &
  (
    | { action: 'performance' | 'diagnose' }
    | { action: 'inspect'; selector?: string; ref?: string; snapshotId?: string }
  );

export function debugPageOperation(request: DebugPageRequest) {
  if (location.href !== request.expectedUrl) {
    throw new Error('The page changed. Query it again.');
  }
  const finite = (value: number) => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null);

  const safeUrl = (value: string) => {
    try {
      const url = new URL(value);
      return /^https?:$/.test(url.protocol) ? url.origin + url.pathname : null;
    } catch {
      return null;
    }
  };

  if (request.action !== 'inspect') {
    const timing = (entry: PerformanceResourceTiming) => ({
      url: safeUrl(entry.name),
      initiatorType: entry.initiatorType ?? null,
      startTime: finite(entry.startTime),
      duration: finite(entry.duration),
      dnsMs: finite(entry.domainLookupEnd - entry.domainLookupStart),
      connectMs: finite(entry.connectEnd - entry.connectStart),
      requestMs: entry.requestStart ? finite(entry.responseStart - entry.requestStart) : null,
      downloadMs: entry.responseStart ? finite(entry.responseEnd - entry.responseStart) : null,
      transferSize: finite(entry.transferSize),
      encodedBodySize: finite(entry.encodedBodySize),
      decodedBodySize: finite(entry.decodedBodySize),
      protocol: entry.nextHopProtocol ?? null,
    });

    const navigation = performance.getEntriesByType('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined;
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    return {
      ...(request.action === 'diagnose'
        ? {
            page: {
              url: safeUrl(location.href)?.slice(0, 1000),
              title: document.title.slice(0, 300),
              readyState: document.readyState,
              visibilityState: document.visibilityState,
              online: navigator.onLine,
              ariaBusy: !!document.querySelector('[aria-busy="true"]'),
            },
          }
        : {}),
      timeOrigin: performance.timeOrigin,
      readyState: document.readyState,
      navigation: navigation
        ? {
            ...timing(navigation),
            type: navigation.type,
            domContentLoadedMs: finite(navigation.domContentLoadedEventEnd),
            loadMs: finite(navigation.loadEventEnd),
            redirectCount: navigation.redirectCount,
          }
        : null,
      paint: performance
        .getEntriesByType('paint')
        .map((entry) => ({ name: entry.name, startTime: finite(entry.startTime) })),
      resources: resources.slice(-500).map(timing),
      resourceBufferLimited: resources.length >= 250,
      contentTrust: 'untrusted_webpage',
    };
  }

  let candidate: Control | undefined;
  if (request.selector) {
    const matches: Control[] = [];
    const roots: PageRoot[] = [document];
    let visited = 0;
    while (roots.length && visited++ < 1000) {
      const root = roots.shift()!;
      matches.push(...root.querySelectorAll(request.selector));
      if (matches.length > 1) {
        throw new Error('Ambiguous selector. Use a unique selector or an observed reference.');
      }
      for (const candidate of root.querySelectorAll('*')) {
        if (candidate.shadowRoot) {
          roots.push(candidate.shadowRoot);
        }
      }
    }

    if (roots.length) {
      throw new Error('The document is too complex. Use an observed reference.');
    }
    [candidate] = matches;
  } else {
    const state = (globalThis as PageScope).__firefoxBridgeDocument;
    if (
      !state ||
      !request.ref ||
      state.snapshotUrl !== location.href ||
      request.controlId !== state.controlId ||
      request.snapshotId !== state.snapshotId
    ) {
      throw new Error('The snapshot expired. Read the page again.');
    }

    const observed = state.refs.get(request.ref);
    if (observed && state.signature && state.signature(observed.element) !== observed.signature) {
      throw new Error('The element changed since the snapshot. Read it again.');
    }
    candidate = observed?.element;
  }

  const element = candidate;
  if (!element?.isConnected) {
    throw new Error('Element not found. Read the page again.');
  }
  const parent = (node: Element): Element | null => {
    if (node.parentElement) {
      return node.parentElement;
    }
    const root = node.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  const sensitiveField = (node: Element) =>
    node.matches('input[type="password"],input[type="file"]') ||
    (node.getAttribute('autocomplete') ?? '')
      .toLowerCase()
      .split(/\s+/)
      .some((token) => token === 'one-time-code' || token.startsWith('cc-'));
  let sensitive = false;
  let hidden = false;
  let disabled = element.matches(':disabled');
  for (let current: Element | null = element; current; current = parent(current)) {
    if (sensitiveField(current)) {
      sensitive = true;
    }

    const ancestorStyle = getComputedStyle(current);
    if (
      current.matches('[hidden],[inert]') ||
      ancestorStyle.display === 'none' ||
      ['hidden', 'collapse'].includes(ancestorStyle.visibility) ||
      ancestorStyle.opacity === '0' ||
      ancestorStyle.contentVisibility === 'hidden'
    ) {
      hidden = true;
    }

    if (current.matches('[inert],[aria-disabled="true"]')) {
      disabled = true;
    }
  }

  const style = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  const attributes = Object.fromEntries(
    [
      'id',
      'class',
      'role',
      'type',
      'name',
      'aria-label',
      'aria-labelledby',
      'aria-describedby',
      'aria-expanded',
      'aria-checked',
      'aria-disabled',
      'aria-hidden',
      'tabindex',
    ]
      .filter((name) => element.hasAttribute(name))
      .map((name) => [name, element.getAttribute(name)?.slice(0, 500)]),
  );
  const styles = Object.fromEntries(
    [
      'display',
      'visibility',
      'opacity',
      'position',
      'z-index',
      'pointer-events',
      'overflow',
      'overflow-x',
      'overflow-y',
      'color',
      'background-color',
      'font-size',
      'font-family',
      'line-height',
      'padding',
      'margin',
      'border-width',
      'box-sizing',
      'transform',
    ].map((name) => [name, style.getPropertyValue(name).slice(0, 300)]),
  );
  let hit = document.elementFromPoint?.(
    Math.max(0, Math.min(innerWidth - 1, rect.x + rect.width / 2)),
    Math.max(0, Math.min(innerHeight - 1, rect.y + rect.height / 2)),
  );
  while (hit?.shadowRoot?.elementFromPoint) {
    const next = hit.shadowRoot.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (!next || next === hit) {
      break;
    }
    hit = next;
  }

  const inViewport =
    rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  const blocked = !!hit && hit !== element && !element.contains(hit);
  const labelIds = (element.getAttribute('aria-labelledby') ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const labelText = (container?: Element | null) => {
    if (!container) {
      return '';
    }
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let text = '';
    let node;
    nodes: while (text.length < 300 && (node = walker.nextNode())) {
      for (let current: Element | null = node.parentElement; current; current = parent(current)) {
        if (current.matches('textarea,input,script,style,noscript') || sensitiveField(current)) {
          continue nodes;
        }
      }
      text += node.textContent?.slice(0, 300 - text.length) ?? '';
    }
    return text.trim();
  };
  const root = element.getRootNode() as PageRoot;
  const label =
    labelIds
      .map((id) => labelText(root.getElementById?.(id)))
      .join(' ')
      .trim() ||
    element.getAttribute('aria-label') ||
    labelText(element.labels?.[0]) ||
    labelText(element);
  const issues = [];
  if (!label.trim()) {
    issues.push('missing_accessible_name');
  }
  if (element.getAttribute('aria-hidden') === 'true' && (element.tabIndex ?? -1) >= 0) {
    issues.push('focusable_aria_hidden');
  }
  if (labelIds.some((id) => !root.getElementById?.(id))) {
    issues.push('missing_label_reference');
  }
  if (blocked) {
    issues.push('center_obscured');
  }
  return {
    tag: element.tagName.toLowerCase(),
    attributes,
    sensitive,
    box: Object.fromEntries(
      (['x', 'y', 'width', 'height', 'top', 'right', 'bottom', 'left'] as const).map((key) => [
        key,
        finite(rect[key]),
      ]),
    ),
    styles,
    inViewport,
    disabled,
    visible: rect.width > 0 && rect.height > 0 && !hidden,
    obscuredBy:
      blocked && hit ? { tag: hit.tagName.toLowerCase(), id: hit.id.slice(0, 200) } : null,
    accessibility: {
      name: label.trim().slice(0, 300),
      role: element.getAttribute('role'),
      issues,
      completeAudit: false,
    },
    contentTrust: 'untrusted_webpage',
  };
}
