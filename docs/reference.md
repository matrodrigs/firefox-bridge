# Technical reference

## MCP tools

This reference covers the 33 tools in Firefox Bridge 0.3.0. MCP tool discovery returns the schemas supported by the installed build. Use `tabId` to target an authorized tab, including a background tab. Optional `frameId` selects a frame within it. Omitting `frameId` selects the top document.

| Tool | Purpose |
| --- | --- |
| `firefox_status` | Connection, enabled state, and available capabilities |
| `firefox_request_access` | Submit an exact-origin permission request to the panel |
| `firefox_list_tabs` | List tabs with permanent read access |
| `firefox_open_tab` | Open an authorized HTTP/HTTPS URL. Set `active: false` to keep the current tab selected. The default is `true`. |
| `firefox_navigate` | Navigate an authorized tab to an authorized destination |
| `firefox_read_page` | Read visible text and controls or request a delta from the last complete snapshot |
| `firefox_find` | Find observed controls by text, label, value, or role |
| `firefox_wait` | Wait for text or a semantic role to appear/disappear, returning a fresh observation |
| `firefox_click` | Click an observed element after checking its current state |
| `firefox_fill` | Fill a supported ordinary field or editable element |
| `firefox_select` | Select observed options in a native select |
| `firefox_key` | Send a supported key to an observed element |
| `firefox_scroll` | Scroll a document or an observed panel in CSS pixels |
| `firefox_screenshot` | Capture the authorized tab as PNG with a capture identifier |
| `firefox_point` | Click, double-click, hover, or context-click in a recent screenshot |
| `firefox_frames` | List accessible frames |
| `firefox_context` | Read the document URL, title, and text selection |
| `firefox_tab_action` | Activate, reload, pin, unpin, or close a tab. Only `reload` accepts `bypassCache`. |
| `firefox_tab_history` | Move backward or forward within tab history |
| `firefox_tab_group` | List, create, update, or ungroup authorized tabs |
| `firefox_release_tab` | Return a controlled tab to manual navigation |
| `firefox_bookmarks` | Search bookmarks or create one for an authorized URL |
| `firefox_history` | Search recent history, filtered to readable origins |
| `firefox_download` | Download a bounded file from a direct authorized URL |
| `firefox_downloads` | List, wait for, pause, resume, or cancel this session's bridge downloads |
| `firefox_upload` | Attach local files or reusable downloads to an input or drop area, or request manual selection |
| `firefox_upload_status` | Check the state of a manual file selection request |
| `firefox_media` | Inspect HTML5 media/captions or play, pause, and seek |
| `firefox_diagnose` | Summarize loading state, captured problems, timings and gaps in the available evidence |
| `firefox_network` | Start, read, clear, or stop a network metadata buffer |
| `firefox_console` | Start, read, clear, or stop page console/error collection |
| `firefox_inspect` | Inspect an element's geometry, computed styles, and accessibility signals |
| `firefox_performance` | Read document navigation, paint, and resource timings |

Authorized tabs are also exposed as MCP resources at `firefox://tab/<tabId>`. Reading a resource performs the same authorized page observation. Resource discovery requires persistent read access.

Tool discovery works before the broker connects. Resource discovery returns an error with the bridge code in its data when access is paused or Firefox is disconnected. An empty successful list means there are no tabs with persistent read access.

## Panel controls

The main panel shows the connection, the **Enable** or **Pause** action, pending requests and the current site's permissions. The gear opens **Settings**. Use the back button or press **Esc** to return. When upload help or the shortcut editor is open, the first **Esc** dismisses it. While a request is pending, **Pending requests** takes you back to the first available action.

**Language.** Under **Settings → Panel language**, choose **Automatic (Firefox)**, **Português (Brasil)** or **English**. Automatic mode follows Firefox and falls back to English. The choice applies to the popup, sidebar and options page in the current profile. The selection updates open panels without discarding selected files. Firefox's own menus and shortcut descriptions follow the browser language.

**Shortcuts.** The suggested sidebar shortcut is **Ctrl+Shift+Y**. The popup starts without a shortcut. In **Settings → Keyboard shortcuts**, select a command and press a key combination. Press **Esc** to cancel editing, **Backspace** or **Delete** to clear, or use **Reset** to restore its default. Firefox can reject conflicting combinations.

