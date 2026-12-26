import type { NetworkSnapshot } from './advanced.ts';
import type { debugPageOperation } from './debug-page.ts';
import type { ConsoleSnapshot } from './debugging.ts';

type PageTimings = Extract<ReturnType<typeof debugPageOperation>, { resources: unknown[] }>;

type Evidence = {
  tabId: number;
  page: NonNullable<PageTimings['page']>;
  logs: ConsoleSnapshot;
  network: NetworkSnapshot;
  performance: Omit<PageTimings, 'page'> & { hiddenResources: number; truncated: boolean };
  limit: number;
};

export function diagnosis({ tabId, page, logs, network, performance, limit }: Evidence) {
  const entries = logs.entries.slice(-limit);
  const issues = {
    consoleErrors: logs.recording ? entries.filter((item) => item.level !== 'warn').length : null,
    consoleWarnings: logs.recording ? entries.filter((item) => item.level === 'warn').length : null,
    failedRequests: network.recording ? network.entries.length : null,
  };
  const limitations = [],
    nextSteps = [];
  if (logs.pendingReload) {
    limitations.push('The console recorder is waiting for the reload to finish.');
    nextSteps.push('Run firefox_diagnose again when the page has loaded.');
  } else if (!logs.recording) {
    limitations.push('No console recording is available. Earlier messages cannot be recovered.');
    nextSteps.push(
      'Start firefox_console before reproducing the issue to capture new warnings and errors.',
    );
  } else {
    limitations.push(
      'Page instrumentation covers the top document only and can miss early scripts.',
    );
  }

  if (!network.recording) {
    limitations.push(
      'Network recording is off. Resource timings alone cannot establish whether all requests succeeded.',
    );
    nextSteps.push(
      'Start firefox_network before reproducing the issue to capture failed requests.',
    );
  } else {
    limitations.push('Recorded requests can include earlier pages in the same tab and origin.');
  }

  if (performance.hiddenResources) {
    limitations.push('Some resource timings are unavailable under the current access rules.');
  }
  if (performance.resourceBufferLimited) {
    limitations.push('The browser may have discarded earlier resource timings.');
  }

  if (
    logs.dropped ||
    network.dropped ||
    logs.entries.length > limit ||
    network.truncated ||
    performance.truncated
  ) {
    limitations.push(
      'Some entries were dropped or omitted. Counts describe only the entries shown.',
    );
  }

  if (page.online === false) {
    nextSteps.push('Check the browser’s offline mode and network connectivity.');
  }
  if (issues.failedRequests) {
    nextSteps.push('Check the failed requests for HTTP status codes or browser errors.');
  }
  if (issues.consoleErrors || issues.consoleWarnings) {
    nextSteps.push('Review the console sources and stack frames alongside the request timings.');
  }

  if (!nextSteps.length) {
    nextSteps.push(
      'Inspect the affected element with firefox_inspect and check for a loading or visibility issue.',
    );
  }

  const timing = <T extends PageTimings['resources'][number]>(item: T) => ({
    ...item,
    url: item.url?.slice(0, 1000) ?? null,
  });

  return {
    tabId,
    page,
    issues,
    limitations,
    nextSteps,
    console: { ...logs, entries, truncated: logs.entries.length > limit },
    network: {
      ...network,
      entries: network.entries.map((item) => ({
        ...item,
        url: item.url.slice(0, 1000),
        method: item.method?.slice(0, 32),
      })),
    },
    performance: {
      ...performance,
      navigation: performance.navigation && timing(performance.navigation),
      resources: performance.resources.map(timing),
    },
    contentTrust: 'untrusted_webpage',
  };
}
