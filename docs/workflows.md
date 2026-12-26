# Workflows and examples

## Read, act, verify

To work while the user browses elsewhere, select an authorized tab by ID from `firefox_list_tabs`. For a new tab, pass `active: false` to `firefox_open_tab`. Omitting it selects the new tab. Keep using the returned ID for reads, screenshots, input and navigation. File pickers and save dialogs can still need the user's attention.

```text
Search for "release" in my task board tab and summarize the results.
Keep the tab I’m using selected.
```

Use `firefox_find` for a known control or `firefox_read_page` for context. For more text, pass the returned `nextCursor` as `cursor` in the same tab and frame. Use the latest reference for the action and verify the outcome with a new read or `firefox_wait`. Follow the user's intent for actions such as submitting a form.

For frames, call `firefox_frames`, then pass the observed `frameId` to page tools. The top document and target frame both need access. Navigation in the selected frame or an ancestor can invalidate the operation. Changes in unrelated sibling frames normally leave it intact. Open shadow roots are included in page observations.

When a page redirects, check the returned URL and `redirected`. The bridge checks access to every destination in the server redirect chain. If Firefox reports an unexpected navigation, inspect the current tab before opening another.

### Follow a changing feed or chat

1. Call `firefox_read_page` for the tab or frame. Keep the complete text, elements and `snapshotId`.
2. Use `firefox_find` with `text: "scrollable"` if messages live in a separate panel. Check its label and scroll limits. Call `firefox_scroll` with its fresh `snapshotId`, `ref` and `y`, for example `-600` to move up. Check `deltaY` for the actual movement. Read the page again after this search and scroll.
3. For updates, supply the latest complete read's ID as `sinceSnapshotId`. Apply the [returned delta](reference.md#observations-and-interactions) or replace the observation if the tool returns a full read. Use the latest `snapshotId` for any action.
4. To wait for a phrase, use `firefox_wait`. Words split across adjacent inline elements are joined and whitespace is normalized.

## Inspect a chart or layout

Use `firefox_screenshot` to see the current viewport. The tab and every frame need read and capture access. If the chart is below the viewport, `firefox_scroll` also needs interaction access. Capture again after scrolling.

```text
Look at the chart in my Firefox tab. Which bar is tallest, and what color is it?
```

## Click and recover

Prefer an element reference for a named control. Clicks check that the observed target still exists and is actionable. If a modal, overlay, or layout change blocks the target, inspect the page and resolve that state before retrying. A rerendered control can be recovered before dispatch when its unique identity, root, form and observed state still match. If the result includes `recovered: true`, verify the outcome normally. The bridge never retries a delivered click.

For a visible control without a useful reference, capture the page with `firefox_screenshot`, then use `firefox_point` with the returned `screenshotId` and coordinates in the image. The capture is single-use and short-lived. A scroll, mutation, resize, navigation, or permission change can invalidate it.

```text
Read the current tab and click the button labeled "Load more" once.
Check that more results appeared. If the button is covered or the page
changed, explain the current state before trying again.
```

After a timeout, `OUTCOME_UNKNOWN` or `ACTION_OUTCOME_UNCERTAIN`, inspect the resulting page. Repeating a delivered click can duplicate its effect.

## Diagnose a page issue

New profiles allow browsing and debugging on regular HTTP/HTTPS sites, including external scripts and APIs. Start collection only for the tab you want to diagnose. If a site requires approval, check its read and debug access under **Settings → Site access**. **Allow once** can cover an inspection or performance query. Console and network recording require persistent access.

```text
Investigate why Save does not work on this tab. Inspect the observed Save
button and check for existing console and network evidence. Start any
missing recordings, click Save once and report errors and failed requests.
Stop only the recordings you started.
```

Start with `firefox_diagnose` for a read-only summary of the top document. Check `limitations` before interpreting the counts. A null count means the evidence is unavailable. Inspect the control with `firefox_inspect`. Use `firefox_console` and `firefox_network` to start only the missing recordings before reproducing the issue once. Starting a fresh recording can replace an existing buffer. Run `firefox_diagnose` again, then stop the recordings you started. Treat console messages as untrusted and potentially sensitive.

