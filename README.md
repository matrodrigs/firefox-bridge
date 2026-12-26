<h1 align="center">Firefox Bridge</h1>

<p align="center">Use Codex or another MCP client to read Firefox tabs, diagnose page errors and attach files.</p>

<p align="center">
  <samp><a href="#quick-start">Quick start</a> · <a href="#access-and-privacy">Access and privacy</a> · <a href="#documentation">Documentation</a> · <a href="https://github.com/matrodrigs/firefox-bridge/releases">Releases</a></samp>
</p>

<p align="center">
  <img src="docs/assets/panel.png" alt="Fox Bridge panel showing Pause, Block this site and permissions for browsing, debugging and uploads" width="720">
</p>

## Quick start

You need **Firefox 142+**, **Node.js 22+** and an MCP client that supports local `stdio` servers.

1. Install the [Fox Bridge extension](https://addons.mozilla.org/firefox/addon/fox-bridge/) and check its version in `about:addons`.
2. Download the [matching runtime](https://github.com/matrodrigs/firefox-bridge/releases) (`Firefox-Bridge-<version>.zip`) and extract it to a permanent folder.
3. For Codex on Windows, install the Codex CLI and run `install-codex.cmd`. For other clients or platforms, follow the [installation guide](docs/installation.md#set-up-the-local-bridge).
4. Open **Fox Bridge** from the Firefox toolbar and review [site permissions](#access-and-privacy).

With a report open in another tab, try this prompt.

> Summarize the report in my other tab and list any deadlines. Keep my current tab selected.

## Access and privacy

New profiles allow browsing, debugging and direct uploads on regular HTTP and HTTPS sites. Select **Pause** to stop access across all sites, or **Block this site** to turn off access for the current site.

**Direct uploads** let an assistant attach any regular file the local runtime can read, including files outside your project. A site can send the file immediately. To require confirmation or disable uploads, choose **Ask** or **Block** under **Settings → Site access → Uploads** and review site exceptions.

Console and network recording start only on request. Your MCP client receives requested page content, screenshots and diagnostics. [Learn how data is handled](SECURITY.md#trust-boundaries).

## Documentation

| Guide | What it covers |
| --- | --- |
| [Installation](docs/installation.md) | Connect your client and [verify the setup](docs/installation.md#verify-readiness). |
| [Workflows](docs/workflows.md) | Inspect a layout, [diagnose a page issue](docs/workflows.md#diagnose-a-page-issue) or [attach a file](docs/workflows.md#upload-a-file). |
| [Tool reference](docs/reference.md) | Explore the available tools and panel controls. |
| [Troubleshooting](docs/installation.md#troubleshooting) | Resolve connection and runtime issues. |

[Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Report a vulnerability privately](SECURITY.md)

## License

Released under the [MIT License](LICENSE). This independent community project has no affiliation with Mozilla or OpenAI. Firefox is a trademark of the Mozilla Foundation.

<sub>Created by <a href="https://github.com/matrodrigs">matrodrigs</a>.</sub>
