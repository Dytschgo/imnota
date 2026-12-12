# User guide

Imnota turns screenshots, Markdown text blocks and drawings in one collection into local Markdown + PNG prompt bundles. Local copy/export works offline. Optional hosted links upload approved final artifacts; Imnota does not synchronize editable projects or call an AI provider.

## Installing and updating

On macOS, choose **Download update**, then **Restart to install**. The background helper waits for Imnota to quit itself after your install request; the quick installer asks it to quit. Both keep the previous app only during replacement and abort before replacement if it cannot close within 60 seconds. Older builds that still offer **Run update in Terminal** use that existing updater once to reach the in-app version. On copy, final signature check, launch or replacement-observation failure, both attempt to restore the previous app. The rollback copy is retired only after installed signature verification and observation of the same running replacement process from the installed bundle on two polls at least one second apart, within 30 seconds. An accepted open request alone does not commit the installation. Before restoring, they ask the replacement to quit, wait, then send TERM only to processes whose executable is verified inside that replacement bundle. This shutdown has a 10-second bound. If shutdown cannot be confirmed, they preserve the failed replacement at a reported recovery path and restore the old app; quit the remaining replacement process before reopening the restored app. A successful installation removes the temporary rollback copy and recognized older app backups in the same installation folder (`Imnota-backup-<timestamp>.app`, `Imnota Backup <version> <timestamp> <number>.app`, and managed Imnota bundles under `.imnota-backups.noindex`). Cleanup requires the Imnota bundle identifier; unrelated folders and project snapshots are preserved. Cleanup failures report a warning without undoing a successful installation. After an in-app failure following quit, a native dialog reports restoration status and recovery paths. A plain-text `update-result.txt` is retained beside recovery files in the reported `.imnota-update.*` staging folder. If shutdown of the failed replacement is unconfirmed, the old app is not automatically reopened. If restoration fails, preserve the reported old app before trying to reopen it. Terminal-mode updates continue to report failures in Terminal. Intel Macs are no longer supported. When a release is built only for Apple silicon, Imnota on an Intel Mac says so and offers no update; the installed app is unchanged and keeps working.

Recovery paths are relative to the verified physical installation folder. The
quick installer keeps the previous app at `.imnota-install.*/previous-Imnota.app`;
the macOS updater keeps it at `.imnota-backups.noindex/.rollback-<pid>.app`,
with separate `.imnota-update.*` staging. An unconfirmed replacement shutdown
preserves the failed app at `.imnota-install.*/failed-Imnota.app` or
`.imnota-update.*/failed-Imnota.app`, respectively. If moving it aside fails, it
remains at `Imnota.app` and the previous app stays at its reported rollback path.
Preserve these recovery files after interruption; restore the previous app before
removing a stale `.imnota-update.lock`, after confirming no installer is running.

