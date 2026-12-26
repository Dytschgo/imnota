# Changelog

## 0.5.0

- Retry a failed screenshot save after a refresh. Restoring a project now ignores late results from the previous save.
- Copy Markdown checks for changes again before writing to the clipboard.
- Saving is faster on macOS. An import interrupted by a crash can be restored or discarded when the project opens.
- Imnota notices a project file changed by another app just after the project opens.
- A save that fails while it is being prepared no longer leaves recovery data that can stop the project from opening later.
- A project always opens after an interrupted save, even if it was changed since. If that save can no longer be restored, its files stay in the project and a warning names the folder.
- Exported pixelation and redaction cover every pixel they touch in the editor.
- Imnota no longer reports a project as changed when only its own earlier save was noticed late.
- Importing `image.png` no longer picks up a neighbouring `image@2x.png`, and a new `@2x` import keeps its full pixel size. Annotations on earlier `@2x` screenshots stay in place.
- Images over 268 million pixels are refused with an explanation before they are opened.

- Keep optional quick-capture cards on Windows and macOS to annotate, copy, drag or add a capture to a chosen collection. Cards are off by default and last only for the running session; Linux continues to use Import or Paste.
- Pair screenshots as Current / Expected or Before / After, with annotated previews and comparison roles in exported Markdown and PNG bundles.
- Pin projects in the sidebar, duplicate a project from its Library row, and find archived collections in the Archived view.
- Restore screenshots, drawings and text from Recently deleted after the Undo toast expires. Recovery keeps the original item files and reports incomplete or uncertain saves.
- Draw constrained shapes and use keyboard editing on the annotation canvas. Search keeps revealing a matching annotation until it is drawn.
- Hand off an exact saved bundle to a local agent, with optional Terminal or Cursor routes. Agents can discover and read saved bundles through the optional MCP connection; access remains off by default, and Imnota does not run a hosted model or confirm that a receiving agent accepted the handoff.
- Optionally record and edit screenshot source info for exports. Recording is off by default; existing source records remain local unless explicitly shared.
- Open **Settings → What’s new** to see illustrated highlights for quick capture, screenshot comparison and agent handoff, or replay the release dialog.
- Bundles can prepare images in the background. When you copy a bundle, Imnota checks the saved content and reuses matching files.
- The Bundles dialog shows item counts and exclusions at a glance. Expand a row for file details. Exported overviews omit excluded titles and descriptions.
- Export failures show a recovery step. Copy Markdown can reuse a completed bundle.
- Larger hosted shares can be split into separate links. Review and confirm each link before uploading it.
- On macOS, choose **Download update** and **Restart to install** from inside Imnota. An app you own in the standard administrator-owned `/Applications` folder can update when the folder passes the native permissions check. The updater retires its temporary rollback copy after verifying that the replacement launched. Older builds use their bundled updater for the first hop.
- macOS bundle previews clear the window chrome and open at the available width.
- Strengthened save flushing, journal preservation and rollback ownership checks. Failed imports and duplicate operations preserve files whose ownership cannot be established.
- Improved editor loading and error feedback, keyboard shortcuts, sidebar navigation, and memory use during canvas editing.
- Updated Electron, rendering, validation, sharing and build dependencies, including the security fixes reviewed for this candidate.
- macOS requires version 13 or later on Apple Silicon. Downloads remain ad-hoc signed, not Apple-notarised. Back up workspaces before upgrading; project snapshots and recovery files are separate from temporary app rollback copies.

## 0.4.0

