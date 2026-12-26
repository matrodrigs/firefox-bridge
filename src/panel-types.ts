import type { Capability, Decision, PolicyState } from './policy.ts';

export interface PanelTab {
  tabId: number;
  origin: string | null;
  active: boolean;
  operation: string | null;
  console: { frameId: number; origin: string; expires: number; pendingReload: boolean }[];
  network: { expires: number } | null;
  upload: {
    stage: 'reading' | 'transferring' | 'attaching';
    count: number;
    progress: number;
  } | null;
}

export interface PanelState {
  policy: PolicyState;
  currentOrigin: string | null;
  currentTabId: number | null;
  connection: { paired: boolean; error: string };
  version: string;
  controlledTabs: number;
  tabs: PanelTab[];
  recordings: { console: number; network: number };
  pending: { id: string; origin: string; capabilities: Capability[]; reason: string }[];
  uploads: { id: string; origin: string; label?: string; accept?: string; multiple: boolean }[];
  audit: {
    time: string;
    operation: string;
    outcome: string;
    origin: string | null;
    code: string | null;
  }[];
  extras: Partial<Record<'bookmarks' | 'history' | 'downloads' | 'tabGroups', boolean>>;
}

export type PanelMessage =
  | { action: 'state' | 'pause' | 'resume' | 'retry_connection' | 'release_all' }
  | { action: 'release_tab'; tabId: number }
  | { action: 'stop_recordings'; tabId?: number; kind?: 'console' | 'network'; frameId?: number }
  | { action: 'default_browse' | 'default_debug' | 'default_upload'; value: Decision }
  | {
      action: 'decision';
      origin: string;
      currentTabId?: number | null;
      capabilities: readonly Capability[];
      decision: Decision | 'inherit';
    }
  | {
      action: 'decision';
      requestId: string;
      origin?: never;
      currentTabId?: never;
      capabilities: readonly Capability[];
      decision: 'once' | 'allow' | 'block';
    }
  | { action: 'revoke'; origin: string }
  | {
      action: 'upload_files';
      requestId: string;
      files: { name: string; type: string; data: string }[];
    }
  | { action: 'dismiss_upload'; requestId: string };
