import type { ToolArgs, ToolName } from './tool-types.ts';
import type { Geometry, UploadFile } from './types.ts';

type PageArgs<T extends ToolName> = Omit<ToolArgs<T>, 'tabId' | 'frameId'>;
type UploadTarget = Pick<PageArgs<'firefox_upload'>, 'snapshotId' | 'ref' | 'mode'>;
export type Point = { x: number; y: number };
export type DocumentRequest = { expectedUrl: string; controlId: string };

export type PageRequest = DocumentRequest &
  (
    | { action: 'geometry' }
    | { action: 'context' }
    | ({ action: 'media'; command: PageArgs<'firefox_media'>['action'] } & Omit<
        PageArgs<'firefox_media'>,
        'action'
      >)
    | ({
        action: 'point';
        observation: Geometry;
        command: PageArgs<'firefox_point'>['action'];
      } & Point)
    | ({ action: 'read'; waitText?: string } & PageArgs<'firefox_read_page'>)
    | ({ action: 'find' } & PageArgs<'firefox_find'>)
    | ({ action: 'scroll' } & PageArgs<'firefox_scroll'>)
    | ({ action: 'click' } & PageArgs<'firefox_click'>)
    | ({ action: 'key' } & PageArgs<'firefox_key'>)
    | ({ action: 'fill' } & PageArgs<'firefox_fill'>)
    | ({ action: 'select' } & PageArgs<'firefox_select'>)
    | ({ action: 'upload_probe' } & UploadTarget)
    | ({ action: 'upload_files'; files: UploadFile[] } & UploadTarget)
  );

export type Control = Element & {
  form?: HTMLFormElement | null;
  labels?: NodeListOf<HTMLLabelElement> | null;
  type?: string;
  href?: string | SVGAnimatedString;
  value?: unknown;
  readOnly?: boolean;
  checked?: boolean;
  multiple?: boolean;
  tabIndex?: number;
  isContentEditable?: boolean;
  focus?: (options?: FocusOptions) => void;
};

export type PageRoot = Document | ShadowRoot;

export type ControlInfo = {
  ref: string;
  tag: string;
  role: string | null;
  label: string;
  type: string | null;
  disabled: boolean;
  readonly: boolean;
  sensitive: boolean;
  inViewport: boolean;
  shadowRoot: boolean;
  hidden?: boolean;
  accept?: string;
  multiple?: boolean;
  dropTarget?: boolean;
  scrollable?: boolean;
  scroll?: Point & { maxX: number; maxY: number };
  href?: string;
  value?: string;
  checked?: boolean;
  expanded?: string | null;
  options?: { value: string; label: string; selected: boolean; disabled: boolean }[];
};

type ObservedControl = {
  element: Control;
  signature: string;
  root: PageRoot;
  form?: HTMLFormElement | null;
  files?: FileList | null;
  key: string | null;
};

export type TextStream = {
  id?: string;
  nodes: Generator<string, boolean>;
  remaining: string;
  url: string;
  mutation: number;
};

export type PageState = {
  controlId: string;
  id: string;
  snapshotId: string | null;
  snapshotUrl?: string;
  mutation: number;
  roots: WeakSet<PageRoot>;
  observer: MutationObserver;
  signature: (element: Control, observedLabel?: string) => string;
  refs: Map<string, ObservedControl>;
  textCursor?: TextStream | null;
  baseline?: { snapshotId: string; text: string; controlsByRef: Map<string, string> } | null;
};

export type PageScope = typeof globalThis & { __firefoxBridgeDocument?: PageState };
