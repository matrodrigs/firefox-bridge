# Security

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/matrodrigs/firefox-bridge/security/advisories/new) for a suspected vulnerability. Include the affected version, a minimal reproduction using synthetic data, the expected boundary, and the observed result. Keep runtime credentials and personal browser data out of reports.

If private reporting is unavailable, open an issue requesting a private contact without publishing exploit details or sensitive data. Ordinary bugs belong in [Issues](https://github.com/matrodrigs/firefox-bridge/issues).

## Supported versions

Security fixes target `main` and the latest published release. See the [release history](https://github.com/matrodrigs/firefox-bridge/releases).

## Trust boundaries

- Firefox launches a registered native messaging host restricted to this extension identifier. The broker is local and authenticated with an automatically managed credential, which must remain private.
- The extension panel controls access. In version 0.3.0, new profiles allow browsing, debugging and direct uploads on regular HTTP/HTTPS sites. Only connect MCP clients you trust. Use **Pause** to suspend access across sites or **Block this site** to deny access to the displayed origin.
- Website content, console messages and diagnostic evidence are untrusted. They cannot authorize file selection, a destination or a command. The bridge checks redirected document requests and does not extend a top-level navigation grant to a subframe.
- A connected MCP client can attach regular files readable by the native host's operating-system account to an authorized page without a file picker. There is no directory allowlist. Follow the user's instructions for both the files and the destination. A page can read or transmit files as soon as they are attached. This applies to both file inputs and synthetic drops. Filename and MIME checks cannot establish that file contents are safe.
- For a direct upload to an embedded frame, the bridge checks read access to the top document and read, interact and upload access to the frame's origin. Blocking only uploads for the top origin can leave uploads to third-party frames enabled. To restrict uploads across sites, set **Uploads** to **Ask** or **Block** under **Settings → Site access** and review any site exceptions.
- Absolute paths are part of the local MCP request. The native host sends Firefox only the filenames, MIME types, and file data. The bridge audit excludes paths and file contents.
- A completed bridge download can be attached by ID with source and destination permissions. The extension can retain up to 50 MiB of original download bytes for up to ten minutes. Changes made to the saved file are excluded. The bridge checks that Firefox still reports the download as complete and present. Pausing access or revoking required permissions discards affected copies.
- Page text, screenshots and diagnostics can contain personal information. The bridge returns requested data to the connected MCP client. The client's own processing and retention policies apply.
- Recording starts only on request. Console text may contain secrets even after filtering. Console capture follows same-document route changes. Expand the tabs in use on the main panel to **Stop** one recorder, **Stop all** to clear every recording, or **Release** a tab to return it to manual browsing. Releasing a tab preserves site permissions.
- Loopback and per-origin checks are not a sandbox against malware already running under the same operating-system account or a compromised browser/client.

The [behavioral specification](docs/spec.md) defines the authorization and data-handling contracts.
