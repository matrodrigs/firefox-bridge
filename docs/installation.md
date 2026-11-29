# Installation

Install the **Fox Bridge** extension and the local runtime from the same release. Firefox starts the registered runtime when needed.

## Requirements

- Firefox 142 or later.
- Node.js 22 or later.
- A client supporting local MCP `stdio` servers.
- Codex CLI for the Windows Codex installation helper.

## Install the extension

Install [Fox Bridge from Firefox Add-ons](https://addons.mozilla.org/firefox/addon/fox-bridge/). To install a specific release, download its signed XPI, open `about:addons`, and choose **Install Add-on From File** in the gear menu.

## Set up the local bridge

1. Download `Firefox-Bridge-<version>.zip` from the [release matching the extension](https://github.com/matrodrigs/firefox-bridge/releases) and extract it to a permanent folder. Use a folder inside your user profile for the released 0.1.0 Windows Codex helper.
2. For Codex on Windows, run `install-codex.cmd` to register both the native host and the plugin. For a plain MCP registration on Windows, run `setup.cmd`. On Linux or macOS, run `node scripts/setup.mjs` from the extracted folder.
3. Open **Fox Bridge** in the Firefox toolbar, or use `Ctrl+Shift+Y` for its sidebar.
4. Enable access and review the site permissions.

The runtime ZIP contains the compiled bridge. For a build from this checkout, follow [Contributing](../CONTRIBUTING.md) and load the extension built from the same source. Development and release builds can have different protocol versions even when their displayed version matches.

## Connect a client

### Codex on Windows

After running `install-codex.cmd`, select **Firefox Bridge** in Codex. If the tools do not appear in an existing chat, open a new chat. If the installer cannot find Codex CLI, set `CODEX_CLI_PATH` to its executable path.

The development helper can run from a checkout or extracted build outside the user profile. It registers a copy of `plugin.json`, `mcp.json`, `dist/mcp.cjs`, and `dist/broker.cjs` under `%USERPROFILE%/.agents/plugins/firefox-bridge-builds/<hash>/`. Rerunning it reuses a matching build and refreshes a same-version plugin cache containing outdated or extra files. The Firefox native host still uses the permanent installation folder.

For a plain MCP registration instead of the plugin, run:

```powershell
codex mcp add firefox-bridge -- node "C:\path\to\firefox-bridge\dist\mcp.cjs"
```

Choose one registration method. Both expose the same tools.

### Other MCP clients

Configure a local process using an absolute path:

```json
{
  "mcpServers": {
    "firefox-bridge": {
      "command": "node",
      "args": ["C:/path/to/firefox-bridge/dist/mcp.cjs"]
    }
  }
}
```

Replace the example path with the absolute path on your computer.

## Verify readiness

Ask your assistant:

> Run firefox_status, then firefox_list_tabs. Report whether the extension is connected and enabled and whether my target tab is visible.

An empty tab list can mean that no current tab has a permanent read grant. Review the panel's default and rules before assuming the connection failed. A one-operation grant enables the corresponding operation; it does not expose all tabs through discovery.

## Updates and removal

Keep the extension and local bridge on the same version. Extract the updated bridge package to its permanent folder and rerun setup, or `install-codex.cmd` if using the plugin. Update the extension through its add-on listing or install the matching XPI. Setup replaces an authenticated incompatible Firefox Bridge broker, and the new native host starts the matching broker automatically.

Run `uninstall.cmd` on Windows, or `node scripts/setup.mjs --remove`, to unregister the native host. Remove the extension through Firefox. Remove a Codex plugin with `codex plugin remove firefox-bridge@personal`, or a plain MCP entry with `codex mcp remove firefox-bridge`. Unregistering the native host does not remove unrelated client configuration or erase your saved policy. Profile storage and local runtime data are separate from the installation folder; review [stored data](reference.md#configuration-and-stored-data) before deleting them.

## Native host registration

The host name is `io.github.matrodrigs.firefox_bridge`; its manifest allows only `firefox-bridge@matrodrigs`, the identifier declared in `extension/manifest.json`. Setup must be run from the matching product version.

| Platform | Registration location |
| --- | --- |
| Windows | `%LOCALAPPDATA%/FirefoxBridge/native-hosts/`, referenced by `HKCU\Software\Mozilla\NativeMessagingHosts\io.github.matrodrigs.firefox_bridge` |
| Linux | `~/.mozilla/native-messaging-hosts/` |
| macOS | `~/Library/Application Support/Mozilla/NativeMessagingHosts/` |

Setup writes a manifest and launcher referencing the current Node executable and built native host. If you move the bridge folder or change the Node installation, run setup again. Windows is tested directly and Linux in Ubuntu CI; macOS registration remains untested.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| `FIREFOX_DISCONNECTED` | Keep Firefox running with the extension loaded. Run setup if the native host has not been registered. |
| Native host unavailable | Run `setup.cmd` or `node scripts/setup.mjs` from the permanent bridge folder, then restart Firefox. |
| `PAUSED` | Enable access in the panel. |
| `APPROVAL_REQUIRED` | Review the target origin and capability in the panel. Debug, uploads, and downloads are separate from browsing. |
| `SITE_BLOCKED` | Review the explicit block; the global allow default does not override it. |
| `BROWSER_PERMISSION_REQUIRED` | Enable the requested optional browser capability in the panel. |
| Another profile is connected | Close the other Firefox profile first. The broker accepts one active profile. |
| Version mismatch | Update the bridge package and extension to the same version, then rerun setup. |
| Expired element or screenshot | Read or capture again, then select the newly observed target. |
| `OUTCOME_UNKNOWN` | Inspect the page before retrying. The previous action may have completed. |
| `MODULE_NOT_FOUND` | Extract the complete local bridge package and run setup from that folder. |

`node scripts/doctor.mjs` checks local prerequisites and connection readiness without changing browser permissions or generating credentials. A nonzero result before setup or before Firefox connects is expected. Include its non-secret output and a minimal reproduction when reporting a setup problem. For source builds and temporary development installs, see [Contributing](../CONTRIBUTING.md).
