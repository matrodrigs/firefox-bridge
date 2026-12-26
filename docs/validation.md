# Validation

## Version 0.3.0, 2026-12-26

Validation used Windows, Node.js 26.15.1, and Firefox 162.0.2. Browser checks used isolated profiles and synthetic websites.

- `npm run check` passed the build, syntax checks for 35 JavaScript modules, strict TypeScript checks, Oxlint, Oxfmt, Knip, and 214 tests, including 26 panel tests. Extension lint reported zero errors, warnings, and notices.
- `npm run test:firefox` passed 59 checks across five workflows. The fixtures included authorized and blocked redirects, same-document console preservation, passive diagnosis, inner scrolling, incremental reads, replacement controls and synthetic file drops. The 17 MCP/native-host checks included a hidden multi-file input, a stale snapshot, and a two-file upload with one binary file larger than 6 MiB. The receiving page verified every byte and one input/change sequence.
- The debugging fixture captured a module import failure after reloading without cache. It included a cross-origin script with HTTP status 200. The check covers the fixture's timing. The earliest scripts on other pages may still run before capture resumes.
- `npm run preview` passed 20 light and dark panel cases in English and Brazilian Portuguese at widths from 320 to 800 pixels. At 420 pixels wide, the main view measured 358 pixels high with no activity and 412 with two tabs, active recording and a transfer at 64%. All cases fit the capture area. Opening and closing upload help preserved the layout height.
- A separate isolated Firefox probe loaded the built panel in three extension tabs with synthetic background responses and real Firefox storage. Language changes reached the open views and persisted in a new view. A focused permission selector and a selected synthetic file survived the change. Returning to automatic mode restored the Firefox locale.
- Panel regression tests cover keyboard navigation, dismissing upload help before leaving settings, translating active errors and preserving the expanded tab list across an interval with no controlled tabs.
- Review regressions cover a release during navigation, authorization after a redirect, stopping work queued in the broker, recorder cleanup on cross-origin commits, expired references after route changes, duplicate control identities, nested sensitive labels and a failed audit write after delivery.
- The documentation review checked local links and heading anchors across 12 Markdown files. The 33 tools in the reference matched the MCP catalog, and every documented npm script was present in the project manifest.
- The packaged runtime passed syntax checks on Node.js 22.0.0. Its diagnostics ran in an unconfigured test environment and the packaged MCP server listed all 33 tools. Installation in a personal profile was outside this test.
- `npm audit --omit=dev` reported zero production vulnerabilities. The full audit reported 13 development findings under `web-ext` (10 high, 3 moderate). Forcing incompatible parser dependencies broke extension lint in a separate test installation.

Version 0.3.0 uses protocol 4. These checks cover the release source and local build. They exclude Mozilla signing, permanent installation of the signed 0.3.0 extension and the user’s existing Firefox profile.

## Development audit, 2026-11-29

The working tree was reviewed against the behavioral specification across the MCP catalog, extension panel, page and frame operations, debugging, file transfers, native messaging, broker recovery, and packaging. Validation used Windows, Node.js 24.15.0, and Firefox 161.0 with isolated profiles and synthetic sites.

| Observed problem | Verified behavior after the change |
| --- | --- |
| Reading a long page dropped text or retained an entire normalized text node between calls. | Successive chunks reconstruct a single two-million-character text node with bounded fragments. A DOM mutation releases the pending cursor. |
| Control searches missed later controls or text beyond the displayed label and value. | Focused search finds and activates a control past the first 500. The MCP/native-host test finds a long field value by its suffix and rejects an absence wait for a suffix in a control name. |
| A missing item in a truncated snapshot could satisfy an absence wait. | The wait reports incomplete coverage when the relevant text or control list is truncated. |
| The page text contained only the title of a canvas chart. | The MCP returned a PNG. Decoding its pixels verified the colors and relative bar heights. The server and tool descriptions tell clients when to use this visual observation. |
| Overlapping requests could disappear after a partial grant or linger after a covering grant. | The panel keeps the request ID and keyboard focus as the missing capabilities change. A covering one-use grant clears redundant prompts and remains available for the operation. Closed-panel expiry frees pending slots. |
| Releasing control during window selection could still open a tab. | A release before creation leaves the window alone. A release after creation returns the surviving tab ID. |
| The plugin installer registered a whole checkout as a recursive cache source. | The Windows Codex CLI installed exactly four runtime files in an isolated personal marketplace. Reruns repaired extra cached files and updated a changed bundle of the same version. |
| References could survive handoff to manual control. | A real document rejects its previous reference after release. A new observation allows the next authorized interaction. |
| Missing RPC responses and unavailable resource discovery gave the client ambiguous recovery information. | Discovery reports the connection error. A lost response returns `OUTCOME_UNKNOWN`. Shutdown identifies undelivered requests. |