**Live activity.** The collapsed tabs list shows the number of tabs in use, active recordings and direct upload progress. Expand it to see each tab's ID, origin, current operation and recording time remaining. The panel remembers this choice until it closes, including when the list becomes temporarily empty. **Release** returns one tab to manual control, cancels queued work for it and invalidates its observations, pending file selections and recordings. With multiple controlled tabs, **Release all** applies this to every tab in the list. Site rules remain in place. An operation already delivered to a page may still have an effect.

**Past operations.** Open **Settings → Recent activity** to review the 30 most recent operations.

## Permissions

Rules apply to the exact combination of scheme, host and port. `https://example.com`, `http://example.com`, and `https://example.com:8443` are different origins.

| Panel control | Capabilities |
| --- | --- |
| **Browsing** | `read`, `interact`, `navigate`, `capture` |
| **Downloads** | `download` |
| **Uploads** | `upload` |
| **Debugging** | `debug` |

New profiles start enabled. Under **Settings → Site access**, **Browsing**, **Debugging**, and **Uploads** each default to **Allow** and can independently be set to **Ask**. **Uploads** also supports **Block** as a default. Downloads default to **Ask**. Each saved setting overrides the corresponding value in `extension/user-defaults.json`. A saved pause and existing site rules survive updates. Missing debugging and upload defaults inherit **Allow**.

**Block this site** blocks every capability for the displayed origin, including transfers. A block overrides defaults and one-operation grants. Choose **Edit rule** to open the blocked site's settings. Adjust individual controls or select **Remove** to restore all defaults for that origin. **Pause** stops assistant access across sites.

Under **Current site**, change browsing, debugging, or uploads for just the displayed origin. Choose the option marked **(default)** to follow the global setting again. **Custom** means the individual browsing permissions differ. Select the information button beside **Uploads** to review what direct access permits.

**Allow once** expires after five minutes. Authorizing a matching operation consumes the grant even if a later step fails. Pausing or changing a default clears unspent grants. Editing a site rule clears grants for that origin. Console and network recording require persistent read and debug access. A start rejected with `PERSISTENT_DEBUG_REQUIRED` preserves the one-operation grant.

`firefox_request_access` returns `already_allowed` with the grant scope (`persistent` or `once`) and the extension's enabled state when the requested permissions already exist. Otherwise it returns `pending_user`, the missing capabilities, request ID and expiry time. Up to 20 requests can be pending at once. Equivalent requests reuse the same ID until it expires after ten minutes. An explicit block returns `SITE_BLOCKED`. Checking existing access preserves one-use grants. The panel displays the requested actions and the assistant's reason.

A partial approval keeps the request ID and updates the remaining permissions in the panel. A single unspent one-operation grant that covers an overlapping request clears that prompt.

`firefox_status` reports `enabled`, `defaultBrowse`, `defaultDebug`, and `defaultUpload`. The `approvedSites` count includes only origins with an explicit allow rule, so it can be zero even when defaults allow access. The `optionalPermissions` field reports Firefox's current bookmarks, history, downloads, and tab group grants.

Bookmarks, history, downloads, and tab groups also require optional Firefox permissions enabled under **Settings → Browser features**. Group operations require every member tab to be authorized. History search covers the last 30 days and returns at most 100 matching records.

## Observations and interactions

`firefox_read_page` returns bounded visible text, element metadata, `snapshotId`, and references. The default text limit is 20,000 characters per call. Callers can request 1,000–50,000. At most 500 interactive elements are returned. Sensitive field values are omitted. Pass `nextCursor` as `cursor` on the same tab and frame to continue reading text. Continuations keep the first snapshot's references and omit repeated element metadata. A DOM mutation, new snapshot, URL change, or tab release expires the cursor. A null cursor with `truncated: true` indicates the traversal limit.

For an incremental read, pass `sinceSnapshotId` from the last complete observation of that document. Omit `cursor`. A delta response includes the new `snapshotId` and a `delta` object in place of top-level `text` and `elements`.

| Delta field | How to use it |
| --- | --- |
| `sinceSnapshotId` | Confirm this matches the snapshot you hold. |
| `text` | Keep the prior text if null. Otherwise replace `deleteCount` UTF-16 code units at zero-based `start` with `insert`. |
| `elements` | Add or replace each returned control by `ref`. |
| `removedRefs` | Remove these references from the previous result. |

