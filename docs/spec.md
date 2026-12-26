# Behavioral specification

This specification defines the behavior maintained by tests. The input schemas live in `src/contract.mjs` and are exposed through MCP tool discovery. The [reference](reference.md) lists the tools and their limits.

## Authorization

1. A new profile starts enabled with `defaultBrowse`, `defaultDebug`, and `defaultUpload` set to `allow`. Saved values override the bundled defaults individually. Updates preserve a saved pause and all per-origin rules. Downloads default to `ask`. The panel can set the upload default to `allow`, `ask`, or `block`. An explicit site rule takes precedence over that default.
2. Only the trusted extension panel can change policy. MCP callers may request access but cannot approve it, alter the defaults, enable optional permissions, or retrieve local credentials.
3. Site identity is the exact HTTP/HTTPS origin. URLs with embedded credentials and non-HTTP(S) targets are rejected. Private tabs are excluded.
4. Explicit per-origin blocks override global defaults and one-operation grants. **Block this site** blocks all capabilities for the displayed origin. Removing a rule restores inheritance.
5. An operation obtains a capability ticket, then revalidates policy and target state around asynchronous browser work. A ticket lasts up to 30 seconds. A policy version change invalidates tickets even when the resulting permission appears equivalent.
6. Frame operations require read access to the top document and the operation's capabilities for the frame. Unauthorized frame URLs are not exposed by discovery. A screenshot requires read and capture access for every frame.
7. Console and network capture start only on request and require persistent read and debug access. A start rejected for lack of persistent access leaves one-operation grants available for an inspection or performance query.
8. Access requests check existing grants without consuming them, reject explicit blocks, and prompt only for missing capabilities. Keep at most 20 pending requests. Equivalent requests share an ID and expire after ten minutes even with the panel closed. Partial grants update the prompt in place. A covering grant clears overlapping prompts. An approval can grant only capabilities shown in the panel. For frame operations, check both origins before spending a grant. A same-origin frame uses one ticket.
9. **Allow once** expires after five minutes. A matching authorization consumes the grant even when the operation later fails. Pausing or changing a default clears all unspent grants. Changing a site rule clears grants for that origin.

## Panel behavior

The main panel shows connection and access state independently. Keep pending access and file requests visible outside the collapsed activity list. Show the current origin with its browsing, debugging and upload controls. Verify the active tab and origin again before applying a current-site decision. **Edit rule** opens the blocked site's rule in **Settings → Site access**.

The tabs summary starts collapsed. Show the count of controlled tabs and indicate active recording and transfer progress when applicable. Expanding the summary exposes per-tab controls, **Stop all** during recording and **Release all** for multiple tabs. Refreshing activity must preserve the user's expansion choice.

The gear opens **Settings**. The back button or **Esc** returns to the main panel. An open upload popover or active shortcut editor handles **Esc** first. A pending request in Settings offers a return to the first available request action. Store `panelLanguage` in `browser.storage.local` independently of policy. The supported values are `auto` (follow Firefox, the default), `pt-BR` and `en`. Apply changes across open panels in the same Firefox profile without changing the browser language, site access or selected files. Translate notices and accessible labels in place. Preserve focus on the current permission control.

## Managed tabs and navigation

Using a tab makes it controlled by the bridge. Child tabs opened by controlled tabs inherit management. Navigation protection checks each document request, including redirects and subframes. Ordinary subresource requests continue to work.

A top-level navigation may follow a server redirect to another authorized origin. Correlate each redirect with the expected request ID and URL. Recheck read and navigate access at each destination and match the final commit to the authorized chain. A new, unrelated cross-origin navigation cannot complete the original operation. A short-lived top-level grant cannot authorize a subframe.

Track navigation in the target frame and its ancestors. A document change anywhere in that chain invalidates an operation in progress, including navigation back to the same URL. An unrelated sibling frame may navigate without interrupting a read or wait. Screenshots cover the entire viewport and require stable authorization and identity across all frames.

Page reads, input, navigation and screenshots target the specified tab ID. Opening a tab uses a regular Firefox window and selects the tab by default. With `active: false` the existing tab stays selected.

`firefox_tab_action` accepts the optional boolean `bypassCache` only for `reload`. Reload requires read, interact, and navigate access. The default uses normal cache behavior. Setting `bypassCache: true` applies to that reload alone. An unconfirmed reload returns `ACTION_OUTCOME_UNCERTAIN` and the bridge never retries it automatically.

Releasing control during window selection cancels the operation before tab creation. Once Firefox has created the tab, a navigation failure reports its ID and the cause so the caller can inspect it.

Releasing a tab restores manual navigation, cancels its queued requests and pending file selections, ends its debug sessions, and invalidates references, screenshots and text cursors. A read or wait in progress must recheck ownership after a panel release. The panel can release one tab or all of them immediately. MCP release calls follow the ordinary request queue. Site rules survive release. Pausing suspends agent operations and retains navigation protection on controlled tabs.

