<h1 align="center">Firefox Bridge</h1>

<p align="center">
  Let Codex or another MCP client work in your Firefox tabs while you keep browsing.
</p>

<p align="center">
  <a href="https://addons.mozilla.org/firefox/addon/fox-bridge/">Firefox Add-ons</a> ·
  <a href="https://github.com/matrodrigs/firefox-bridge/releases">Runtime downloads</a> ·
  <a href="docs/installation.md">Setup guide</a> ·
  <a href="docs/reference.md">Tool reference</a>
</p>

Firefox Bridge connects your assistant to Firefox through a local [Model Context Protocol (MCP) server](docs/architecture.md). Ask it to read a background tab, inspect a chart, diagnose a stuck page or attach a report. The **Fox Bridge** extension lets you pause access, block a site and see which tabs are in use.

<p align="center">
  <img src="docs/assets/panel.png" alt="Fox Bridge showing the active site, the Pause button and separate browsing, debugging and upload controls" width="360">
</p>

## Quick start

You need **Firefox 142+**, **Node.js 22+** and an MCP client that supports local `stdio` servers.

1. Install [Fox Bridge](https://addons.mozilla.org/firefox/addon/fox-bridge/) and check its version in `about:addons`.
2. Download `Firefox-Bridge-<version>.zip` from the [matching GitHub release](https://github.com/matrodrigs/firefox-bridge/releases). Extract it to a folder you plan to keep.
3. Run the installer for your client from that folder.

| Client | Setup |
| --- | --- |
| Codex on Windows | With the Codex CLI installed, run `install-codex.cmd` and select **Firefox Bridge** in Codex. |
| Other MCP clients on Windows | Run `setup.cmd`, then [configure the client](docs/installation.md#other-mcp-clients). |
| MCP clients on Linux or macOS | Run `node scripts/setup.mjs`, then [configure the client](docs/installation.md#other-mcp-clients). |

**Upgrading from 0.2.0?** Version 0.3.0 uses protocol 4. Update both components together. If Firefox still shows 0.2.0, keep the [0.2.0 runtime](https://github.com/matrodrigs/firefox-bridge/releases/tag/v0.2.0) until the extension updates.

## Before your first request

Open **Fox Bridge** in the toolbar or press **Ctrl+Shift+Y** for the sidebar. Review the current site and choose **Enable** if access is paused. In 0.3.0, new profiles allow browsing, debugging and uploads on regular HTTP and HTTPS sites. Private tabs and Firefox settings pages are excluded.

> [!IMPORTANT]
> **Direct uploads are enabled by default.** An assistant can supply an absolute path to attach any regular file the runtime can read, including files outside your project. A site can send the file immediately. Under **Settings → Site access**, set **Uploads** to **Ask** for approval or **Block** to disable uploads by default. Review site exceptions too.

- **Current site** lets you change each permission separately or block the entire origin.
- **Pause** stops assistant access across sites. Expand the tabs in use to stop a recording or release one tab.
- **Settings → Panel language** follows Firefox by default. You can switch to English or Brazilian Portuguese.

Page content, screenshots and diagnostics you request go to your MCP client. Connect only clients you trust. See [Security](SECURITY.md) for data handling and permission boundaries.

## Try it

Start with a connection check in your assistant.

> Run `firefox_status` and `firefox_list_tabs`. Tell me whether Firefox is connected and which tabs you can access.

| Task | Example prompt |
| --- | --- |
| [Read a background tab](docs/workflows.md#read-act-verify) | Summarize the report in my other tab. Keep my current tab selected. |
| [Follow a conversation](docs/workflows.md#follow-a-changing-feed-or-chat) | Scroll up inside the chat and find the first mention of the deadline. |
| [Diagnose a page](docs/reference.md#debugging) | The feed is stuck. Check existing console errors and failed requests before reloading. |
| [Attach files](docs/workflows.md#upload-a-file) | Attach these two reports to the draft and verify both filenames. Leave the draft open for review. |

Console and network recording start only on request. Uploads accept up to 10 files totaling 25 MiB. Downloads need separate permission. If an action times out, check the page before asking the assistant to repeat it.

## Project resources

- [Installation and troubleshooting](docs/installation.md) · [Workflows](docs/workflows.md) · [All 33 tools](docs/reference.md#mcp-tools)
- [Architecture](docs/architecture.md) · [Behavioral specification](docs/spec.md) · [Interface design](docs/design.md)
- [Contributing](CONTRIBUTING.md) · [Validation](docs/validation.md) · [Changelog](CHANGELOG.md)
- [Report a bug](https://github.com/matrodrigs/firefox-bridge/issues) · [Report a vulnerability](SECURITY.md#reporting-a-vulnerability)

## License

Licensed under the [MIT License](LICENSE). This independent community project has no affiliation with Mozilla or OpenAI. Firefox is a trademark of the Mozilla Foundation.

<sub>Created by <a href="https://github.com/matrodrigs">matrodrigs</a>.</sub>