- macOS: Imnota hides completely before an immediate capture, so it no longer appears blurred in the screenshot. Window mode now works on macOS too. On Windows and macOS it attempts to capture the chosen window's own pixels; if the system cannot provide them, it uses the outlined area of the frozen screen instead.
- Choose Now, 3 s or 5 s beside **Take screenshot**, or start a 3 s or 5 s timer from the capture toolbar to retake after opening a menu.
- macOS: **Fix permission** resets Imnota's own Screen Recording entry, asks again and opens System Settings; **Restart Imnota** applies the new permission. Ad-hoc signed updates still ask again after each update.
- macOS: **Copy files**, now the default, places the bundle's Markdown and PNG on the clipboard as separate files. Receiving apps choose which formats to accept; separate Markdown and image copy actions remain available.
- Window capture uses the same image and frozen-screen fallback for **Copy image** and **Save to collection**. macOS labels the combined file and Markdown action **Files + text**.
- Replacing a screenshot or drawing externally now refreshes prepared exports even when the image dimensions stay the same.
- Exporting reuses a saved export only when the content is unchanged, never copies the wrong bundle, and keeps completed exports after a failure. A failed export shows one error with technical details and **Rebuild bundles**; cards show "Saved locally" and "Last copied".
- Simplified the app: glass is a single on/off switch (off means solid surfaces), the backdrop opacity slider responds immediately and only appears when it applies, and Desktop glass was removed. Favourites and Archived are filters in the Library, the copy format is chosen only in the card's copy menu, and the rarely used annotation tools and redundant settings were removed. Existing preferences for removed options are kept and ignored.
- Shared links are titled with the collection name, and a copy from the share page now includes the same text, HTML and image as a desktop Rich copy. The redesigned recipient page shows each bundle with its own prompt text.
- Windows: copying no longer drops Chromium's clipboard history and cloud-clipboard markers, and browser source metadata is preserved.
- Status messages leave on their own. CI now copies and pastes every bundle on Windows, macOS and Linux.
- macOS downloads remain ad-hoc signed, not Apple-notarised, and require macOS 13 or later. Back up workspaces before upgrading.

## 0.3.0

- Screen capture is on by default for new Windows and macOS profiles. Capture an area, a window or a whole display from a global shortcut, the tray or menu-bar icon, or the toolbar, with an optional 3- or 5-second delay. Drag directly across screens, repeat the last captured area, then save, annotate, copy or discard from the capture overlay.
- Prompt Markdown now lists arrows, boxes and steps as positions and records each screenshot's source size. Optional on-device text recognition adds a visible-text section; it is off by default and skips blurred or pixelated screenshots.
- Added optional local agent access. When turned on, MCP-capable coding agents on the same computer can read prepared prompt bundles. It is off by default and listens only on `127.0.0.1`.
- Reworked Settings with feature controls and links, an agent-agnostic setup prompt, and saved local copies and OCR presets for exports.
- Simplified navigation, collection and project management, and decluttered What's New, onboarding and the copy dialog. Update checks and What's New are always reachable.
- Repeat copies reuse finalized bundles while the collection is unchanged, including after reopening the dialog.
- Improved persistence safeguards, recovery after Undo, local diagnostics, archived-collection restoration and Windows clipboard reporting.
- macOS downloads remain ad-hoc signed, not Apple-notarised, and require macOS 13 or later. Back up workspaces before upgrading.

## 0.2.8

- Added local workflow templates, broader project search, local history, clipboard fallbacks and screenshot-first add flows.
- Improved Windows capture across displays, shortcut recording, capture entry points and capture-overlay placement.
- Added clipboard read-back diagnostics and Windows copy preferences so the UI reports which formats were retained.
- Added background update discovery, an always-visible update control and What's New guidance.
- Improved prompt-bundle handoff, export preparation and smoke-fixture reliability.

## 0.2.7

- Updated React and React Konva, Tailwind CSS, Zod, Vitest, the React Hooks lint plugin, and Electron. Existing projects keep their current format.
- Adapted text, HTML and image copying to Electron 44 while preserving combined clipboard writes and error reporting.
- Preserved backdrop preferences when changing individual appearance settings.
- macOS now requires version 13 or later. New install and update helpers check OS compatibility before replacing the app; older installed helpers cannot gain this check retroactively.
- macOS downloads remain ad-hoc signed, not Apple-notarised.

## 0.2.6

- Retry briefly when Windows temporarily locks a save destination, preserving the committed file if the lock persists.
- Added optional hosted prompt sharing, browser copy actions, device pairing, and private owner management. Sharing pages now use versioned assets so cached files cannot break updated pages.
- Improved search, project management, collection history, favourites, and sharing settings.
- Reworked navigation and editor headers, made annotation tools adapt to available space, and fixed tooltips that stayed open after selection.
- Centered dialogs, expanded bundle previews, simplified visibility controls, and added recoverable item deletion from the collection list. Removed stale recovery banners and duplicate deletion prompts.
- Improved light-mode contrast, restored backdrop transparency, added generic light and dark backgrounds alongside the existing character options, and matched drawing and screenshot canvas surfaces.
- Improved edit preservation, interrupted-export recovery, update visibility, and macOS rollback cleanup.
- This release keeps the existing project format; the major dependency migrations are not included. macOS downloads remain ad-hoc signed, not Apple-notarised.