Navigation can occur between a browser API call and verification. Responses whose observation no longer matches the target are rejected. When an action has already produced an effect, a later verification failure cannot undo it. Callers must inspect before repeating.

## Observation and action

Page readings are bounded and mark page content as untrusted. Secret input values are excluded. Join adjacent inline content without inventing word breaks. Preserve boundaries between blocks and at visible line breaks. Waits normalize whitespace and case when matching text. Interactive elements receive references tied to the current snapshot and their observed state.

A read with `sinceSnapshotId` may replace text and elements with a delta against the preceding complete observation of the same document, URL and control session. Store one baseline up to 131,072 UTF-16 code units of text and serialized controls. Fall back to a regular read if either observation is incomplete, too large, or unavailable. A cursor and a delta request are mutually exclusive. Always use the returned snapshot ID for the next action.

Before a referenced interaction, verify that the document and snapshot match and the target remains connected, enabled, and consistent with the observation. Visibility is required except when attaching files to an observed file input. Pointer interactions must act on an available hit-tested target. Mutations invalidate references.

Before dispatch, a click, fill, select or key operation may recover once from a disconnected control. Require a unique original and replacement identity by `id` or `data-testid`, the same root and form, a matching signature, a complete identity scan, and a non-sensitive target. Return `recovered: true` on success. Never apply this substitution to uploads, scrolling or coordinate actions. Never replay a delivered action.

Scroll the document by default. Scrolling a panel requires its current snapshot and reference, a visible non-sensitive element with scrollable overflow, and a matching signature. Report actual movement, even when the scroll reaches a boundary.

Coordinate actions require a recent, single-use screenshot record. Validate screenshot ownership, expiry, policy version, image bounds, document identity, mutation count, viewport size, and scroll offsets before translating image pixels into CSS pixels. A coordinate observation does not authorize interaction inside another frame.

The screenshot tool returns the visible page as a PNG image content block with separate tab, dimension, trust, and coordinate metadata. A client can inspect the pixels independently of the page text.

Waits poll read-only observations for a bounded interval and return the latest snapshot. They do not replay a click or fill. Navigation and changed authorization terminate the wait rather than silently selecting a new document.

An absence condition requires complete coverage of the relevant text and controls. A bounded observation that cannot settle the condition reports incomplete coverage at the deadline. Waits match complete observed control names. Focused searches match complete names, roles and non-sensitive values before clipping displayed metadata or limiting the number of results.

Each page text continuation rechecks read access and consumes a cursor tied to the document, URL, control session, and observed DOM mutation count. Successive chunks preserve the first snapshot's references. A cursor buffers a bounded fragment even for a single large text node. A DOM mutation or fresh observation discards the old cursor.

Synthetic pointer/keyboard events cannot acquire native trusted-event status. The implementation must report unsupported actions honestly rather than claiming success based solely on event dispatch. Callers verify the resulting page state.

After a mutating injection is dispatched, a rejected injection, missing result, page error, or failed final verification returns `ACTION_OUTCOME_UNCERTAIN`. A page handler may have produced effects before failing, even when the final click did not complete. Inspect before retrying. Pure preflight authorization failures and read-only queries retain their ordinary errors.

## Debug lifecycle

Console capture installs a fixed recorder in the selected page world, never arbitrary caller code. Treat page-world data as untrusted. The page can detect or tamper with the recorder. Capturing one document does not imply capture of workers or other frames.

Console and network buffers have explicit entry/session limits and expiry. Loss of required permissions, pause, tab release, and closure clear associated debug state. Unrelated policy changes preserve sessions that remain authorized. Network capture can survive same-origin navigation but ends on a different top-level origin. Revoking access to an external origin removes its buffered network entries.

The panel receives per-tab activity, upload progress and recording metadata, including pending console restarts. Keep recording contents and local paths out of this view. A targeted stop clears the selected tab's network session or the selected frame's console session. **Stop all** clears both collectors across tabs. Each stop cancels matching pending or queued starts and leaves unrelated tab control, observations, file requests and policy intact.

A same-origin history or fragment change within one document preserves the console buffer and its original expiry. Reauthorize reads and check the recorder session, document and current URL. A change during a read can invalidate that result. Page references still expire on URL changes.

Document navigation discards the old console buffer. Only a bridge-initiated reload can restart an active top-level recorder. Firefox must commit a reload of the exact same URL, and the recorder must restart within 15 seconds and before the original expiry. The bridge rechecks authorization and tab control. The new recorder starts empty and keeps the original expiry. It can miss early scripts. While restart is pending, reads return `pendingReload: true` with no entries. Stopping collection or navigating elsewhere cancels the restart.

Every read rechecks authorization. Network and performance results omit unauthorized origins. Network entries require persistent access for each request origin. A performance query consumes at most one grant per external origin, only if it returns a timing for that origin. Filtering or truncating all of that origin's entries preserves its grant.

