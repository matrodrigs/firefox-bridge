# Architecture

Firefox Bridge separates the MCP process, local broker, native messaging host, and Firefox extension. Browser capabilities and policy stay in the extension. The Node side manages transport and an internal local credential.

```mermaid
flowchart LR
  Client[MCP client] <-->|stdio| MCP[MCP server]
  MCP <-->|authenticated loopback HTTP| Broker[Local broker]
  Broker <-->|authenticated poll and results| Native[Native messaging host]
  Native <-->|Firefox native messaging| Background[Extension background]
  Panel[Extension panel] -->|trusted UI messages| Background
  Background --> Policy[Origin policy]
  Background -->|authorized operations| Pages[Tabs and page documents]
```

## Responsibilities

| Module | Responsibility |
| --- | --- |
| `src/contract.mjs`, `src/schema.ts`, `src/tool-types.ts` | Public MCP schemas, runtime validation and derived TypeScript argument types |
| `src/mcp.ts`, `src/mcp-server.ts` | MCP tool/resource discovery and response formatting |
| `src/connection.ts` | Broker startup, compatibility checks, and RPC client |
| `src/broker-main.ts`, `src/broker.ts` | Authentication, extension ownership, bounded request routing, and uncertain-outcome handling |
| `src/version.ts` | Product version, protocol version and request lifetime |
| `src/runtime.ts` | Runtime path, endpoint, and internal transport credential persistence |
| `src/native-host.ts`, `src/native-protocol.ts`, `src/native-types.ts` | Native message framing, automatic broker connection, and correlated extension requests |
| `src/upload-files.ts` | Bounded local file reads, change detection, MIME type inference, and encoding for direct uploads |
| `src/upload-transfer.ts` | Chunked native file transfer, task correlation, bounds and cancellation |
| `src/native-registration.ts` | Per-user host manifests and launchers, restricted to the extension identifier |
| `src/background.ts` | Extension connection loop and trusted panel-message dispatch |
| `src/controller.ts` | Serialized operations, authorization, managed tabs and browser dispatch |
| `src/navigation.ts` | Per-frame navigation revisions, ancestor checks and authorized server redirect tracking |
| `src/activity.ts` | Queued and running requests, tab-scoped cancellation, recorder metadata and upload progress |
| `src/policy.ts` | Origin normalization, permission decisions, expiring grants, and ticket invalidation |
| `src/access-requests.ts` | Missing capabilities, deduplication, expiry, and panel decisions for pending requests |
| `src/page-operation.ts` | Bounded observations, incremental reads, reference checks, control recovery and DOM interactions |
| `src/advanced.ts` | Browser features, screenshot records and authorized network metadata |
| `src/uploads.ts`, `src/file-limits.ts` | Upload sources, shared limits, format validation and manual requests |
| `src/downloads.ts` | Bounded downloads, completion checks and short-lived original bytes for reuse |
| `src/debugging.ts`, `src/debug-page.ts`, `src/console-page.ts` | Fixed page instrumentation and bounded inspection, performance and console workflows |
| `src/diagnose.ts` | Read-only summary of filtered page, console, network and timing evidence |
| `src/panel.ts`, `src/panel-tabs.ts`, `src/panel-dom.ts`, `src/panel-types.ts` | Main and settings views, site access, approvals, controlled tabs and per-session controls |
| `extension/panel.html`, `extension/panel.css`, `extension/bridge.svg` | Shared popup and sidebar layout, controls and banner |
| `src/panel-language.ts`, `extension/_locales/`, `src/panel-shortcuts.ts` | English and Brazilian Portuguese UI strings and Firefox keyboard shortcut settings |
| `scripts/` | Build, setup, diagnostics, packaging, and isolated browser fixtures |

The shared contract is imported by the MCP server, broker, and extension so a request cannot gain acceptance solely by entering at a different boundary. Browser-facing helpers receive explicit dependencies.

## Navigation and observations

The controller checks frame identity against revisions for the target and its ancestors. Screenshots cover every frame. For a top-level navigation, the extension correlates redirect events with the original request and checks access to the resulting document. Tab release removes tracking and cancels queued work for that tab.

The isolated page state stores the current references, a text cursor and at most one complete baseline for incremental reads. A new URL invalidates those observations. Eligible disconnected controls can be matched once before dispatch by unique identity and signature. This recovery never repeats a delivered action.

## Page execution worlds

Ordinary page operations run as fixed extension-injected functions with access to the DOM and extension-owned observation state. They do not accept JavaScript source from the caller. Console capture uses a separate fixed recorder in the page's main world to observe future console calls and errors. Treat the recorder and its output as page-controlled data.

Keep instrumentation minimal and bounded. Debug collectors must not expose an extension messaging capability to page code or treat page-provided records as instructions. The [specification](spec.md#debug-lifecycle) defines cleanup and trust boundaries. Same-document history and fragment changes preserve console state after identity and permission checks. A diagnostic query reuses the same authorization and data filters as individual reads. It neither starts the collectors nor reloads the page.

## File uploads

For a local-path upload, the local runtime keeps the absolute paths. The broker checks native upload support and the native host checks the extension handshake. The extension verifies the target origin, document and control before requesting bytes. The host reads the selected files and sends their basenames, MIME types and base64 data in bounded native messages. The panel receives progress information without local paths or file contents.

For a bridge download, the extension keeps a bounded, expiring copy of the original bytes in memory. Before reuse, the extension checks access to the source and queries Firefox for completion and file presence. The browser never needs to send the saved path to the client.

When the caller supplies neither source, the user chooses and confirms files in the panel. All flows share [attachment checks and limits](spec.md#file-transfer-boundaries). The extension rechecks the target before assigning an input's file list or dispatching a synthetic drop.

## Storage and lifecycle

Persistent extension storage holds connection identity, access policy, the panel language preference and the bounded operation audit. The popup, sidebar and options page listen for language changes through Firefox storage. Changing the language leaves policy and pending requests intact. The Node runtime stores the internal transport credential outside the checkout. Observations, screenshots, pending work, and debug buffers are session data and are invalidated according to their owning lifecycle. Firefox starts the registered native host. Reconnection is automatic and does not require a user-managed token.

Setup registers the host for the current user and requests shutdown of an authenticated incompatible Firefox Bridge broker when updating. It does not stop an unrelated service merely because it occupies the expected port. Reconnection after a broker restart restores the channel without replaying a delivered operation.

The broker and its clients check both the product version and the wire protocol. Protocol 4 carries a request’s original enqueue time and deadline through the native host. The extension serializes operations. It can reject stale work after a panel release or a stop request, even when the broker had yet to deliver the task. Reconnection cannot restore an invalid observation or authorization ticket.

## Build and packaging

The implementation uses strict TypeScript modules and a shared MCP contract. esbuild bundles the extension background/panel and the Node MCP/broker/native-host entry points. The build also bundles the TypeScript modules used by the setup and diagnostic scripts. The packager verifies selected archive entries, includes third-party license notices and excludes local state.

The extension and local runtime are installed separately. The runtime package contains compiled bundles and setup helpers so users can register the bridge without installing development dependencies. The Codex installer stages its own copy of the MCP server and broker bundles. Rerun the installer after a rebuild to refresh that copy. Source archives support reproducible builds. The generated checksums identify the exact packaged files.
