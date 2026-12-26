# Architecture

Imnota is a local-first Electron desktop application with a narrow, typed security boundary. The renderer never receives direct Node.js or unrestricted filesystem access.

## Runtime layers

- `electron/` owns windows, dialogs, clipboard operations, filesystem validation, OS trash, project migration, exports and update checks.
- `electron/preload.cts` exposes the typed `window.imnota` bridge with context isolation enabled.
- `src/renderer/` owns the React shell, collection rail, screenshot inspector, Konva canvas, sharing UI, settings and onboarding.
- `src/shared/` owns versioned domain types, validation and pure Markdown/export helpers used by both processes and tests.
- `share-service/` is an optional, separately deployed HTTP service for finalized artifacts. It has no access to the local project workspace.

Every main-process operation resolves paths from the selected workspace and rejects traversal and link-based escapes. Imported project data is untrusted even though it is local.

## Domain boundaries

Projects contain ordered collections. Collection IDs and screenshot IDs are immutable; editable names and export-time Picture numbers are presentation concerns. A screenshot has one Markdown-capable description, one Low/Medium/High priority, an include-in-export flag and independently persisted annotations.

Schema 4 also stores drawing and Markdown records in `contentItems`. `orderedCollectionItems` combines them with screenshots into one deterministic order. Native content persistence treats drawing JSON and Markdown as editable sources, with a rendered PNG for drawing exports; see the [mixed-content contract](mixed-content-model.md).

Collection creation, archive/restore rules and ordering belong behind one collection update boundary. Screenshot persistence, recovery and external-change detection belong behind a filesystem adapter rather than React components. This keeps a future asynchronous sync adapter possible without introducing cloud behavior now.

Renderer responsibilities should remain separated into application/bootstrap, collections, screenshots, canvas, inspector, prompt export and settings modules. Keyboard shortcuts and autosave are dedicated hooks. Save, export, migration and external-change conflicts use typed, actionable errors. These boundaries are about maintainability; they are not a network service or plugin API.

## Persistence and recovery

`project.json` stores versioned metadata while original screenshots, annotation JSON and description Markdown remain ordinary files. Individual writes flush a temporary sibling with file fsync before rename. On macOS/Linux, supported directory fsync also persists the replacement and any newly created containing directories. Windows flushes file bytes but Node does not provide the same directory-sync guarantee; abrupt power loss can still lose a recent rename. Unsupported POSIX directory sync is best-effort; permission and I/O failures surface. A post-rename failure is a `CommittedWriteError` identifying the replaced file and original errno; it does not mean a multi-file operation committed. Application writes publish self-write revisions and invalidate searches before propagating that warning. Settings memory, workspace authorization/index invalidation, global shortcuts, update channel and local MCP listener state follow committed settings even when directory sync rejects. The IPC call still reports the durability warning; Settings reads back current values without automatically retrying. Diagnostics distinguish `committed-durability-unconfirmed` from pre-commit `failed`. Transaction recovery compares live metadata with its own commit point; intermediate file commits still permit baseline repair, while a committed project returns its current snapshot with a warning. Multi-file screenshot saves keep before/after recovery data in `.imnota-transactions`, validate their baseline, and write changed project metadata last as the commit point. Recovery data is local to the project.

Project file watching is debounced. Safe external changes can be reloaded; unsaved local changes require confirmation. If concurrent edits cannot be reconciled, Imnota preserves a same-collection Copy conflict, marks it visibly and excludes it from prompt export by default.

Deleting an individual screenshot sends its source, annotations and description to the operating-system trash. Imnota retains its own recovery snapshot for Undo; it does not depend on a portable OS-trash restore API. Undo can therefore leave the original trashed copy in the system trash. Recovery journals must remain available until their operation has safely completed or been resolved. Discovery moves missing or non-JSON manifests and all their remaining files into a `damaged-*` directory beside the original journal. It does not delete those files or infer rollback from a broken manifest. Project-open warnings identify the preserved location; journals found during a save also produce a local diagnostic entry. Valid manifests continue through recovery. Readable but invalid schemas, unsafe paths/links, integrity failures and I/O errors still fail closed. Ordinary stray files are left alone, while a journal-token path of the wrong type is rejected. Quarantine is manual-recovery material, never automatic expiry material.

