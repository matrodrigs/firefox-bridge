# Changelog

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
