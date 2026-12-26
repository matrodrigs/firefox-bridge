# Interface design

The main panel keeps connection status, access and pending decisions visible. The gear opens a separate **Settings** view. Both views use the same language and light or dark theme.

## Information order

1. Product identity, connection status and the **Settings** gear.
2. A short illustrated bridge banner with the access state and one primary **Enable** or **Pause** action.
3. Connection help when needed, then pending access and file requests.
4. The full current origin, **Block this site** and one row each for **Browsing**, **Debugging** and **Uploads**.
5. A collapsed summary of tabs in use, with recording status and upload percentage when active. Expand it to see the operation, transfer progress and recording controls for each tab.

Connection is automatic. Offer setup help and retry only when connection recovery is needed.

## Settings

Lead with **Panel language**. Follow it with expandable sections for **Site access**, **Browser features**, **Keyboard shortcuts** and **Recent activity**. Keep help and version information in the footer. The back button and **Esc** return to the main panel. A shortcut editor or an open popover handles **Esc** first.

The default **Automatic (Firefox)** setting follows Firefox's locale selection from `extension/_locales` with English as the fallback. Offer **Português (Brasil)** and **English** in their own languages. Translate visible text, shortcut descriptions and accessible names together. Preserve site addresses, file names and the assistant's stated reason in their original form.

## Visual system

Use the system font and the semantic custom properties in `extension/panel.css`. The green connection indicator describes the local transport. The illustrated access summary shows whether the assistant can act. Keep both states readable independently, including when connected and paused. Preserve corresponding light and dark colors when adding states.

The layout remains one column from a narrow popup or sidebar to the wider options page. Each current-site row pairs a label with its selector. Settings can show defaults side by side and site rules in up to four columns when space permits. Long origins wrap so the scheme, host and port remain visible.

The Serra icon in `extension/icon.svg` shows a suspension bridge against a mountain landscape. At 24 pixels and below it hides the fine cables, hills and reflections and thickens the main cable. Check the mark at 16, 24 and 32 pixels on both toolbar themes. Keep the artwork independent of Mozilla and OpenAI branding.

## Interaction and accessibility

- Prefer native controls and expandable sections. Keep explicit labels for permission selectors and file inputs.
- Preserve visible keyboard focus. Use text alongside color to identify connection state, access and failures.
- Preserve selected files when opening settings or changing the panel language. Keep focus and the expanded state of the tabs list stable during activity updates. Coalesce notifications and poll for changes when visible.
- Show recording type, remaining time and any child frame next to its stop button. Keep **Stop all** separate from releasing control of tabs. Show **Release all** only for multiple tabs.
- Show upload stage, file count and percentage while a transfer runs. Keep local paths and file contents out of the activity list.
- Provide keyboard shortcut editors for opening the sidebar and popup. Select one, press a key combination, or use **Esc** to cancel and **Backspace** to clear. **Reset** restores the Firefox manifest default. Show conflicts and save failures inline.
- Name actions by their effect. Removing a site rule restores the default, which can permit access.
- Tie current-site actions to both the displayed origin and tab. Hide stale controls immediately when the tab or site changes and ignore older responses. Show the inherited decision in the default option. **Edit rule** opens the blocked site's controls in **Settings → Site access**.
- Attribute access-request reasons to the requesting agent. Display the exact origin and requested capability beside the decision.
- Put an information button beside **Uploads** in the current site, global defaults, and site rules. The popover explains which files the assistant can attach and that a site can send them immediately. Keep this explanation visible in pending upload permission requests.
- Offer **Allow**, **Ask** and **Block** for the global upload default. An explicit per-site rule overrides the default. The manual picker accepts up to ten files totaling 25 MiB, the same limit as direct uploads.

## Review

Run `npm run preview` after building the panel. Check both views in English and Brazilian Portuguese, narrow panels, the wider options page, light and dark themes, long origins, empty states, pending requests, collapsed and expanded activity, connection failures and keyboard navigation. Automated panel behavior tests do not establish full screen-reader or visual accessibility certification. Record only the manual and automated checks actually performed for a release.
