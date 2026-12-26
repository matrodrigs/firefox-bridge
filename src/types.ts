import type { createActivity } from './activity.ts';
import type { PageRequest, DocumentRequest } from './page-types.ts';
import type { Policy } from './policy.ts';

type Tab = browser.tabs.Tab & { id: number; url: string };
type Frame = { frameId: number; url: string };
export type Ticket = ReturnType<Policy['authorize']>;

export type Target = {
  tab: Tab;
  frame: Frame;
  ticket: Ticket;
  frameTicket: Ticket;
  revision: number;
  ancestors: number[];
  allFrames?: boolean;
  controlId: string;
  referenceId: string;
};

export type UploadFile = { name: string; type: string; data: string };

export type UploadSource = {
  count: number;
  read: (progress?: (percent: number) => void) => Promise<UploadFile[]>;
};

export type Geometry = {
  width: number;
  height: number;
  documentId: string;
  mutation: number;
  scrollX: number;
  scrollY: number;
};

type Observation = {
  elements: { ref: string; role: string | null }[];
  matchingRefs?: string[];
  text: string;
  truncated: boolean;
  truncatedElements: boolean;
};

export type PageAction = PageRequest['action'];

export type PageArgs<A extends PageAction> = Omit<
  Extract<PageRequest, { action: A }>,
  keyof DocumentRequest | 'action'
>;

export type PageResult<A extends PageAction> = { frameId: number } & (A extends 'read'
  ? Observation
  : A extends 'geometry'
    ? Geometry
    : A extends 'upload_probe'
      ? { multiple: boolean; accept: string; label: string }
      : A extends 'upload_files'
        ? { attached: Omit<UploadFile, 'data'>[]; mayHaveSubmitted: boolean }
        : Record<string, unknown>);

export type ControllerHooks = {
  browser: typeof browser;
  policy: Policy;
  managed: Map<number, string>;
  getTab: (
    tabId: number,
    capabilities: string[],
    frameId?: number,
    options?: { continuousDebug?: boolean },
  ) => Promise<Target>;
  verify: (target: Target) => Promise<browser.tabs.Tab>;
  page: <A extends PageAction>(
    target: Target,
    action: A,
    args?: PageArgs<A>,
    checkActive?: () => void,
  ) => Promise<PageResult<A>>;
  log: (operation: string, origin: string | null, outcome: string, code?: string) => Promise<void>;
  activity: ReturnType<typeof createActivity>;
};