Interactive launches take Electron's profile-scoped single-instance lock before startup writes. A second launch requests that the existing window be raised and exits. The historical Windows refusal/handoff probe did not establish window focus or isolation across two profiles. `--mcp` processes and isolated smoke profiles do not take this lock. MCP tools only read workspace data, but the stdio process records a pid-scoped startup diagnostic and may prune inactive diagnostic logs; it is not a write-free process. It returns before the interactive window, recovery and loopback listener start. The lock prevents ordinary duplicate launches within a profile; it is not a cross-profile, cross-machine or filesystem lock.

Failed content-save journals are not hidden merely because their metadata baseline is stale. A same-process save for the same original Markdown or drawing item can preserve its witnessed predecessor after a replacement candidate is staged and validated. The predecessor moves intact into a `superseded-*` directory beside the active journals; the new candidate remains recoverable if transfer or commit stops. Unrelated saves and restarted services cannot infer this ownership. Changed, linked or unverifiable material remains under the existing recovery rules. See [the data format](data-format.md#superseded-failed-saves) for bounds, failure behavior and the concurrent-rename limitation.

## Prompt export

Export is scoped to the current collection. The renderer captures one immutable prompt input snapshot, including the saved content revisions and export preferences, before planning. A versioned in-memory fingerprint identifies that exact input when deciding whether finalized files can be reused. Snapshot capture is separate from the renderer pipeline that plans, renders, settles actual encoded-size splits and validates source revisions. The main process writes a fresh timestamped `.png` + `.md` set into that collection's `exports` directory.

A visible, saved collection can prepare bounded PNGs in memory during idle time. Opening Bundles can start preparation sooner. Copy validates the saved input and can join that work. Closing cancels unfinished preparation and avoids scheduling another read for the same unchanged collection. Idle work never writes export files or uses the clipboard.

Prompt PNGs use a neutral white background and export-only contrast correction. Source screenshots and saved annotation colors are never rewritten. Excluded screenshots are absent from PNGs but retained as explicit Markdown exclusions with their original export-time Picture numbers.

The clipboard bridge can write Markdown and an image representation together. This confirms only that Imnota prepared clipboard formats. The receiving application decides which formats to accept, so separate text, image and file/folder fallbacks remain part of the product contract.

## Hosted sharing boundary

The renderer requests finalized prompt bundles by session and bundle identity. Opening sharing review reuses the current export only after checking the saved source fingerprint, complete bundle membership and readable grants. Missing files or changed inputs require a fresh local export; review alone never starts an upload. The main process reads and validates the committed artifacts, displays an exact manifest through the sharing flow, and uploads only after explicit confirmation and one-use browser pairing. Native transport validates origins and bounded responses, refuses redirects and preserves local recovery/history state for ambiguous network outcomes.

The service canonicalizes bounded PNGs, sanitizes Markdown, stores artifacts outside the public web root and serves them through expiring public tokens. Management credentials support revocation. Quotas, rate limits, idempotent receipts, cleanup and metadata backups belong to the service, not project persistence. There is no project sync or background content upload. See [service architecture and operations](../share-service/README.md).

## Local settings

Workspace-independent settings store panel collapse state, appearance, shortcuts and onboarding completion in the local application profile. They are not written into projects. The default appearance follows the operating system; optional presets and Glass remain cosmetic and must preserve accessibility fallbacks.

Imnota has no account, hosted AI call, cloud sync or background telemetry in this architecture.

## Local agent access

An optional MCP server can expose read-only workspace tools to a local editor. It is off by default. When enabled from Settings, the main process may listen on `127.0.0.1` or serve stdio after a `--mcp` spawn (on Windows through the bundled Node client relay described in the agent-access guide); it never binds a public address. The existing local interface has no authentication token and rejects foreign Host and browser Origin headers. Tools reuse the IPC project-path validators, discover collections and opaque saved-bundle ids, return bounded Markdown and PNG image blocks from already-prepared exports, and omit recovery journals, backup archives, and hosted-share secrets. Read requests never generate artifacts or migrate projects. See [Local agent access](agent-access.md) for arguments, readiness semantics and limits.
