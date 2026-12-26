<h1 align="center">Firefox Bridge</h1>

<p align="center">
  Use Codex or another MCP client to read Firefox tabs, diagnose page errors and attach files.
</p>

<p align="center">
  <img src="docs/assets/panel.png" alt="Fox Bridge panel with Pause, Block this site and separate controls for browsing, debugging and uploads" width="720">
</p>

## Quick start

You'll need **Firefox 142+**, **Node.js 22+** and a client that supports local Model Context Protocol (MCP) servers over `stdio`.

1. Install [Fox Bridge](https://addons.mozilla.org/firefox/addon/fox-bridge/) and check its version in `about:addons`.
2. Download the [matching runtime](https://github.com/matrodrigs/firefox-bridge/releases) (`Firefox-Bridge-<version>.zip`) and extract it to a permanent folder.
3. For Codex on Windows, install the Codex CLI and run `install-codex.cmd`. For other setups, follow the [installation guide](docs/installation.md#set-up-the-local-bridge).

Open **Fox Bridge** to review access, then try this prompt.

> Summarize the report in my other tab and flag any deadlines. Keep my current tab selected.

## Access and privacy

New profiles allow browsing, debugging and uploads on regular HTTP and HTTPS sites. Use **Pause** to stop access everywhere or **Block this site** for the current site. Console and network recording start only on request.

**Direct uploads** let your assistant attach any regular file the local runtime can read, even outside your project. Sites can send files immediately. To restrict uploads, choose **Ask** or **Block** under **Settings → Site access** and review site exceptions.

Your MCP client receives requested page content, screenshots and diagnostics. [Learn how data is handled](SECURITY.md#trust-boundaries).

[Examples](docs/workflows.md) · [Tool reference](docs/reference.md) · [Troubleshooting](docs/installation.md#troubleshooting) · [Contributing](CONTRIBUTING.md)

## License

Licensed under the [MIT License](LICENSE). This independent community project has no affiliation with Mozilla or OpenAI. Firefox is a trademark of the Mozilla Foundation.

<sub>Created by <a href="https://github.com/matrodrigs">matrodrigs</a>.</sub>