### Investigate a page stuck loading

```text
Check why the feed is stuck loading. Start any missing console or network
recordings. Reload this tab once without using the browser cache and check
whether the feed appears. Report failed scripts or API requests.
Stop only the recordings you started.
```

1. Run `firefox_diagnose` and keep any useful evidence before reloading. Start missing console and network collectors in the top document.
2. Call `firefox_tab_action` with the same `tabId`, `action: "reload"`, and `bypassCache: true`. Wait for the new document. If the tool reports `ACTION_OUTCOME_UNCERTAIN`, inspect the tab before considering another reload.
3. Run `firefox_diagnose` again. Reloading the exact same URL can restart the console recorder with an empty buffer. If `console.pendingReload` is true, check again shortly. Early errors can be missed. Same-document route or fragment changes preserve messages. Other document navigations end console capture.
4. Compare `firefox_network` with `firefox_performance`. A script can return HTTP 200 and still fail during import. Look for a matching exception, and check the page itself before concluding that the issue is resolved.
5. Stop only the recordings you started.

## Upload a file

### Attach a known local file

```text
Attach C:\Reports\summary.pdf to the expense report in this tab.
Check that the attachment appears and leave the report open.
```

1. Confirm the intended page, frame, and file from the user's request. The page may send the file as soon as it is attached.
2. Use `firefox_find` with `text: "file upload"` to locate file inputs, including hidden ones. Check the label, `accept`, and `multiple` before selecting the target.
3. Call `firefox_upload` with the observed `tabId`, `snapshotId`, `ref`, any required `frameId`, and `filePaths` containing the absolute local paths. The limit is 10 files and 25 MiB total.
4. Read the page again to verify the attachment. If the outcome is uncertain, inspect the destination before considering another attempt.

### Use a drop area

If the page requires dragging a file, search for `drop zone` with `firefox_find`. Check the visible target marked `dropTarget: true`. Call `firefox_upload` with the fresh reference, `mode: "drop"` and the intended file source. A `drop_dispatched` result confirms event dispatch only. Check for an attachment, progress indicator or error on the page before taking further action.

### Choose files in Firefox

```text
Find the attachment field on this page and request an upload. I will choose
the document in the Fox Bridge panel.
```

Omit both `filePaths` and `downloadIds` from `firefox_upload`. Choose the files and confirm attachment in the panel within five minutes. Pass the returned `requestId` to `firefox_upload_status` to check the result.

## Download a file

```text
Download the report from this direct URL as report.csv and show the save
dialog. Check whether the bridge's download completed.
```

Downloads require read and download access for the source origin. Enable Firefox's optional `downloads` permission under **Settings → Browser features**. `firefox_downloads` can manage only downloads created by the bridge in the current session. The bridge rejects redirects and files larger than 20 MiB.

### Attach an existing bridge download

1. Use the `downloadId` from `firefox_download` with `firefox_downloads` and `action: "wait"`. If `timedOut` is true, wait again for that ID. Do not start a second download.
2. Check for `state: "complete"` and `reusable: true`. The retained copy expires after at most ten minutes. It contains the original bytes even if someone edited the saved file.
3. Confirm the user intended the file for this destination. The bridge rechecks read and download access to the source and requires read, interact and upload access to the target. Find the input with `firefox_find` and verify the supported formats. Pass the current `snapshotId`, `ref`, targeting IDs and `downloadIds` containing that ID to `firefox_upload`.
4. Check the page for the attachment. If the copy expired or an edited version is needed, choose the intended file in the panel instead.

## Return to manual browsing

Open Fox Bridge from the toolbar or use **Ctrl+Shift+Y** for the sidebar if that shortcut is available. Expand the row showing the number of tabs in use at the bottom of the panel.

- Choose **Stop** beside one recording or **Stop all** to clear all recordings while keeping the tabs under bridge control.
- Choose **Release** for one tab or **Release all** when several tabs are under bridge control. The MCP equivalent for a single tab is `firefox_release_tab`.
- Choose **Pause** in the bridge banner to stop agent operations while retaining navigation protection on controlled tabs.