Windows installers and Linux AppImage updates replace the app without creating a history of app backup folders. Native updates can retain download metadata and a reusable installer cache; these are separate from project backups. See the [installer audit](development.md#installer-and-updater-storage-audit) for paths and native verification limits. To return to an older release after a successful installation, download its installer and check [project migration compatibility](data-format.md).

## Start a project and collection

Choose a workspace folder, then create or open a project. Collections replace the older Subfolder and feedback-round terminology.

Generated names such as `Imnota / Collection 01` display as `Collection 01` when the project is directly inside the `Imnota` workspace. Breadcrumbs, Recent and the collection chooser use the same label. Stored names and the rename field remain unchanged. Custom names stay intact, and the prefix remains when shortening would duplicate another collection name, including an archived collection. A moved project with an old workspace prefix keeps that prefix until you rename the collection.

The sidebar holds Projects, your **Pinned** projects and the Recent quick list. Pin a project with the pin on any Recent row; pinned projects are the same as favourites. The Projects page filters between **All**, **Favourites** and **Archived**; the heart in the top bar marks a project as a favourite. Use **View all recent** beneath the quick list, or the keyboard shortcuts, to open the full Recent and Favourites pages. Archiving or restoring a collection updates the Recent list immediately; archived collections stay out of it until restored.

If a pin change to a closed project fails, Imnota shows an error even if you opened the project or navigated elsewhere while it was saving. The error gives a suggested next step without exposing private paths or system error details. It refreshes the project list to show the saved pin state; if that refresh also fails, the error tells you.

- A new project begins with an empty collection unless you choose a template.
- A new collection starts empty and becomes the active collection.
- Creating a newer collection archives the previous one. Archived collections remain available in the chooser and can be restored. Each row of the chooser carries a status icon (outlined while active, filled once archived) and its own rename and archive or restore buttons.
- Renaming a collection changes its visible name, not its internal identity or folder references.
- Imnota restores the last-opened collection when the project is reopened and selects its first screenshot.

Overall context is optional and applies to the active collection. Prompt 1 contains it in full; later prompts briefly point back to Prompt 1 instead of duplicating it.

Use the plus button beside **Projects** to create a project from the sidebar. Choose a predefined icon in the new-project dialog. **Edit project** on a project row changes its name, description and icon without renaming its folder.

Each project row ends with icon buttons for edit, duplicate, archive or restore, and delete. **Duplicate project** copies an active project, including its collections, screenshots, annotations, text and drawings, into a new folder named after it with “copy” added, then opens the copy. The copy has its own identity; the original is unchanged, and Undo, Recently deleted and other recovery history stay with the original. If copying fails, an error explains what happened; if Imnota cannot safely remove a partial copy, the error names the folder it left for you to inspect. To duplicate an archived project, restore it first. **Archive project** hides the project from the active library and ordinary search without deleting its files. Undo reverses the action. Select **Archived** to find separate groups for archived projects and archived collections inside active projects. Collection rows show their project name; open a row, then use **Restore** in the collection picker to make it active again. Collections inside an archived project remain covered by that project's row. **Delete project** asks for confirmation, then moves the whole project folder to the operating-system trash.

### Start from a template

The new-project dialog also has five optional templates: Bug report, UI review, Feature request, Design-to-code brief and Architecture handoff. Blank project is selected by default. A template creates ordered Markdown blocks that you can edit, reorder, duplicate or delete. Later changes to bundled templates do not rewrite existing projects.

## Navigate and search

The toolbar **Back** button returns to earlier app locations. Settings has its own category rail and a back arrow beside its title; that arrow returns to the prior location, including the project, collection and item you were viewing. **Forward** becomes available after going back; navigating somewhere new clears the forward history. Navigation saves pending work before leaving it.

Choose **Search** to find project and collection information, screenshot descriptions, annotation text, Markdown text blocks and drawing descriptions and text. Open the **All types** menu to narrow results to annotations, drawings or another type. Imnota applies this filter before the 50-result limit. Use the arrow keys in the search field to move between matches and Enter to open one. Results include context and open the matching item; annotation results reveal the matching mark on the canvas. Search reads local saved text, not text inside screenshot pixels. Archived projects have a separate search scope; when a search finds nothing, **Search the archive** (or **Search active projects**) repeats it in the other scope.

If a match has moved to another collection or its item no longer exists, use **Retry search** to refresh the results without losing your query. Search reports when its limits or unavailable files prevent complete results. Content files over 2 MB are skipped; each request also limits the number of projects, file operations and total bytes read. Project files remain unchanged by searching.

## Add items

The collection rail’s primary action is **Add screenshot**. The adjacent menu adds a pasted clipboard image, a drawing, or a Markdown text block.

Paste (Ctrl+V or **Paste from clipboard** in the Add menu), drop or import still appends screenshots in the order supplied by the operating system or file picker, makes the newest imported screenshot active and opens it for annotation.

## Add and organize screenshots

Each screenshot has:

- An editable title that initially uses the original filename.
- One optional Description field. It accepts directly typed basic Markdown and preserves line breaks.
- Low, Medium or High priority for the agent. Medium is the default. Priority is written to Markdown and never reorders screenshots.
- An eye/crossed-eye control for prompt export. An excluded screenshot stays selectable and editable.

Drag screenshot rows to change their order. Internal IDs remain stable; `Picture 1`, `Picture 2` and so on are assigned from the current order only when exporting.

Deleting a screenshot moves its source image, annotations and description to the operating-system trash. If system trash rejects the operation, Imnota can finish the deletion using its existing local recovery copies and shows a notice directing you to **Recently deleted**. This fallback also applies to drawings and text blocks. Undo and the same 30-day restore window remain available; the original trashed copy may remain in the system trash after Undo. This is different from crossing out a screenshot, which keeps it in place and records an exclusion in generated Markdown.

The fallback verifies the recovery copy and unchanged source before removing the source. Missing or damaged backups, changed or linked files, and a failed local removal stop deletion. Imnota restores the baseline where safe, or keeps the journal and reports incomplete recovery without overwriting an external edit. These checks do not lock out another application writing the workspace: a path can still change after the final check. Whole-project deletion still requires system trash and does not use this fallback.

## Restore a deleted item

Open **Recently deleted** below the collection rail's Add controls to see this project's deleted screenshots, drawings and text blocks from the last 30 days. Each row identifies the item, its collection and deletion time. **Restore** uses the same protected recovery as immediate Undo and puts the item back in its original collection. If a restore or list refresh fails, the dialog explains the error and lets you retry. Opening another project closes the dialog.

If Restore reports that a file was replaced but durability could not be confirmed, check the restored item and warning before continuing. Imnota confirms the restored metadata and content before adopting the snapshot and keeps the Undo journal for later recovery. If the project changes again or confirmation cannot read it, Restore keeps recovery files and pending edits and asks you to reload and compare. Unresolved workspace conflicts or monitoring failures block Restore and deletion Undo; unresolved conflicts also pause metadata saves and prompt preparation. Dismissing the notice only hides it; it does not resolve the conflict. A blocked Restore or deletion Undo shows the recovery banner again so you can reload; a later notification can also show it again.

Another successful operation may safely refresh the project and resolve the conflict, but keeps the durability warning and recovery guidance visible. This retained warning is a reminder, not an unresolved workspace change: by itself it does not block Restore, deletion Undo, metadata saves or prompt preparation. While the banner is visible, **Reload project** lets you compare the saved project and clear the warning; with unsaved edits, **Discard local edits & reload** explicitly discards those edits first. A failed reload retains the warning. Dismissal hides it; a successful explicit reload, switching projects, starting a new project session or closing the app clears it. Warning retention is in memory and does not survive an app restart. A member-file warning alone does not mean the entire item was restored. These checks do not guarantee survival across power loss or lock out another application writing the same workspace.

After 30 days, opening the project permanently expires eligible recovery copies. The boundary is an `expired-*` rename immediately before file removal; after that, the item is no longer offered for Undo even if disk cleanup fails. The system trash and separate backups have their own retention policies. Do not rely on Recently deleted as a backup.

Pending operations, unreadable or damaged journals, missing collections, conflicting paths and incomplete backups are preserved for investigation instead of being pruned. If cleanup fails after expiry begins, the remaining `expired-*` directory is retained for manual inspection and is not deleted again automatically. Project-open warnings and local diagnostics identify cleanup failures. Recovery data can therefore remain on disk longer than 30 days without appearing in the restore list.

Duplicating a project copies its current content but excludes its private transaction, deletion and session-recovery records, including quarantine and expired remnants. The original project's recovery data stays in the original folder.

## Capture an image

### Optional pending captures (unreleased)

On Windows and macOS, choose **Settings → Features → Quick capture cards** and select the left or right corner to keep captures in a small floating window. The default is **Off**, which keeps the existing save-to-collection workflow. With quick access enabled, the overlay offers **Keep capture**; **Annotate** opens that capture in the compact editor. Repeat last area also creates a pending capture. Capturing does not add anything to a project.

Each card offers **Copy image**, **Annotate**, **Drag PNG**, an explicit collection choice, **Add**, and **Discard**. Apply in the editor updates that card's image; Add saves its original image and editable annotations to the chosen active collection. Other pending cards stay unchanged. Copy and drag use the applied image, including crops and redaction. If drag fails, use Copy or Add. Acceptance by another application's drop target depends on that application.

If the destination project is already open, Add shows a notice with **Reload project** so you can review the saved capture. Unsaved work stays in memory; resolve it before reloading. The notice does not replace your current edits automatically.

Focus a card and press Enter to copy, E to annotate, or Escape to hide the window. Hide and closing the floating window keep its cards. Reopen them with **Pending captures** in the tray/menu-bar menu or **Show pending captures** in Features. New cards appear without taking focus; reopen or choose Annotate to work with them.

Quick access holds at most three captures and 200 MB of encoded original/applied PNG data, with a 100 MB limit per PNG. A full queue refuses another capture and keeps existing cards. Add failures keep the card for retry at the same destination, so an uncertain save cannot create another item in a different collection. Discard removes only the selected pending card; it does not remove an already saved project item.

Pending cards live in memory for this running session. They do not survive a crash or restart. Quitting with pending cards asks whether to keep working or discard them and quit. Turning quick access off does not discard pending cards. Drag prepares a private local PNG that can remain after Add or Discard so the receiving application can finish reading it. These drag files have a 500 MB session limit; recognized files older than seven days are cleaned on later use. No account, upload, or cloud service is involved. Linux screen capture remains unavailable.

An update restart waits until you Add or Discard pending captures. The cards stay usable and the downloaded update remains ready to retry. Source info follows the setting at capture time: Add retains already recorded metadata, and captures taken while recording was off do not gain source info later.

### Capture controls

Screen capture is always available on Windows and macOS; there is no setting to turn it off. Linux remains Import or Paste. The active shortcut is shown in **Settings → Shortcuts** (default `Ctrl+Shift+5`, `⌃⇧5` on macOS — Control, not Command). With a project open, use **Take screenshot** in the collection rail's Add menu (on Windows, **Add screenshot** captures directly), or that shortcut. Windows and macOS also register the shortcut in the background, including when Imnota is unfocused or minimized. To stop that, clear the shortcut. The background shortcut is not registered on Linux, when the shortcut is cleared, or when the operating system already owns the combination (for example an explicitly saved `⌘⇧5` on macOS). If another app has already taken the keys, Settings says the background shortcut is not active; the focused-window shortcut still works. The Add menu requires a current collection. The shortcut can start without one: it keeps the PNG in memory, restores the last-used current collection when that collection is still valid, and otherwise brings Imnota forward and asks where to save it; Cancel discards the capture. The menu item and the shortcut explain why capture is unavailable instead of doing nothing. The Add menu keeps working when no shortcut is set. To change a shortcut, click its recorder, wait for “Press keys…”, then press the combination; the saved keys appear in the button. Combinations other apps commonly use, such as `Ctrl+Shift+S` on Windows, are explained and need a second press to confirm. Each row also offers Reset to default and Clear, which register or unregister the background shortcut. Existing custom bindings are preserved; on macOS, Reset to default selects `⌃⇧5` if an older `⌘⇧5` binding was saved explicitly. On Windows and macOS, capture opens the area overlay directly across all connected displays. There is no monitor chooser. Drag on any screen or across screen boundaries to select the area. Each overlay keeps its captured still on screen, so hover menus and dropdowns stay visible while you select. If a display cannot be captured or the layout changes during capture, Imnota stops with an error instead of silently omitting a screen.

For a delayed capture, pick **3s** or **5s** beside **Take screenshot** in the Add menu, then choose Take screenshot; **Now** returns to immediate capture. In the capture toolbar, **3s** or **5s** closes the current still and captures again after the countdown. Imnota hides first, then waits so hover menus and tooltips can appear, then opens the area overlay. Press Escape or Cancel during that countdown to abort; no overlay opens and no file is created. The shortcut still captures immediately.

The overlay defaults to Area. Drag a rectangle, choose Window and click a window if Imnota can identify one (on macOS a small bundled helper reads the titles and positions of on-screen windows; it never reads their pixels), or choose Display to capture that whole screen including the taskbar or dock. Then choose **Save to collection**, **Annotate** (save and open the canvas with the last drawing tool), **Copy image** (image-only clipboard; the overlay stays open so you can still save or discard), **Retake**, or **Cancel**. Cancel and overlay close create no files. Each saved mode adds one PNG to the active collection through the same capture save path. When the operating system makes its pixels available, a chosen window is saved or copied from those pixels, even where other windows cover it: macOS uses the system `screencapture` tool under Imnota's Screen Recording permission, and Windows uses its window capture, which can take a few seconds. If that is not possible, the outlined area of the frozen screen is used instead. Window capture is best-effort: if the operating system cannot identify windows, the overlay explains this and Area stays available. It does not silently capture the whole display instead.

### Source info

Record source info is **off by default**; turn it on under Settings → Features. While **Settings → Features → Record source info** is on, each new capture or import stores where it came from with the screenshot, and Copy Bundle writes it under the picture's heading as a `Source:` list. The record is stored in `project.json` and nowhere else. Imnota does not send it anywhere; it leaves the device only inside an export or hosted link that you share yourself. Edit any field or choose **Remove source info** in the inspector's **Source** section. Turning the setting off stops recording for new screenshots and leaves source info out of exports; existing records stay in the project until you remove them.

What is recorded depends on the platform and capture mode:

| Field        | Windows                                                                                                        | macOS                                         | Linux                      |
| ------------ | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------- |
| Time         | Capture and import                                                                                             | Capture and import                            | Import and paste           |
| Window title | Window mode                                                                                                    | Window mode                                   | Not available (no capture) |
| App          | Inferred from well-known title suffixes such as ` - Google Chrome` or ` - Visual Studio Code`; otherwise blank | Owning app reported by the window list helper | Not available              |
| Display      | `Display N of M` when several displays are connected                                                           | Same                                          | Not available              |
| URL          | Never read automatically; type it in the inspector                                                             | Same                                          | Same                       |

Area and Display captures do not pick a window, so they record only the time and display. Imports and pastes record only the time. Reading a browser's URL would need accessibility or automation permissions that Imnota does not request. Window titles can contain private details such as document names or email subjects, so review them before you share an export.

While Imnota is running, a tray icon (Windows and Linux) or menu-bar extra (macOS) offers Capture area, Capture window (Windows and macOS), Capture display, and Open Imnota. Those actions share capture enablement with the toolbar. Closing or hiding the main window does not unregister the capture shortcut while the tray is still running.

Repeat last area recaptures the same rectangle as the last successful area in this session, including areas spanning screens. Use Repeat last captured area (default `Ctrl+Shift+6`, `⌘⇧6` on macOS) while Imnota is focused, or Last area in the capture overlay. If this session has no successful area yet, Imnota explains that and does not start a capture. If the display layout has changed, capture a new area first; Imnota does not move or clip the remembered rectangle onto a different screen. Window and full-display captures do not replace the remembered area.

Capture is always available on Windows and macOS; Linux stays Import or Paste. It captures one area, window or display, with no video or GIF conversion. macOS requires Screen Recording permission. Because Imnota is not yet signed with an Apple Developer ID, macOS drops that permission after each update while System Settings still shows Imnota as allowed. When capture reports the missing permission, choose **Fix permission**: Imnota resets its own entry and opens **Screen & System Audio Recording**. Turn Imnota on, then choose **Restart Imnota**. If capture is unavailable or permission is denied, use the operating system's screenshot tool and Import or Paste. Linux capture is disabled. Retina and mixed-DPI setups still need platform verification.

## Add text blocks and drawings

Text blocks contain Markdown and can be edited or previewed. Drawings use the embedded Excalidraw editor and save an editable local JSON source together with a rendered PNG used by exports. A drawing also has an optional Description that is written into prompt Markdown under that drawing. Both item types can be reordered with screenshots, included or excluded, duplicated, deleted with Undo and autosaved.

Imnota periodically saves active screenshot edits and Markdown text blocks during continuous editing. After an interruption, reopening loads the last completed save. If a save fails, the editor keeps the open draft for retry.

The mixed collection order is authoritative for Markdown and visual export. Text blocks do not create image assets; included screenshots and drawings do. The current drawing editor intentionally supports a focused toolset. Full `.excalidraw` import/export compatibility is planned separately.

## Annotate

Select / Move is the default tool. Drag empty screenshot space to pan; drag an annotation to move only that annotation. The primary toolbar contains Select / Move, Text, Arrow, Rectangle, Highlight and Note / Step. More tools holds Redact (an opaque mask for secrets), Crop, Freehand and Ellipse; tooltips show each tool's purpose and shortcut. To delete an annotation, select it and press Delete or use **Delete annotation** in the inspector. Line, Rounded rectangle, Callout and Pixelation marks in older projects still display and stay editable, but new ones cannot be created.

Hold Shift while drawing a new geometric annotation to make boxes square, ellipses circular, or arrows snap to horizontal, vertical or 45-degree directions. Crop and Freehand remain unconstrained. Tab into the annotation canvas, then use Tab or Shift+Tab to select annotations in stacking order. Moving past either end releases focus; Escape clears selection. A newly drawn mark stays selected for immediate keyboard editing, including when it is drawn over another mark. A cancelled drawing gesture saves no new mark. With the canvas focused, arrow keys move the selected annotation by one image pixel, or ten with Shift. A continuous burst of nudges forms one Undo step; another edit, selection change or a pause of more than one second starts a new step. Text fields and crop controls retain their keyboard behavior. A new text note becomes one Undo step when committed; cancelling it leaves no empty note. After panning or zooming, resizing the window or panels preserves the zoom and centred image point. Fit returns to automatic fitting on resize.

Double-click the screenshot to create a text box and type immediately. Enter confirms, Shift+Enter inserts a line, and Escape cancels. After confirmation, Imnota returns to Select / Move with the note selected. Text notes are numbered within their screenshot, such as `Picture 2 / Note 1`. Visual marks such as arrows, boxes and steps also appear under `Picture N / Marks` with kind, id and position as percentages of the source image. Crop stays an image operation. Blur and pixelate marks are listed only as a count, such as `- 2 redacted regions`, with no ids, positions or sizes, so Markdown does not outline secrets.

The application selects semantic annotation colors for the active theme; a compact palette allows overrides. This affects the live canvas. Prompt PNG rendering separately corrects contrast for a white export background without modifying the source screenshot or saved annotation intent.

## Copy prompt bundles

### Compare two screenshots

Choose **Compare screenshots** beside the Collection heading to pair two screenshots in the active collection. Use **Current / Expected** to explain an intended result, or **Before / After** to review a change. Each collection can keep one optional pair. **Save comparison** saves the relationship; **Done** closes the preview. Screenshots keep their existing order, descriptions and independent annotations.

The viewer uses the same annotated, cropped and redacted rendering as prompt export. Equal rendered dimensions allow linked zoom and scrolling. Different dimensions are shown explicitly and use independent views; Imnota does not stretch or automatically align them. Zoom sliders and focused image regions support keyboard operation. Narrow windows stack the views.

Saved comparison roles appear in prompt Markdown and PNG labels, including split bundles. Excluding a screenshot still excludes its pixels from export. A deleted counterpart is shown as unavailable; Undo or Recently deleted can restore its original relationship. Choose another screenshot or **Remove comparison** to change it. Removing a comparison preserves the screenshots. A failed save keeps your selections and reports a retry route.

### Create a bundle

Choose **Copy Bundle** in the active collection's toolbar to open the sharing dialog, then choose the bundle to copy. The summary counts included screenshots, drawings and text blocks across all bundles. It counts excluded items once for the whole collection. Each copy action applies to one bundle. Each card shows a preview, a **Bundle 1**, **Bundle 2**, etc. heading, and one line with its pictures, counts, dimensions and estimated size. The card's menu holds the single-format copies; **Copy Markdown only**, **Copy image only**, **Open files** and **Copy file paths** also appear inline when a bundle is file-only or a copy reported a problem. Select a card's preview to inspect the full-resolution image; it opens at **Fit width**, and **Fit image** or **Actual size** change the scale. While bundles are prepared or copied, a light travels along the top of the dialog and around the bundle in progress; a finished copy gets a brief green ring. Problems hold still: a red outline marks a failed bundle and an amber outline a file-only or warned one. With reduced motion turned on in your system settings, the colours stay and the movement stops.

Copying a prompt creates a fresh timestamped export from the latest saved state. Only the current collection is included. Each bundle contains a matching `.png` and `.md` file:

```text
Collection 02 - 260907-184205 - 01.png
Collection 02 - 260907-184205 - 01.md
```

Prompt PNGs use a white background, full-width labelled screenshots, expanded bounds for annotations outside the source image and a safety margin. Imnota chooses split points automatically when dimensions, pixel count, memory, clipboard safety or text readability require more than one bundle. Original Picture numbers are preserved across split bundles.

An excluded screenshot is omitted from every prompt PNG but noted in Markdown, for example:

```md
Picture 3 was intentionally excluded from this prompt bundle.
```

A screenshot needs neither a description nor an annotation. Its minimal Markdown still includes its title, Picture number, priority and source pixel width × height.

When **Settings → Features → Include recognised text in Markdown** is enabled, Copy Bundle also runs on-device OCR and appends a `### Visible text` section when text is found. This beta feature is off by default. Recognition stays on this device; it is not written into descriptions or `project.json`. A crop is honoured so only the exported region is read. Screenshots with blur or pixelate marks omit Visible text so redacted pixels are not transcribed. OCR failure never blocks Copy Bundle. Windows uses the system OCR engine (`Windows.Media.Ocr`), downscales captures that exceed that engine’s size limit, and bounds each recognition so Copy Bundle is not blocked for long. Encoded screenshots larger than 20 MB skip Visible text. Linux and other platforms skip OCR without sending screenshot pixels.

When a screenshot has visual annotations, Markdown lists them under `### Picture N / Marks` so arrows, boxes and steps are available as geometry, not only in the PNG. Text and callout notes remain under `### Picture N / Note N`. Crop is applied to the image rather than listed, and blur or pixelate marks appear only as a count of redacted regions:

```md
### Picture 2 / Marks

- arrow `a1` from 12.0%,40.0% to 71.5%,41.2%
- rectangle `r4` at 68.0%,38.0% 18.0%×10.0%
- step `s2` number 1 at 70.0%,40.0%
```

On Windows the green primary button is **Copy files** by default (the generated `.md` and `.png` as two files). Change it to **Rich copy** or **Files + rich copy** from the copy menu beside the button. On macOS the primary button is also **Copy files** by default: it puts the `.md` and `.png` on the clipboard as two files. The macOS menu also offers **Files + text**, which adds plain Markdown to those files; it does not add clipboard HTML or a separate image format. Whether a receiving app accepts both files remains unverified for T3 Code. Its composer may take the image path and omit the text, so use **Copy Markdown only** and then **Copy image only** when both are needed there. **Rich copy** writes Markdown, HTML and a prompt PNG to the clipboard in one operation, then reads the clipboard back and names the formats the operating system actually kept. The card says **Markdown + image prepared** only when both text and image are confirmed. If a format is missing, the card names it and points to **Copy Markdown only**, **Copy image only** or **Open files**. Windows in particular may keep only one format. Imnota cannot promise that both formats will arrive in the receiving app; some apps paste only text or only the image even when both are present on the clipboard. Use **Copy Markdown only**, **Copy image only**, **Open files**, **Copy file paths** or **Open export folder** when a target accepts only one format. Text-only bundles copy Markdown without an image. The button turns gray after copying and remains available to copy again.

**Copy for terminal** (in the card's menu) is for coding agents that run in a terminal, such as Claude Code, Codex or Copilot CLI, where pasting an image often fails (Windows Terminal, WSL, SSH). It copies plain text: two or three summary lines (collection, bundle position, picture titles), then the absolute path of the saved `.md` and `.png`, each on its own line and quoted, because export names contain spaces. Windows paths use double quotes and keep their backslashes; macOS and Linux paths use single quotes. On Windows, **Copy for terminal (WSL paths)** gives `/mnt/c/...` paths for an agent running inside WSL; a bundle on a network share that WSL cannot open is refused rather than copied with a broken path. Terminal control characters are removed from summary titles; paths with controls are refused rather than changed. Paste this handoff into the agent's input, not a shell command prompt. A missing trailing newline does not prevent a shell from executing multiline text. The WSL variant assumes the default `/mnt/<drive>` mount layout and that the agent runs in the distribution containing any WSL share path. Over SSH the paths name files on the machine running Imnota, so the remote agent can only open them if it shares that filesystem; otherwise use local agent access or copy the files across.

Markdown copy works without generating an image first. If Imnota detects a changed screenshot while preparing a bundle, it stops the export. Review the latest screenshot and its annotations, save, then try again. Reopening Share bundles after a copy shows **Loading saved bundles** while checking the saved content, then restores the existing cards without generation progress when the collection is unchanged. Repeating **Rich copy** or a file copy variant shows **Copying** and reuses the generated files, including after retrying a failed clipboard copy. A changed collection creates fresh files before the primary copy. **Prepare fresh files** always generates a new export. Copying file paths does not place file attachments on the clipboard. If the source changes after preparation, prepare fresh files before using a single-format fallback. Imnota reports what the clipboard held after the write, not whether another app accepted it.

## Local agent access

Off by default. The beta **Settings → Features → MCP access** toggle lets any MCP-capable coding agent read prepared prompt bundles from the selected workspace without a clipboard paste. Imnota starts no listener until the toggle is on, and the listener binds only to `127.0.0.1` (or a spawned `--mcp` stdio process). There is no public HTTP server, account, or hosted model call.

Agents can list projects, read collection items, search saved text, and load the latest export. They cannot run Copy Bundle for you: if no export exists, the tool returns `bundle not prepared`. Recovery journals, backups, and hosted-share secrets are not exposed.

The setup diagram shows saved bundles flowing to your agent; it is an explanation, not a live connection indicator. Copy actions announce success or an error; if copying fails, retry or select and copy the displayed text.

Choose **Copy prompt** in Settings and paste it into your agent (if the clipboard is unavailable, the button reads **Copy failed** and you can select the prompt text instead); the prompt carries the server address, the stdio alternative, the tool list, and the instruction for the agent to write its own MCP configuration. A configuration reference with generic `mcpServers` entries sits below it. Optional skill and rule files live in the repository (`docs/claude-code-imnota-skill.md`, `docs/cursor-imnota-rule.md`); Imnota does not write agent configuration. See [Local agent access](agent-access.md).

## Hand off an exact saved export to an agent

After copying a bundle or choosing **Copy options → Prepare fresh files**, choose **Send saved bundle to agent** on its saved card. Review the collection, included picture numbers and text count. **Copy agent instruction** identifies that exact saved export for a configured local agent. When access is off, the dialog points to **Settings → Features** for setup.

The review reports whether the saved collection matched when checked, changed afterward, or could not be compared. **Last saved handoff** retains the last saved receipt during this app session. **Open saved files** opens those original files even after collection edits; it does not silently create a newer export. Missing files or grants report their unavailable state. See [local agent access](agent-access.md#send-an-exact-saved-bundle) for setup, receipt lifetime and identity limits.

## Share a hosted link

Choose **Share online**, check the bundle, and optionally enter your name. Imnota remembers the name on this device; you can edit or clear it in **Settings → Sharing**. New links expire after **1 day** by default; 7, 14 and 30 days are also available. Every new desktop share includes a downloadable ZIP. Turn on **I understand** to confirm that everyone with the link can open the bundle. This acknowledgement resets for each share.

Before upload, Imnota checks the finalized files and shows the text allowance used (including the combined document and bundle-card copies) and decoded upload size. Exports over the service limits are split into separate links. Create the first link, save or copy it, then choose **Prepare next link** and confirm each remaining part. Share all links in order. Completed links remain in history if a later upload fails; retry keeps the same request to avoid duplicate shares. Each part has its own expiry and revoke action. A manually entered pairing code is cleared after each successful part.

Long Markdown is split at line boundaries where possible, or between Unicode characters for a long line. All text is retained; formatting such as a code block may span parts. The image stays with the first fragment. Each link stays within the default 1 MiB text allowance, 20 bundles, 10 MiB per PNG and 25 MiB total upload, plus image pixel limits. A single oversized PNG cannot be split here: use **Open files** to send it directly. Local planning is capped at 128 MiB; larger exports need smaller collections. Server rate limits or custom lower limits can still reject a part; earlier links remain available.

Choose **Create link**. Imnota handles pairing and returns a link to copy or open. **Pairing code**, beside Back and Create link, opens the manual fallback when needed. Local copy and export remain available offline. **Open files** prepares the export if needed before opening it, without changing the clipboard.

The shared page is titled with the collection name and shows your name when supplied, for example, “Dylan shared this prompt bundle with you,” and how long the link remains available. Each bundle appears as its own card with the image beside the exact prompt text that will be copied. Use **Copy bundle** on a card, then paste into the coding agent; with several bundles, copy and paste them in order. Copied cards stay marked. The arrow beside each copy button offers **Copy Markdown only**, **Copy image only** and downloads for that bundle; **Download all (ZIP)** and **Download Markdown** at the top cover the whole share. Selecting an image opens it at full size. Older shares without bundle metadata show the complete prompt text once, and every copy includes it. Downloads remain available if clipboard access fails.

Open **Settings → Sharing** to copy, open or revoke links created on this device, even when no bundle is open. You can also use **Revoke link** on the share result or in **Your shared links**. Revocation cannot remove copies someone already saved. **Retry recovery** checks uploads interrupted by a network failure. **Dismiss** remembers the specific warning across dialog reopening and app restarts without deleting history or recovery information. A different failure or a new failed upload can still show a warning.

Editable drawing sources, original project folders, local paths and recovery journals are not uploaded. Inspect the generated content itself before sharing: annotations, screenshot pixels and Markdown can contain sensitive information even when project metadata is excluded. The hosting provider may retain access logs; see the [service privacy and operations notes](../share-service/docs/hostinger-deployment.md).

## Manage the sharing site

The site owner can sign in at [app.imnota.xyz/owner](https://app.imnota.xyz/owner) with the private owner access key. The dashboard lists hosted shares, filters active/expired/revoked links, and lets the owner revoke access. It is not a public account system.

Usage counts start when this feature is deployed. They count successful page loads and Markdown, PNG and ZIP requests, not unique people. PNGs can load automatically when a page opens, and copying can request files too. No visitor IP addresses or browser identifiers are stored by these counters. Entries and counts disappear when the share is removed by the existing expiry/revocation cleanup policy.

## Local backup and version history

Open Settings > Backups & history. Select a project and choose Create snapshot to save its metadata, original screenshots, annotations, descriptions, Markdown and drawing files. Generated exports and recovery caches are excluded.

Automatic history is off by default. When enabled, it creates snapshots before project-format migrations and whole-project deletion, not after every edit. Use Create snapshot to keep a particular version.

The default location is `.imnota-backups` inside the workspace, outside individual projects. Change location selects a different parent folder without moving existing snapshots. Choose a separate drive for protection against failure of the project drive. Default retention is 20 snapshots per project and a maximum age of 90 days. Cleanup runs after snapshot creation and leaves invalid or unregistered snapshots untouched.

Select a snapshot to validate its files and inspect its date, reason, size and schema. Restore as new project leaves the original untouched. Export archive saves a ZIP containing the manifest and a `data/` folder; after extraction, `data/` is the project folder. Archive export is capped at 256 MiB of snapshot content. Copy larger snapshots as folders.

Restore in place asks for confirmation and creates a safety snapshot first. Imnota also retains the complete pre-restore folder, including extra files, and displays its recovery path. Retention does not remove these rollback folders. Reopening the workspace attempts recovery of an interrupted restore and preserves ambiguous recovery files. If restoration succeeds but opening fails, use Retry opening project instead of repeating the restore.

## Appearance, settings and onboarding

Appearance follows the operating-system theme by default. Settings also provides Light, Dark and curated color presets. The **Glass surfaces** switch lets a backdrop show through panels. Glass is cosmetic, respects reduced-transparency preferences and falls back to solid surfaces when transparency is unavailable or reduced.

One background image and opacity apply to both Light and Dark themes. Profiles that used separate theme backgrounds keep their Dark background (or Light, if Dark had none). Reading surfaces keep a protective light or dark background over wallpaper; **Solid** removes transparency. These preferences do not change the white background of exported bundles. Settings categories scroll with the page.

Onboarding appears only for a genuinely new local application profile. It uses an isolated demo project, never the real workspace, and walks through adding a screenshot, annotating it, adding Markdown, and copying the prompt bundle through the same native copy path as Copy Bundle. The guide reports the formats the clipboard actually kept; after the first copy attempt it shows the fallbacks (**Copy Markdown only**, **Copy image only**, **Open files**, **Copy file paths**, **Open export folder**), highlighted when a format is missing. On Windows the dropdown attached to the copy button chooses the saved copy format. It does not write files into the workspace. Skip remains available. Completion is stored with local application settings rather than project files, so normal updates do not show it again. Replay it at any time from Settings.

Keyboard shortcuts are configurable in Settings with Windows/macOS-aware defaults, conflict explanations and Reset to defaults. Mouse controls remain available for the complete workflow.

Back and Forward use `Alt+Left` and `Alt+Right`. Open Settings with `Ctrl+,` (`⌘,` on macOS). More tools use `M` for Redact, `C` for Crop, `P` for Freehand and `O` for Ellipse. Canvas zoom uses `=` and `-`; the native window zoom combinations remain reserved. Duplicate the current collection item with `Ctrl+D` (`⌘D`), or delete it with `Ctrl+Delete` (`⌘Backspace`), using the same confirmation preference and Undo as its delete button. Plain Delete (Backspace on macOS) removes only the selected annotation. Focus a collection rail item and use `Alt+Up/Down` to reorder it; these bindings are also configurable. Hints show the current bindings. Typing fields, dialogs and the drawing editor keep their own keyboard handling. Existing saved bindings take precedence over new defaults; a colliding default remains unset until you choose another key.

## Updates

A compact update control stays beside **About** in the workspace navigation. When navigation is hidden, it sits in the top bar beside Show navigation / Back. It is always available: refresh when you are on the latest version or have not checked yet, a disabled progress state while checking or downloading, download when an update is ready, restart/install after the file is downloaded, and retry after a failure. Hover the control for the current status and, when a release is available, its notes. Nothing downloads or installs until you choose that action.

Installed builds also check the selected channel (Stable or Nightly) shortly after Imnota starts and about once an hour while it stays open. Those background checks are discovery only. They stay quiet while discovery is offline; a manual check reports the failure. If preparing a discovered update fails, Imnota clears the download action and shows a retry message. Switch channels and check again in Settings → Updates & about → App updates. Nightly is labeled as a preview. Checking contacts GitHub for release information only; your project files stay local.

After you start a newer installed version, **What’s new** appears once for that version with a short summary and screenshots when they are bundled. Nightly notes are labeled as preview. Choose **Try it now** to open a related setting or the onboarding guide, or **Later** / dismiss to keep working. Missing screenshots do not block startup. Imnota stores that you have seen this version in local application settings, not in project files, and will not show it again until a newer version is installed. Open **Settings → What’s new** to read the illustrated highlights again or replay the dialog. Highlights follow the installed build’s version and channel; selecting a different update channel does not change them. Update controls remain in **Settings → Updates & about**.

### Export options

On Windows, Settings > Sharing sets the primary copy action; the copy menu in the prompt dialog changes the same setting. Settings > Features controls whether recognised text is added to Markdown. Both are stored on this device, not in project files. Saved export presets were removed in favour of these two direct settings.