Use the new snapshot ID even when the delta is empty. If the baseline expired or either observation was truncated or exceeded the 131,072-character storage budget, the tool returns a regular read. A fresh find, a different URL, or a new control session also prevents reuse of the old baseline.

`firefox_find` searches the full observed label, role and non-sensitive value before applying `maxResults` (default 50, range 1–500). It can reach controls beyond the first 500. Displayed labels contain up to 300 characters and values up to 1,000, so a matching suffix may fall outside the preview. The result includes fresh references and sets `truncatedElements` when the scan or result limit leaves controls unreported.

Starting a fresh read, find, or wait replaces the document's previous references. Text continuations preserve them. A referenced action checks the target again. Hidden controls are excluded except for [file inputs used for uploads](#uploads). Read again after acting.

If a site rerenders a control, click, fill, select and key actions can locate a disconnected target once before dispatch. The replacement must share a unique `id` or `data-testid`, the same document or shadow root, form, role, label and observed state. Ambiguous, sensitive, disabled or changed controls fail the check. A successful substitution returns `recovered: true`. This never repeats an action already dispatched.

To scroll the window, pass `tabId`, a required vertical `y` and optional horizontal `x` to `firefox_scroll`. Each offset is an integer from −10,000 to 10,000 CSS pixels. To scroll a panel, search for `scrollable` with `firefox_find`, then add the observed `snapshotId` and `ref`. Panel metadata includes `scrollable: true` and `scroll` with `x`, `y`, `maxX` and `maxY`. The action returns `scrolled`, final `x` and `y`, and actual `deltaX` and `deltaY`. Read again even if the panel was already at its limit.

Observations traverse open shadow roots and include native/explicit roles, accessible labels, checked/readonly/disabled state, and viewport metadata. Clicks scroll the target into view, wait briefly for stable geometry, test multiple points for occlusion, and recheck after pointer handlers before activating the target. Filling uses native value setters and input events for framework compatibility. Contenteditable text is inserted literally. Enter and Space activate supported native controls, and Tab advances focus. Other supported keys dispatch synthetic events without promising native editing behavior.

`firefox_wait` requires `text`, `role`, or both. The default `state` is `present`. `timeoutMs` accepts 0–10,000 milliseconds and defaults to 5,000. Text matching ignores case and normalizes whitespace. Adjacent inline spans can form one word. Block changes and visible line breaks separate text. When both are supplied, the observed control must have the exact role and its full label must contain the text. A successful wait returns a fresh snapshot and matching elements. If the snapshot's text or element limits prevent a conclusion, the tool returns `OBSERVATION_INCOMPLETE` at the deadline.

Navigation in the target frame or any ancestor can interrupt an in-progress wait. An unrelated sibling frame can navigate independently. Screenshots require all frames to remain stable. A panel release can interrupt an operation in progress. MCP calls are serialized, so `firefox_release_tab` takes effect when it reaches the front of the queue.

`firefox_open_tab` and `firefox_navigate` follow authorized HTTP/HTTPS server redirects. The response includes the final tab URL and a `redirected` flag. Each destination needs read and navigate access. An unrelated cross-origin transition or a blocked destination can produce `NAVIGATION_CHANGED`. Inspect the tab before trying again.

If `firefox_open_tab` returns `TAB_CREATED_NAVIGATION_FAILED`, Firefox already created a tab. Inspect the reported `tabId` before retrying. The error includes the underlying `causeCode`, such as `TAB_RELEASED` or `AUTHORIZATION_CHANGED`. If Firefox fails to confirm creation, the tool returns `ACTION_OUTCOME_UNCERTAIN` and asks the caller to inspect the window.

For `firefox_tab_action` with `action: "reload"`, set `bypassCache: true` to bypass the browser cache for that reload. The default is `false`. The result `reloading: true` means Firefox accepted the request. Check the new document before acting. If Firefox fails to confirm the reload, the tool returns `ACTION_OUTCOME_UNCERTAIN`.

`firefox_screenshot` returns the visible page as an MCP image block (`image/png`). A vision-capable client can analyze canvas drawings, icons, images, and layout directly. The accompanying metadata includes the tab ID, URL, trust marker, image width and height, and `screenshotId`. To see another part of the page, scroll and capture again.