`firefox_diagnose` checks read and debug access once for the top document and revalidates the target around asynchronous work. Combine page state, authorized console warnings and errors, failed network requests and resource timings. Apply the same origin and data filters as the underlying collectors. Use null counts when recordings are unavailable and report coverage limits. This operation must never start recording, reload a tab, or replay an action.

Network and timing URLs exclude query strings and fragments. Network collection excludes headers, cookies, and request and response bodies. Console capture includes resource load failures. Reads omit entries whose source URL lacks persistent read or debug access. The bridge attempts to hide unauthorized HTTP/HTTPS URLs in console text and remove queries and fragments from recognized URLs. All console text remains untrusted and can include sensitive data.

Exception and rejection stacks are optional. Return at most eight authorized web frames and 1,000 characters per stack. Exclude URL queries and fragments. DOM inspection returns an allowlist of properties rather than raw HTML, input values, or caller-selected arbitrary expressions. An ambiguous selector is an error. Debug output is never copied into the operation audit.

## File-transfer boundaries

Uploads require a matching document, snapshot, control session and reference. Limit each transfer to 10 files and 25 MiB in total. Default input mode requires an enabled file input, which may be hidden. Recheck the root, form, attributes, and current file selection before attachment. A single-file input accepts exactly one file. Check supported `accept` rules against the filename extension and declared MIME type before delivery.

Direct uploads require read, interact and upload access for the target and read access for its top document. Probe the target before requesting bytes. Recheck authorization, document identity and control after transfer. Accept either `filePaths` or `downloadIds`. For paths, the local runtime accepts 1–10 distinct absolute local paths to regular files. Reject final symbolic links and changes detected during reading. Keep directory paths out of the extension, page, tool response and audit.

Input mode sets the file list and dispatches one `input` event followed by one `change` event. Return `attached` on success. Drop mode requires a visible, non-sensitive target that passes hit testing. Send empty preview files with MIME types during `dragenter` and `dragover`. Deliver bytes only in a synthetic `drop` after the same target cancels `dragover` and passes validation again. Return `drop_dispatched` without claiming that the site accepted the files.

Both direct modes return filename and MIME metadata and `mayHaveSubmitted: true`. Sites can send files immediately. Never repeat a delivered attachment automatically.

When neither source is supplied, the user chooses files and confirms attachment in the panel. Confirmation authorizes only that transfer, even if delivery fails. Navigation in the target frame or its ancestors cancels pending file selection requests. All flows respect upload blocks.

Keep at most ten pending file selections. Each expires after five minutes. Status reads, approval, and admission of new uploads enforce the same deadline. Retain at most 50 completed, cancelled, expired, or failed requests when pruning upload history.

A download is a direct GET request of at most 20 MiB to an authorized HTTP/HTTPS origin. Require the optional Firefox downloads permission and source read and download access for creation, management and reuse. List only downloads whose source has persistent access. Reject redirects and unsafe filenames. Use Firefox's conflict handling to avoid overwriting files. Download management and reuse are limited to IDs created by this bridge session. The bridge never launches downloaded content.

Preserve at most 50 MiB of original download bytes in memory for up to ten minutes after Firefox accepts each download. Evict oldest copies first. Clear copies on pause, interruption, removal, or loss of required access. Before reuse, verify source read and download access, refresh Firefox's state and existence information, and reject incomplete, missing, expired or evicted files. Reuse only the original bytes in the requested order. Never read a saved path or include it in a response.

## Local protocol and recovery

Firefox connects to a registered native messaging host restricted to the extension identifier. The host starts automatically and bridges the extension to the local broker without manual pairing.

The broker binds to loopback and authenticates requests with an automatically managed random 256-bit key. Validate the Host header, allowed origin, client identity, protocol version, and extension version. A running incompatible broker or extension returns a compatibility error.

Protocol 4 carries the broker enqueue time and deadline with each task. Panel release and stop operations also apply to matching requests still in the local broker queue. Each RPC is correlated with a unique request ID and can be delivered once. Limit the broker to 20 outstanding requests with a lifetime of 45 seconds each. Bound request body sizes. Expired/disconnected requests must not remain available for future execution. Late or unrelated extension responses must not resolve another client's operation.

The controller checks the deadline and native connection cancellation when a queued operation reaches execution. Disconnecting cancels queued operations from that port. Actions already dispatched may still take effect. Both MCP callers and native hosts must send matching protocol and release versions.

Timeout before delivery and uncertain outcome after delivery are distinct. No component automatically replays a mutating operation after delivery. Reconnection resumes the channel for new requests.

Tool discovery works independently of the local broker. Resource discovery reports connection and authorization errors. Losing an RPC response leaves the outcome unknown. During shutdown the broker distinguishes queued requests from requests it already delivered.

The local key file is runtime state and never belongs in an archive or repository. Profiles, logs, screenshots, downloaded fixtures, and test artifacts are excluded from release packages. The audit stores operational metadata rather than request payloads.

## Compatibility

The interface is a Firefox WebExtension paired with a local MCP server. Browser chrome, private tabs, internal pages, native dialogs, and other desktop applications are outside its scope.