## 0.2.5

- Added standalone drawings with essential Excalidraw tools and connectors that stay attached to shapes. Drawings save editable JSON and a cropped PNG with a white background and padding in the collection's work tree.
- Added body-only Markdown items with editing and preview, stored alongside screenshots and drawings.
- Added shared ordering, visibility controls, duplication, and recoverable deletion for all three item types. Drawing and text editors autosave with a saving indicator.
- Mixed-content exports follow collection order and include written explanations and images. Text-only collections export Markdown without placeholder images.
- Back up workspaces before upgrading. Adding drawing or text items upgrades a project to schema 4 and preserves a schema 3 backup; older app versions cannot open the upgraded project.

## 0.2.4

- Corrected macOS temporary test paths so release checks exercise regular folders without bypassing symlink protection. The v0.2.3 tag did not publish a release because these checks failed.

- Added collection-based PNG prompt bundles with corresponding Markdown, screenshot references, and export exclusions.
- Added traditional non-destructive crop controls with Apply, Cancel, Reset, and resize handles.
- Improved annotation selection, resizing, Mac deletion shortcuts, and collapsible workspace navigation.
- Grouped Settings and added one app-wide backdrop with a local uploaded-image library.
- Desktop glass remains optional and is labelled Beta. Scrolling and transparency can still show rendering glitches; select No image or Solid surfaces to turn it off.
- macOS downloads remain ad-hoc signed, not Apple-notarised. Back up workspaces before upgrading; older app versions may not support newer project data.

## 0.2.2

- Added a macOS Terminal update button and copyable command with verified downloads, graceful shutdown, rollback and retained app backups.
- Nightly subscribers receive a newer stable release when it is ahead of the latest nightly, while keeping Nightly selected for future previews.
- Added update progress, save-before-restart protection and retryable installation errors.
- Refreshed Settings and subfolder creation, fixed project search, and repositioned the sidebar toggle and update control.
- Kept portable Windows and Linux deb updates on their supported manual installation paths.

## 0.2.1

- Added opt-in Stable and Nightly update channels with channel-specific checks and downloads.
- Added verified nightly prereleases and stable publication checks for all desktop platforms.
- Renamed feedback rounds to subfolders and simplified screenshot notes to one problem description.
- Moved update and sidebar controls into navigation.
- Added experimental combined text-and-image copying, with explicit attachment fallbacks.
- Isolated test profiles and corrected cross-platform canvas smoke tests.

## 0.2.0

- Added on-demand update checks in the app toolbar and Settings, with retry and download/install states.
- Release publishing now tags an already-reviewed main commit instead of pushing version commits around branch protections.

- Added feedback rounds with independent screenshots, notes, annotations and round-scoped exports.
- Added copy-first, metadata-last version-1 migration with retained rollback files.
- Fixed panel collapse and long screenshot lists stretching the canvas beyond the window.
- Added canvas pan, cursor-anchored zoom, actual size and inline text editing with Enter/Escape.
- Added image clipboard actions and an explicit AI attachment checklist.
- Added macOS title-bar safe space and packaged Imnota icon assets; removed the duplicate privacy footer.
- Fixed multiline Markdown note loading and added modal focus trapping.
- Expanded tests for migration, round independence, clipboard, layout and text editing.

## 0.1.3 — First downloadable release

- Universal Mac ZIP and DMG, Windows installers and Linux packages.
- Verified Mac archive launch, installer checksums and previous-app backups.
- Fixed packaged startup, preload isolation and file path validation.
- Added recovery restoration, save-before-close, cropped exports and pixelation.
- Added project-wide search, annotation clipboard and expanded properties.
- Added recovery and 100-image smoke checks; cache thumbnails and render exports sequentially.
- Mac updates use a download link until Apple Developer signing is configured.

The 0.1.1 and 0.1.2 tags did not publish downloadable assets. Release verification caught cross-platform test assumptions and a missing ad-hoc signature in electron-builder 25. The release now signs the assembled Mac bundle before creating archives and verifies installation from the public download.

## 0.1.0 — Development foundation (not published)

- Initial local-first Electron application foundation.
- Project folders, screenshot import and clipboard paste.
- Editable screenshot annotations with persistent JSON data.
- Structured notes, AI-ready Markdown and ZIP package export.
- Secure preload bridge, themes, tests and cross-platform packaging scripts.