Screenshots are PNG images limited to 5 MiB and use image pixel coordinates. `firefox_point` converts them to viewport CSS coordinates and requires the associated `screenshotId`. A capture is valid for at most 60 seconds, for one coordinate operation, and only while its recorded document, mutation count, viewport, scroll position, and permissions remain valid. Coordinate tools do not automatically cross iframe boundaries.

Clicks and key actions are DOM events, not native operating-system input. Trusted-event checks, native dialogs, protected pages, and closed shadow roots remain outside this interface. Passwords, card details, and authentication codes require manual entry.

## Debugging

All inspection tools require read and debug access for the target document. Frame origins are checked separately. Debug data is untrusted and may include site-provided text. Console text can contain sensitive information intentionally logged by the site. Debug data is returned to the MCP client but not copied into the operation audit log.

Expand the tabs in use at the bottom of the main panel and choose **Stop** beside an individual frame's console recorder or a tab's network recording. **Stop all** ends both kinds of recording across tabs, including pending restarts, and clears their buffers. Stopping collection keeps tabs under control and leaves site rules, screenshots and pending uploads in place.

### Page diagnosis

`firefox_diagnose` takes `tabId` and optional `maxResults` (1–50, default 10 per collection). It reads the top document with read and debug access. It does not start a recorder, reload the page or run a page action.

| Result | Meaning |
| --- | --- |
| `page` | URL without query or fragment, title, readiness, visibility, browser online indicator and presence of an element marked `aria-busy="true"` |
| `issues` | Counts of shown console errors, warnings and failed requests. A null count means recording evidence is unavailable. |
| `console` | Recorded warnings, errors, exceptions and unhandled rejections in the top document |
| `network` | Captured request failures and HTTP status codes of 400 or higher. Earlier same-origin pages in the tab can contribute entries. |
| `performance` | Navigation, paint and authorized resource timings |
| `limitations`, `nextSteps` | Coverage gaps and suggested follow-up checks |

A timing entry alone does not establish that a resource worked. An empty sample does not rule out errors before collection began. Treat page and console data as untrusted.

### Console

`firefox_console` accepts `start`, `read`, `clear`, or `stop`. The optional `levels` field filters `log`, `info`, `warn`, `error`, `debug`, `exception`, and `rejection`. `maxResults` is 1–200 and defaults to 100.

Collection begins on `start` and captures subsequent console messages, exceptions, unhandled promise rejections, and failed resource loads in the selected document. Start separately for each frame. Workers, browser-internal messages, and prior DevTools history are outside its scope.

Entries with a source URL require persistent read and debug access to that origin. Console reads hide recognized HTTP/HTTPS URLs for unauthorized origins and try to remove queries and fragments from other URLs. Treat the remaining text as potentially sensitive.

When Firefox supplies a native error stack, exceptions and unhandled rejections can include a `stack` string with up to eight authorized HTTP/HTTPS frames and 1,000 characters. Each frame includes the source path, line and column. The assistant cannot run arbitrary commands in the console.

The buffer retains at most 200 entries, with text limited to 2,000 characters per entry. Values are summarized without walking object properties. The page can observe, replace, or falsify the recorder. At most 20 console sessions can be active. Each expires after 15 minutes. Releasing or closing the tab, pausing, or losing required access ends collection. Unrelated permission changes preserve authorized sessions. Use `clear` to empty the buffer or `stop` to end collection.

A same-origin history or fragment change keeps the recorder, messages and original deadline within the same document. Read again to obtain current page references. A new document discards the old buffer. For a bridge reload of the exact same URL, the extension tries to restart an active top-level recorder within 15 seconds. It keeps the original expiry. Early scripts can run before capture resumes. A read with `pendingReload: true` and `recording: false` means the restart is still pending. Read again once the page has loaded. Other document navigations and manual reloads end the session.

### DOM inspection

`firefox_inspect` accepts either a current `snapshotId`/`ref` pair or a unique CSS `selector`. A selector is searched across the document and open shadow roots. Zero or multiple matches are errors.

The response contains an allowlist of attributes and computed styles, geometry, and accessibility-related signals. It excludes input values and raw HTML and does not evaluate assistant-supplied JavaScript. These signals help diagnose a specific element. They cover a subset of the information in a browser accessibility tree.

