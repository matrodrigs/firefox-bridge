# Firefox Bridge

Firefox Bridge lets an AI assistant read and interact with authorized Firefox tabs, inspect screenshots, and diagnose page errors. The **Fox Bridge** extension enforces the permissions you choose in Firefox. A local MCP server connects it to your assistant.

<img src="docs/assets/panel.png" alt="Fox Bridge panel showing automatic connection, pending requests, and expandable settings" width="360">

## Quick start

You need **Firefox 142+**, **Node.js 22+**, and an MCP client that supports local stdio servers.

1. Install [Fox Bridge from Firefox Add-ons](https://addons.mozilla.org/firefox/addon/fox-bridge/).
2. Download `Firefox-Bridge-<version>.zip` from the [matching release](https://github.com/matrodrigs/firefox-bridge/releases) and extract it to a permanent folder.
3. For Codex on Windows, run `install-codex.cmd` from a folder inside your user profile. For other clients, run `setup.cmd` on Windows or `node scripts/setup.mjs` on Linux/macOS, then [configure the client](docs/installation.md#connect-a-client).
4. Open **Fox Bridge** in Firefox, review site permissions, and enable access.

> Open the report in a background tab and summarize it. Keep my current tab selected.

## Access controls

The extension starts paused. Enabling it allows ordinary browsing on HTTP/HTTPS sites by default. Choose **Ask for each site** for narrower access. Explicit blocks take precedence. Debugging and file transfers require separate decisions. Private tabs and Firefox settings pages are excluded.

Sites that require trusted input or native dialogs may need your help. After a lost response to a click or submission, inspect the result before repeating it.

## Documentation

| Guide | What you will find |
| --- | --- |
| [Installation](docs/installation.md) | Requirements, client setup, updates, and troubleshooting |
| [Workflows and examples](docs/workflows.md) | Page interaction, debugging, and file transfers |
| [Technical reference](docs/reference.md) | Tools, permissions, limits, and configuration |
| [Behavioral specification](docs/spec.md) | Authorization, lifecycle, and compatibility contracts |
| [Architecture](docs/architecture.md) | Module responsibilities and dependency direction |

## Development

See [Contributing](CONTRIBUTING.md) for development and release checks, the [validation record](docs/validation.md) for tested versions, and the [changelog](CHANGELOG.md) for changes. Report bugs in [Issues](https://github.com/matrodrigs/firefox-bridge/issues) and vulnerabilities through the [security reporting process](SECURITY.md).

## License

Licensed under the [MIT License](LICENSE). This is an independent community project, not affiliated with or endorsed by Mozilla or OpenAI. Firefox is a trademark of the Mozilla Foundation.

<sub>Created by <a href="https://github.com/matrodrigs">matrodrigs</a>.</sub>