`npm run check` passed the build, syntax checks, ESLint, Knip, and 105 tests. Extension lint reported zero errors, warnings, or notices. The dependency audit on this date reported zero known advisories.

`npm run test:firefox` passed 44 checks across five workflows, including 13 through the MCP/native-host path. With a foreground tab selected, the client opened background tabs, filled and clicked a control, navigated, and captured the background chart. Firefox still reported the foreground tab as selected, with its original URL, heading, and field value.

One intermediate browser run stopped when web-ext could not connect to the advanced fixture's Firefox debug port on loopback. The next full run passed all five workflows.

All four distribution checksums from the development packager matched. The Windows Codex CLI installed the packaged plugin from outside an isolated user profile. A clean build from the source archive reproduced the five extension and runtime bundles byte for byte. The development package uses protocol 3. The signed distribution and its historical validation are recorded below.

## Release 0.1.0

Release validation ran on **2026-11-09** using **Windows**, **Node.js 24.15.0**, and **Firefox 159.0.1**, with isolated profiles and synthetic sites.

The completed `npm run check` gate passed: build, syntax checks for 45 JavaScript modules, ESLint, Knip, and **87 tests**. Extension validation reported zero errors, warnings, or notices. The complete `npm run test:firefox` gate passed **39 checks** across five isolated Firefox workflows (9 core, 8 advanced, 8 MCP/native messaging, 8 interaction, 6 debugging).

At release time, `npm audit` reported zero production advisories and seven development advisories (four moderate, three low) in the ESLint and web-ext dependency trees.

The panel was inspected at narrow and wide widths in light and dark themes, including long origins, pending requests, and connection errors. The reviewed layouts had no horizontal overflow. Behavioral tests cover control focus and file-selection preservation during refresh.

Packaging generated the extension, local runtime, development and source archives, and checksums. A clean build from the source archive reproduced the XPI byte for byte. The runtime ZIP was extracted outside the repository and exercised without `node_modules`: its diagnostics ran and its MCP server exposed 32 tools. Seven panel previews were regenerated with the Fox Bridge name and retained their overflow checks.

Raw local reports and screenshots are stored under `test-artifacts/firefox-bridge-validation/` and excluded from packages. An [earlier CI run](https://github.com/matrodrigs/firefox-bridge/actions/runs/42014742753) passed on Windows and Ubuntu with Node 22/24 and ran Firefox integration workflows on Ubuntu. That run predates the extension name and runtime packaging changes tested locally here.

### Signed distribution

The signed [Fox Bridge 0.1.0](https://addons.mozilla.org/firefox/addon/fox-bridge/) XPI matched the store's SHA-256 (`c3555d14884a12d244335369e39f8f8bccbf3c63bafd49da2287745fad52ce67`). Its application files matched the **0.1.0 release build** apart from manifest JSON formatting.

Eight additional checks passed in a fresh profile of standard Firefox with signature enforcement enabled. Firefox rejected the unsigned package, permanently installed the approved XPI, and recorded it as active and signed. The unmodified extension connected through native messaging, exposed 32 MCP tools, and answered status requests both before and after restarting Firefox. The profile started paused as intended. The test used an isolated runtime directory and port; it did not change the user's Firefox profile or native-host registration.

Release packaging preserves the approved XPI unchanged and publishes checksums for that file, the local runtime, and the source archive. Distribution test reports are stored under `test-artifacts/release-validation/` and excluded from packages.

## Limits

- Local browser verification covers the installed Firefox version and synthetic fixtures. It does not establish compatibility with every site or every supported Firefox release.
- Linux native-host registration and reconnection passed in the Ubuntu CI fixture. macOS registration remains untested.
- Synthetic input cannot satisfy every trusted-event requirement. The debug tools do not provide CDP, breakpoints, arbitrary evaluation, or complete DevTools parity.
- Visual checks and automated behavior tests do not establish full screen-reader or accessibility certification.
- Permanent signed installation and restart recovery were verified in an isolated Windows profile. Other operating systems and existing user profiles were not covered by that installation check.