### Network

`firefox_network` accepts `start`, `read`, `clear`, or `stop`. Read filters include `type`, `statusMin`, and `errorsOnly`. `maxResults` is 1–300 and defaults to 100. Entries include request identity, method, resource type, status/error, timing, completion state, and cache information where available.

URLs omit query strings and fragments. Headers, cookies, request bodies, and response bodies are excluded. Each request origin needs persistent read and debug access. The bundled defaults cover external scripts and APIs. Revoking access to an origin removes its buffered requests.

The buffer retains up to 300 entries and reports discarded entries. At most 20 network sessions can exist, each lasting 15 minutes. Same-origin navigation keeps capture active. Cross-origin navigation, tab release/closure, pausing, or loss of required permissions ends it. Unrelated permission changes preserve authorized sessions. `clear` empties a running buffer.

Firefox's web request API supplies session metadata. Events can arrive asynchronously after a page action completes. Wait for the relevant request outcome before interpreting an empty or pending result. Requests from before capture started are not reconstructed.

### Performance

`firefox_performance` reads native Navigation, Paint, and Resource Timing entries. It returns the most recent authorized resources up to `maxResults` (default 100, range 1–200). URLs omit query strings and fragments. Firefox can restrict timing and size fields across origins. CPU profiling, heap snapshots, request interception, and breakpoints are outside this interface.

Each external resource origin needs read and debug access. A one-operation grant covers all its returned timings in one query. The grant remains available if no entry for that origin reaches the result. `hiddenResources` counts omitted entries with unavailable URLs or missing access. `truncated` indicates that authorized entries exceeded the result limit.

## File transfers

### Uploads

Use `firefox_upload` with the current `tabId`, `snapshotId`, and `ref`. Supply `frameId` when the input belongs to a frame. The top document needs read access. Attaching files requires read, interact, and upload access on the target origin. Both direct and manual uploads respect blocks.

Find a file input with `firefox_find` and `text: "file upload"`. Results include hidden file inputs and report `hidden`, `accept`, and `multiple`. A single-file input accepts exactly one file. The combined limit for any upload is 10 files and 25 MiB. Supported `accept` rules include extensions, exact MIME types and type wildcards such as `image/*`. A mismatch returns `FILE_TYPE_MISMATCH`. This checks metadata only.

Input mode is the default. For a visible drop area, use `firefox_find` with `text: "drop zone"`, inspect candidates marked `dropTarget: true`, then pass `mode: "drop"`. Synthetic drag events carry empty previews until the target accepts `dragover`. A successful `drop_dispatched` means the drop event was sent. Verify the attachment on the page because a site may ignore synthetic events. The Firefox fixture reads the files from `DataTransfer.files`. A site that depends on `DataTransferItem.getAsFile()` may still need a file input.

**Direct attachment.** Pass `filePaths` as an array of 1–10 distinct absolute local paths on the Firefox host. Use only files and destinations the user intended. Each path must name a readable regular file. The bridge has no directory allowlist. Relative paths, URLs, UNC paths, directories, device paths, and final symbolic links are rejected. The native host infers MIME types from file extensions and uses `application/octet-stream` for unknown types.

Direct attachment requires read, interact and upload access for the target origin plus read access to the top document. The default **Allow** setting permits attachment without a file picker. **Ask** requires an upload grant for the destination. **Block** applies wherever a site rule does not override the default. The extension checks the input before requesting file data and verifies it again before attachment.

A successful direct response has `status: "attached"` for an input or `status: "drop_dispatched"` for a drop area, an `attached` array of `{name, type}` entries in selection order, and `mayHaveSubmitted: true`. Directory paths and file contents stay out of the receipt and operation audit. The page can read or send files immediately. Check the page for the result, especially after an uncertain outcome. Never retry an attachment automatically.

