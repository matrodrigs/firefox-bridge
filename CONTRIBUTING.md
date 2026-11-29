# Contributing

## Setup and quality gate

Use Firefox 142 or later. For the development tools pinned in the lockfile, use Node.js 22.22.2+ on the 22.x line, 24.15.0+ on the 24.x line, or 26+. The packaged runtime requires Node.js 22+. Prepare a checkout with these commands.

```sh
git clone https://github.com/matrodrigs/firefox-bridge.git
cd firefox-bridge
npm ci
npm run build
npm run setup
```

In Firefox, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `extension/manifest.json`. Open the extension panel and enable access. Temporary installation lasts until Firefox restarts. Reload the extension after rebuilding it.

On Windows, run `install-codex.cmd` from the built checkout to install the plugin. The helper stages the two plugin manifests and the compiled MCP and broker bundles in the personal marketplace. For a [plain MCP registration](docs/installation.md#codex-on-windows), point the client at this checkout's `dist/mcp.cjs`.

Run the quality gates before submitting changes:

```sh
npm run check
npm run test:firefox
```

`check` builds the bundles, checks JavaScript syntax, runs ESLint and Knip, runs behavioral unit tests, and runs `web-ext lint` with warnings treated as errors. `test:firefox` runs real-browser fixtures and a complete MCP-to-extension path. These are separate gates so a missing browser is distinguishable from a failed unit check.

Use `FIREFOX_BINARY` to select an installed Firefox executable. Tests use temporary profiles, synthetic pages served on loopback, and their own runtime state. Reports and logs go to `test-artifacts/firefox-bridge-validation/`. Never point fixtures at a personal profile or real account data. The [validation record](docs/validation.md) states the environment and limits of the release checks.

For a focused change, run `node --test test/<name>.test.mjs`. Build first if the test loads a generated bundle.

## Scope and design

Use Conventional Commits for commit subjects: `type(scope): description`, or `type: description` when no scope is needed. For example, `fix(panel): preserve focus during refresh`.

Keep changes tied to a concrete browser workflow or failure. Prefer explicit module dependencies and ordinary JavaScript over generic plugin systems or speculative abstractions. Public arguments live in `src/contract.mjs`; preserve its validation at all request boundaries.

Read [the specification](docs/spec.md) when touching permissions, observations, navigation, debugging, transport, or files. Add regression tests for the behavior changed, including denial/cleanup paths where applicable. Tests should verify outcomes and boundaries rather than mirror implementation statements.

Edit source modules and source assets, then rebuild generated bundles. Preserve the distinction between synthetic DOM events and trusted/native browser actions in code and documentation. Keep the [README](README.md) concise; put detailed changes in the relevant guide under `docs/`.

Code, filenames, UI, tests, and documentation use English. Use native controls, full readable origins, visible keyboard focus, and the established light/dark color roles. Keep permission decisions close to their target site. See [interface design](docs/design.md) for current UI conventions.

## Diagnostics

`npm run doctor` checks local runtime readiness without generating a credential or changing settings. A nonzero exit before setup or before the extension is connected is expected. Share redacted output, tool error code, reproduction steps, Firefox version, and whether the issue also happens on a synthetic local page.

Keep runtime credentials, private URLs, page contents, screenshots, console output, and profiles out of public reports unless deliberately sanitized. For a vulnerability, follow [Security](SECURITY.md).

## Build and packaging

1. Update the version metadata together in `package.json`, the lockfile, `plugin.json`, `extension/manifest.json`, and `src/version.mjs`. Bump the internal protocol version for incompatible transport changes.
2. Run both quality gates on the intended host. Record actual results; older reports do not establish validation for a new build.
3. Review `CHANGELOG.md`, installation instructions, tool catalog, and limitations against the implementation.
4. Run `npm run package`. Inspect the archives and checksums under `artifacts/`. Exclude runtime keys, profiles, captured data, logs, and machine-specific paths. Source test scripts belong in the source archive.
5. Extract the source archive into a fresh directory, run `npm ci` and `npm run build`, and compare the rebuilt extension files with the packaged files.

For a release, run `npm run package -- --signed-xpi <path>` with the verified distribution XPI. The command preserves that file's bytes, checks its application files against the build, and generates checksums for the extension, runtime, and source downloads. Signature metadata alone does not establish trust; verify installation in standard Firefox before publishing.

When updating a checkout, run `npm ci`, `npm run build`, and `npm run setup`. Reload the temporary extension and restart the MCP client so both use the rebuilt code.
