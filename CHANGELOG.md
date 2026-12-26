# Changelog

## 0.3.0 — 2026-12-26

- Update the extension, broker, native host and MCP server together. Protocol 4 cancels queued work when a tab is released or recording is stopped from Firefox.
- Enable browsing and debugging by default on regular HTTP/HTTPS sites. Preserve saved pauses and site rules. Add **Block this site** and separate browsing and debugging defaults.
- Allow direct uploads by default. Pass absolute local paths to `firefox_upload` to attach up to 10 files with a combined limit of 25 MiB. Support hidden file inputs, drop targets, transfer progress and file type checks. Omit both `filePaths` and `downloadIds` to choose files in the panel. **Uploads** can be set to **Allow**, **Ask**, or **Block** globally and per site.
- Introduce a landscape icon with a simplified bridge for small toolbar sizes.
- Keep **Pause**, requests and current-site permissions on the main panel. Refresh the displayed site when tabs change. Expand the tabs in use to check transfers, stop recordings or release tabs.
- Open **Settings** from the gear to manage site rules, browser features, shortcuts and recent activity. The panel follows Firefox by default or uses your choice of English or Brazilian Portuguese.
- Add passive diagnostics with `firefox_diagnose` and preserve console recordings across same-document route changes.
- Support incremental page reads, scrolling inside panels, inline text matches and conservative recovery of replaced controls. Keep uploads valid across unrelated frame changes and track authorized server redirects.
- Wait for bridge downloads and attach recent completed files by ID with permission for both sites.
- Move the extension and local runtime to strict TypeScript. Replace the project's ESLint configuration with Oxlint and Oxfmt.
- Include authorized third-party scripts and API requests in diagnostics. Use one-time grants for external timings only when returned. Preserve them when recording cannot start for lack of persistent access.
- Add `bypassCache` to tab reloads. Try to restart an active top-level console recorder after a bridge reload of the exact same URL, with a fresh buffer and the original expiry.
- Report resource load failures and bounded error stacks. Strip query strings and fragments from recognized HTTP/HTTPS URLs in console messages where possible.

## 0.2.0 — 2026-11-29

- Continue long page reads with a text cursor, find controls beyond the first snapshot, and distinguish incomplete observations from confirmed absence.
- Request only missing site permissions and expire abandoned requests while the panel is closed.
- Invalidate references when a tab is released. Report lost RPC responses and resource discovery failures to the MCP client.
- Report the created tab ID when navigation is interrupted. Match full control names and ordinary field values while keeping returned previews short.
- Stage only the four runtime plugin files for Codex and replace same-version caches containing extra files.
- Update the extension and the local runtime to 0.2.0 together. This version uses protocol 3.

## 0.1.0 — 2026-11-09

Initial release.

- Local Firefox control through 32 MCP tools for pages, tabs, frames, browser features, and file transfers.
- Automatic connection through Firefox Native Messaging, with no manual pairing key.
- Element references, open Shadow DOM support, actionability checks, and explicit waits for page interactions.
- Console and error collection, DOM/style inspection, performance metrics, and network metadata.
- Per-origin access controls, bounded observations, and request recovery without automatic mutation replay.
- English interface with light/dark themes, keyboard-friendly controls, and live updates.
- Local diagnostics, ESLint, Knip, automated checks, isolated Firefox integration tests, and documented installation and architecture.

See the [reference](docs/reference.md) for supported behavior and limits.