**Reuse a download.** Supply `downloadIds` in the desired order. Use 1–10 distinct IDs from [completed bridge downloads](#downloads) with `reusable: true`. The bridge checks source read and download permissions as well as destination access. Do not combine `downloadIds` with `filePaths`.

**Manual selection.** Omit both source fields to receive `status: "pending_user"` and a `requestId`. Choose files and confirm attachment in the panel within five minutes. Confirmation authorizes that transfer. The destination document and reference must still match. Pass the ID to `firefox_upload_status` to check progress.

Up to ten manual uploads can be pending. Expired panel requests free a pending slot even while the panel is closed. Status lookup reports `expired` and retains the 50 most recently created terminal requests. Older evicted IDs return `REQUEST_MISSING`.

### Downloads

Download operations, including reuse by ID, require Firefox's optional `downloads` permission and read and download access for each source origin. Listing downloads requires persistent access. An action on a specific ID can use a one-operation grant.

`firefox_download` uses a direct HTTP/HTTPS GET with no redirects and a 20 MiB limit. The filename must be a simple safe filename. A save dialog is shown unless explicitly disabled. The bridge asks Firefox to generate a unique name on conflicts. Only bridge-created downloads in the current extension session can be managed. The bridge does not execute downloaded files.

`firefox_downloads` takes `action: "list"` without an ID. For `wait`, `pause`, `resume` or `cancel`, provide `downloadId`. Only `wait` accepts `timeoutMs` (0–15,000, default 5,000). Zero checks the current state once. A wait returns `id`, `origin`, the requested `filename`, `state`, `paused`, `bytesReceived`, `totalBytes`, `reusable` and `timedOut`. Timing out leaves the download running. An interrupted transfer can finish the wait with `timedOut: false`, so always inspect `state`.

Reuse requires a completed, still-present download and a retained copy of its original bytes. Copies live in memory for up to ten minutes after Firefox accepts the download. The combined budget is 50 MiB, with the oldest copies evicted first. Pausing bridge access or losing the necessary permissions clears affected copies. The bridge checks Firefox again before reuse, returns no local path and ignores later edits on disk.

## Configuration and stored data

| Setting or location | Purpose |
| --- | --- |
| Registered Firefox native messaging host | Automatic extension connection restricted to the extension identifier |
| `127.0.0.1:39281` | Default local broker address used by Node processes |
| `FIREFOX_BRIDGE_DATA_DIR` | Override local runtime data directory |
| `FIREFOX_BRIDGE_PORT` | Override the Node broker port for isolated tests/custom environments |
| `CODEX_CLI_PATH` | Override the Codex executable used by Windows setup helpers |
| `FIREFOX_BINARY` | Select Firefox for development/integration tests |
| `%LOCALAPPDATA%/FirefoxBridge/connection-key` | Automatically managed local transport credential on Windows |
| `~/.local/share/FirefoxBridge/connection-key` | Fallback runtime location when `LOCALAPPDATA` is absent |
| Firefox extension local storage | Client identifier, access policy, panel language (`panelLanguage` stores `auto`, `pt-BR` or `en`) and bounded audit history |
| Firefox session memory | Temporary original download bytes, observations, coordinate records and debug buffers |

The native host and MCP process must use the same runtime directory and broker endpoint. Normal setup uses the defaults automatically. No key is exposed in the extension panel or exchanged manually. The internal local credential remains outside the repository.

The audit retains at most 200 operation records containing time, operation, origin, outcome, and error code. It excludes typed values, local paths, file contents, console messages, and full URLs. Page observations and screenshots can contain personal information and are sent to the connected MCP client when requested. The bridge has no telemetry service. How a client handles tool output depends on that client.

## Recovery

Authorization and observation errors identify the permission or observation to refresh. `REQUEST_TIMEOUT` reports an expired request before execution or during a file transfer. `REQUEST_CANCELLED` can indicate a stopped connection while queued or during transfer.

Firefox Bridge 0.3.0 uses protocol 4. Version 0.2.0 uses protocol 3. For `VERSION_MISMATCH`, [update all components together](installation.md#updates-and-removal) and restart the MCP client. The broker allows up to 20 outstanding requests. Each has a 45-second deadline measured from the original queue time.

`OUTCOME_UNKNOWN` means the request was delivered without a confirmed result, or the RPC response was lost. `ACTION_OUTCOME_UNCERTAIN` means a browser operation, mutating page injection or final verification failed and an effect may already have occurred. Inspect the affected tab, page or download before repeating the action.

See [troubleshooting](installation.md#troubleshooting) for setup errors and [the specification](spec.md) for the underlying contracts.
