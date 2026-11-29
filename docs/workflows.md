# Workflows and examples

## Read, act, verify

To work while the user browses elsewhere, select an authorized tab by ID from `firefox_list_tabs`. For a new tab, pass `active: false` to `firefox_open_tab`. Omitting it selects the new tab. Keep using the returned ID for reads, screenshots, input and navigation. File pickers and save dialogs can still need the user's attention.

```text
Search for "release" in my task board tab and summarize the results.
Keep the tab I’m using selected.
```

Use `firefox_find` for a known control or `firefox_read_page` for context. For more text, pass the returned `nextCursor` as `cursor` in the same tab and frame. Use the latest reference for the action and verify the outcome with a new read or `firefox_wait`. Follow the user's intent for actions such as submitting a form.

For frames, call `firefox_frames`, then pass the observed `frameId` to page tools. Frame access is checked independently. Open shadow roots are traversed by page observation; closed roots are outside this interface.

## Inspect a chart or layout

Use `firefox_screenshot` to see the current viewport. The tab and every frame need read and capture access. If the chart is below the viewport, `firefox_scroll` also needs interaction access. Capture again after scrolling.

```text
Look at the chart in my Firefox tab. Which bar is tallest, and what color is it?
```

## Click and recover

Prefer an element reference for a named control. Clicks check that the observed target still exists and is actionable. If a modal, overlay, or layout change blocks the target, inspect the page and resolve that state before retrying.

For a visible control without a useful reference, capture the page with `firefox_screenshot`, then use `firefox_point` with the returned `screenshotId` and coordinates in the image. The capture is single-use and short-lived; a scroll, mutation, resize, navigation, or permission change can invalidate it.

```text
Read the current tab and click the button labeled "Load more" once.
Check that more results appeared. If the button is covered or the page
changed, explain the current state before trying again.
```

After a timeout or `OUTCOME_UNKNOWN`, inspect the resulting page. Repeating a delivered click can duplicate its effect.

## Diagnose a page issue

Grant debug access for the exact site in the extension panel. Debugging also requires read access. This is separate from the default browsing permission.

```text
Investigate why Save does not work on this tab. Inspect the observed Save
button, start console and network collection, click Save once, and report
the errors and failed requests. Stop collection when finished.
```

Start both collectors before reproducing the issue. Inspect the element with `firefox_inspect`, read the observations, and stop both collectors. Restart console capture if the document navigates. Use `firefox_performance` for navigation, paint and resource timing.

## Upload a file

```text
Find the attachment field on this page and request an upload. I will choose
the document in the Fox Bridge panel.
```

`firefox_upload` creates a request tied to the observed file input. Choose files and confirm attachment in the panel. `firefox_upload_status` reports the result. The agent does not supply a filesystem path; the site may send the files as soon as they are attached.

## Download a file

```text
Download the report from this direct URL as report.csv and show the save
dialog. Check whether the bridge's download completed.
```

Downloads require both the origin's download grant and Firefox's optional `downloads` permission. `firefox_downloads` can manage only downloads created by the bridge in the current session. URLs that redirect or exceed the documented size limit are rejected.

## Return to manual browsing

Use `firefox_release_tab` or release all controlled tabs in the panel when finished. Released tabs return to manual navigation. Pausing stops agent operations while retaining navigation protection on tabs still controlled by the bridge.
