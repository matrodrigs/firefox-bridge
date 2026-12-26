# Contributing

## Setup and quality gate

Use Firefox 142 or later. For the development tools pinned in the lockfile, use Node.js 22.22.2+ on the 22.x line, 24.15.0+ on the 24.x line, or 26+. The packaged runtime requires Node.js 22+. Prepare a checkout with these commands.

```sh
git clone https://github.com/matrodrigs/firefox-bridge.git
cd firefox-bridge
npm ci
npm run build
```

Automated checks use isolated runtime state. For manual testing, use the extension and local runtime from the same build. Version 0.3.0 uses protocol 4 and cannot connect to a [0.2.0 component](CHANGELOG.md) using protocol 3.

In Firefox, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `extension/manifest.json`. Check **Settings → Site access** in the panel. New profiles allow browsing, debugging, and direct file uploads by default. A saved pause stays in effect until you choose **Enable**. Temporary installation lasts until Firefox restarts. Reload the extension after rebuilding it.

On Windows, run `install-codex.cmd` from the built checkout to install the plugin. The helper stages the two plugin manifests and the compiled MCP and broker bundles in the personal marketplace. For a [plain MCP registration](docs/installation.md#connect-a-client), run `npm run setup` and point the client at this checkout's `dist/mcp.cjs`. Both methods replace the native host registration for the current user. To switch back to an installed release, rerun its setup or plugin installer.

Run these quality gates before submitting changes.

```sh
npm run check
npm run test:firefox
npm run preview
```

`check` builds the bundles, checks JavaScript syntax, runs strict TypeScript checks, Oxlint, Oxfmt, Knip, behavioral tests and `web-ext lint` with warnings treated as errors. `test:firefox` runs real-browser fixtures and the complete MCP-to-extension path. `preview` exercises the panel in Firefox at several widths in English and Brazilian Portuguese.

Use `FIREFOX_BINARY` to select an installed Firefox executable. Tests use temporary profiles, synthetic pages served on loopback, and their own runtime state. Reports and logs go to `test-artifacts/firefox-bridge-validation/`. Never point fixtures at a personal profile or real account data. The [validation record](docs/validation.md) states the environment and limits of the release checks.

For a focused change, run `node --test test/<name>.test.mjs`. Build first if the test loads a generated bundle. Run `node scripts/debug-firefox-test.mjs` to check the bundled defaults, cross-origin module requests, and startup errors after reloading without the browser cache in an isolated profile.

For direct uploads, run `node --test test/upload-files.test.mjs` and, after building, `node scripts/e2e-test.mjs`. The latter creates synthetic files in its isolated run directory and checks stale references, native message chunking, and the exact bytes and events received by a hidden file input.

## Scope and design

Use Conventional Commits with `type(scope): description` or `type: description` when no scope is needed. For example, `fix(panel): preserve focus during refresh`.

Keep changes tied to a concrete browser workflow or failure. Use strict TypeScript for the extension and runtime. Keep types local unless a contract crosses modules. The public tool schemas stay in `src/contract.mjs`, checked by TypeScript. Keep argument types derived from the catalog and validate untrusted arguments at each boundary. Tests and development scripts use JavaScript.

Run `npm run format` before submitting. Oxfmt uses two spaces and a 100-column target. Keep blank lines between functions and separate distinct steps in long operations. Use braces for control flow. Keep the generated bundles out of formatting runs.

Read [the specification](docs/spec.md) when touching permissions, observations, navigation, debugging, transport, or files. Add regression tests for the behavior changed, including denial/cleanup paths where applicable. Tests should verify outcomes and boundaries rather than mirror implementation statements.

Edit source modules and source assets, then rebuild generated bundles. Preserve the distinction between synthetic DOM events and trusted/native browser actions in code and documentation. Keep the [README](README.md) concise. Put detailed changes in the relevant guide under `docs/`.

Code, filenames, default UI strings, tests, and documentation use English. Keep the Brazilian Portuguese translations in sync with the English catalog. Use native controls, full readable origins, visible keyboard focus, and the established light/dark color roles. Keep permission decisions close to their target site. See [interface design](docs/design.md) for current UI conventions.

## Diagnostics

`npm run doctor` checks local runtime readiness without generating a credential or changing settings. A nonzero exit before setup or before the extension is connected is expected. Share redacted output, tool error code, reproduction steps, Firefox version, and whether the issue also happens on a synthetic local page.

Keep runtime credentials, private URLs, page contents, screenshots, console output, and profiles out of public reports unless deliberately sanitized. For a vulnerability, follow [Security](SECURITY.md).

## Build and packaging

1. Update the version metadata together in `package.json`, the lockfile, `plugin.json`, `extension/manifest.json`, and `src/version.ts`. Bump the internal protocol version for incompatible transport changes.
2. Run the quality gates on the intended host and record results for the current build.
3. Review `CHANGELOG.md`, installation instructions, tool catalog, and limitations against the implementation.
4. Run `npm run package` after building. Inspect the unsigned XPI, runtime, development and source ZIPs and `SHA256SUMS` under `artifacts/`. Preserve any files you need before repackaging the same version. Exclude runtime keys, profiles, captured data, logs, and machine-specific paths. Source test scripts belong in the source archive.
5. Extract the source archive into a fresh directory, run `npm ci` and `npm run build`, and compare the rebuilt extension files with the packaged files.

For Firefox Add-ons, submit the unsigned XPI and the matching source ZIP. Keep the build instructions with the submission. Once Mozilla signs the extension, run `npm run package -- --signed-xpi <path>` with the verified distribution XPI. The command preserves its bytes, checks its application files against the build and generates checksums. Verify installation in standard Firefox before distributing a signed XPI.

For GitHub, publish the runtime ZIP, source ZIP and a `SHA256SUMS` file covering the downloads you attach. Keep the unsigned XPI and development ZIP out of the public release. If the matching extension is pending, tell users which runtime to keep until Firefox updates.

When updating a checkout, run `npm ci` and `npm run build`. Rerun `install-codex.cmd` to refresh the Codex plugin’s staged bundles, or `npm run setup` for a plain MCP registration. Reload the temporary extension and restart the MCP client.
