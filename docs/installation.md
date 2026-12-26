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

1. Download `Firefox-Bridge-<version>.zip` from the [release matching the extension](https://github.com/matrodrigs/firefox-bridge/releases) and extract it to a permanent folder.
2. For Codex on Windows, run `install-codex.cmd` to register both the native host and the plugin. For a plain MCP registration on Windows, run `setup.cmd`. On Linux or macOS, run `node scripts/setup.mjs` from the extracted folder.
3. Open **Fox Bridge** in the Firefox toolbar, or use `Ctrl+Shift+Y` for its sidebar.
4. Review the site permissions. If access is paused, choose **Enable** when you are ready.

Check the installed version in `about:addons` before updating. Firefox Bridge 0.3.0 uses protocol 4. If the extension still shows 0.2.0, keep the [0.2.0 runtime](https://github.com/matrodrigs/firefox-bridge/releases/tag/v0.2.0) until Firefox updates. That release uses protocol 3. Mixing the two causes a compatibility error.

The runtime ZIP contains the compiled bridge. For a development installation, follow [Contributing](../CONTRIBUTING.md#setup-and-quality-gate) and build both components from the same checkout.

## Access in version 0.3.0

New profiles allow browsing, debugging, and direct uploads on regular HTTP/HTTPS sites immediately. Use the three selectors under **Current site** to change access for that origin. Choose **Block this site** to block every capability for the displayed origin. Choose **Pause** to stop assistant access across sites.

For global defaults, open the **Settings** gear and expand **Site access**. Choose **Ask** for any capability that needs approval. Direct uploads let a connected assistant attach local files by absolute path without a file picker. To disable uploads by default, choose **Block** under **Uploads** and review any site exceptions. Downloads and optional Firefox features have separate controls.

Updates preserve saved pauses, defaults, and site rules. Profiles without a saved debugging or upload default inherit **Allow** for each missing setting.

To choose the interface language independently of Firefox, open **Settings → Panel language** and select **Português (Brasil)** or **English**. **Automatic (Firefox)** follows the browser language. The [panel guide](reference.md#panel-controls) also covers shortcuts and activity controls.

## Connect a client

### Codex on Windows

After running `install-codex.cmd`, select **Firefox Bridge** in Codex. If the tools do not appear in an existing chat, open a new chat. If the installer cannot find Codex CLI, set `CODEX_CLI_PATH` to its executable path.

The helper can run from a checkout or extracted build outside the user profile. It registers a copy of `plugin.json`, `mcp.json`, `dist/mcp.cjs`, and `dist/broker.cjs` under `%USERPROFILE%/.agents/plugins/firefox-bridge-builds/<hash>/`. Rerunning it reuses a matching build and refreshes a same-version plugin cache containing outdated or extra files. The Firefox native host still uses the permanent installation folder.

For plain MCP registration, run `setup.cmd` in the permanent folder and use the full path to the server in this command.

```powershell
codex mcp add firefox-bridge -- node "C:\path\to\firefox-bridge\dist\mcp.cjs"
```

Choose one registration method. Both expose the same tools.

### Other MCP clients

Configure a local process using an absolute path.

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

Try this prompt in your MCP client.

> Run firefox_status, then firefox_list_tabs. Report whether the extension is connected and enabled and whether my target tab is visible.

An empty tab list can mean that no current tab has a permanent read grant. Review the panel's default and rules before assuming the connection failed. A one-operation grant applies only to the matching operation. Discovery requires persistent read access.

## Updates and removal

Extract the updated bridge package to its permanent folder. For the Codex plugin, rerun `install-codex.cmd` to refresh the staged server and broker. For plain MCP, rerun setup. Update the extension through its add-on listing or install the matching XPI. Restart the MCP client and verify readiness. Setup requests shutdown of an authenticated incompatible broker. The native host starts the matching broker automatically.

Run `uninstall.cmd` on Windows, or `node scripts/setup.mjs --remove`, to unregister the native host. Remove the extension through Firefox. Remove a Codex plugin with `codex plugin remove firefox-bridge@personal`, or a plain MCP entry with `codex mcp remove firefox-bridge`. Unregistering the native host does not remove unrelated client configuration or erase your saved policy. Profile storage and local runtime data are separate from the installation folder. Review [stored data](reference.md#configuration-and-stored-data) before deleting them.

## Native host registration

The host name is `io.github.matrodrigs.firefox_bridge`. Its manifest allows only `firefox-bridge@matrodrigs`, the identifier declared in `extension/manifest.json`. Setup must be run from the matching product version.

| Platform | Registration location |
| --- | --- |
| Windows | `%LOCALAPPDATA%/FirefoxBridge/native-hosts/`, referenced by `HKCU\Software\Mozilla\NativeMessagingHosts\io.github.matrodrigs.firefox_bridge` |
| Linux | `~/.mozilla/native-messaging-hosts/` |
| macOS | `~/Library/Application Support/Mozilla/NativeMessagingHosts/` |

Setup writes a manifest and launcher referencing the current Node executable and built native host. If you move the bridge folder or change the Node installation, run setup again. Windows is tested directly and Linux in Ubuntu CI. macOS registration remains untested.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| `FIREFOX_DISCONNECTED` | Keep Firefox running with the extension loaded. Run setup if the native host has not been registered. |
| Native host unavailable | Run `setup.cmd` or `node scripts/setup.mjs` from the permanent bridge folder, then restart Firefox. |
| `PAUSED` | Enable access in the panel. |
| `APPROVAL_REQUIRED` | Review the request in the main panel or check the origin's rule under **Settings → Site access**. |
| `PERSISTENT_DEBUG_REQUIRED` | Console and network recording require persistent read and debug access. **Allow once** can still cover an individual inspection or performance query. |
| `SITE_BLOCKED` | Select **Edit rule** for the displayed site or open **Settings → Site access**. **Remove** restores the defaults for that origin. |
| `BROWSER_PERMISSION_REQUIRED` | Enable the requested permission under **Settings → Browser features**. |
| `INVALID_FILE` or `FILE_READ_FAILED` | Check that each absolute local path points to a readable regular file on the native host. For manual selection, omit both `filePaths` and `downloadIds` and choose files in the panel. |
| `FILE_TYPE_MISMATCH` | Check the observed input’s `accept` field and the selected file’s extension and MIME type. |
| `DOWNLOAD_UNAVAILABLE` | Check `firefox_downloads` for `state: "complete"` and `reusable: true`. If the original bytes are unavailable, choose the file in the panel. |
| `FILE_CHANGED` | Wait for writes to finish and confirm the selected files before requesting another upload. |
| `FILE_TOO_LARGE` | Keep uploads within 25 MiB total per request and direct downloads within 20 MiB. |
| Another profile is connected | Close the other Firefox profile first. The broker accepts one active profile. |
| `RUNTIME_UPDATE_REQUIRED` | Update the registered native host and MCP client from the same build as the extension, then reconnect. |
| `VERSION_MISMATCH` | Install the extension and local runtime from the same build. Rerun the matching installer and restart the MCP client. |
| Expired element or screenshot | Read or capture again, then select the newly observed target. |
| `OUTCOME_UNKNOWN` or `ACTION_OUTCOME_UNCERTAIN` | Check the affected tab, page or download before retrying. The previous action may have completed. |
| `MODULE_NOT_FOUND` | Extract the complete local bridge package and run setup from that folder. |

`node scripts/doctor.mjs` checks local prerequisites and connection readiness without changing browser permissions or generating credentials. A nonzero result before setup or before Firefox connects is expected. Redact personal information and local paths before sharing the output. Include the error code and a minimal reproduction when reporting a setup problem. For source builds and temporary development installs, see [Contributing](../CONTRIBUTING.md).
