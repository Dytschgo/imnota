# Data format

The on-disk format is local, portable and versioned. Schema 4 uses collections containing screenshots, Markdown text blocks and drawings. Screenshot-only projects can remain schema 3; adding the first text block or drawing upgrades them without changing screenshot identity or source filenames.

```text
project.json
collections/001-collection/screenshots/001-login-screen.png
collections/001-collection/annotations/001-login-screen.png.json
collections/001-collection/descriptions/001-login-screen.png.md
collections/001-collection/drawings/001-system-flow.json
collections/001-collection/drawings/001-system-flow.png
collections/001-collection/text/001-context.md
collections/001-collection/exports/Collection 01 - 260907-184205/
  Collection 01 - 260907-184205 - 01.png
  Collection 01 - 260907-184205 - 01.md
.imnota-recovery.json       # legacy: written only by older builds; restored or set aside on open
.imnota-transactions/      # interrupted multi-file save recovery
.imnota-undo/               # local deletion recovery snapshots and journals
```

`project.json` contains project identity and timestamps, ordered collections, screenshot records, schema-4 text/drawing records and local export preferences. A collection has an immutable ID, editable name, creation/update timestamps, archived state and optional Overall context. A new collection starts empty. Renaming it never changes its folder ID.

Project names and descriptions can be edited without changing the project ID or folder. The optional `icon` field stores a predefined icon key, with the default project icon used for older files. Archiving changes the project's status rather than moving or deleting its content. Metadata edits and archive/restore operations check the expected project revision before committing, so a stale window cannot silently overwrite newer metadata.

## Screenshot comparisons

Collections can optionally store `comparison: { kind, leftId, rightId }`, where `kind` is `current-expected` or `before-after` and the IDs identify distinct screenshots in that collection. Missing members remain referenced so deletion Undo can restore the relationship; views and exports report their absence instead of reading deleted pixels. Existing drawing/text or other-collection IDs are rejected as comparison members. Exclusion preserves the relationship without including excluded pixels. Comparison metadata uses the existing revision-checked project save and external-change conflict handling. No new sidecar or source-image write is involved.

Comparison is optional in schema 3 and 4. Existing projects require no migration. Older builds can discard this unfamiliar field when saving; use a project copy or snapshot when moving between builds. Original image and annotation content remains independent of the pair.

## Screenshot fields

- Immutable ID and collection ID.
- Editable title and immutable original filename.
- One Markdown description, also persisted in its description sidecar.
- Low, Medium or High priority; Medium is the default.
- `includeInExport` and a manually sortable `position`.
- Creation/update timestamps, stored filename, dimensions and relative annotation/description paths.
- An optional conflict marker for externally conflicting copies.
- An optional `source` object recorded at capture or import while **Record source info** is on: `via` (`capture` or `import`), `capturedAt` (ISO 8601), and optional `app`, `windowTitle`, `url` (http or https only) and `display` (for example `Display 2 of 3`). Text fields are at most 300 characters and the URL at most 2,000. A damaged `source` is dropped when the project is read instead of making the project unreadable. Older Imnota versions ignore the field and drop it if they save that project.

The record's `position` orders screenshots within its collection. Picture numbers are not stored identities: export derives them from the current order. Excluding or reordering a screenshot therefore never changes internal IDs.

Schema 4 adds a `contentItems` array for text and drawing records. The application combines it with the screenshot records and sorts all records by `position`, using creation time and ID as deterministic tie-breakers. This combined order is used by the collection rail and export code.

Text blocks reference a Markdown file under `collections/<collection>/text/`. Drawings reference an editable JSON source and rendered PNG under `collections/<collection>/drawings/`. Drawing JSON is authoritative for editing; the PNG is a derived export cache. Drawings also have an optional Markdown description stored on the drawing record and copied into prompt Markdown under the drawing heading. All three item types have stable IDs, export visibility and recoverable deletion.

Annotation JSON contains editable records in original-image coordinates. Canvas zoom does not alter them. Description sidecars preserve Markdown and line breaks. Missing descriptions are valid.

## Prompt exports

Exports live only under the active collection. The first combined copy creates a timestamped set. Repeated copies reuse it while the saved input and files still match. Preparing fresh files creates another set and preserves earlier exports. The sanitized collection name, local `YYMMDD-HHmmss` timestamp and final bundle number (at least two digits) form each matching PNG/Markdown filename. Names are shortened when necessary to stay within the Windows-compatible path budget; an already excessive workspace path produces an actionable error.

Each set has its own timestamped directory. PNG/Markdown pairs are staged together and published after finalization. Cancellation keeps completed pairs and removes incomplete outputs. The optional ` - overview.md` file summarises the included entries across bundles. It lists excluded visuals by number and excluded text blocks by count. Older overviews may still contain excluded titles and descriptions.

New export sessions keep a matching ownership journal and timestamp reservation until publication. When starting another export in that collection, the app can remove abandoned staging only after verifying matching records, a stopped owner process, safe paths and no published destination. Foreign, legacy, linked or ambiguous files remain untouched. Existing leftovers without ownership metadata need manual inspection; a filename prefix alone is never permission to delete them. Recent finalized export access is bounded in memory; evicting an old access grant does not delete its published files.

Automatic splitting may produce several pairs. Original Picture numbers continue across pairs. Excluded screenshots stay in project data, do not appear in PNGs and are explicitly recorded in generated Markdown. Prompt outputs are sharing artifacts, not editable project backups; back up the full project folder to retain sources, annotations, descriptions, recovery data and exclusions.

## Superseded failed saves

A failed Markdown or drawing save keeps its active transaction candidate. When the same original item is saved again in the same main-process session, Imnota first stages and validates the replacement. It can then move the witnessed earlier journal intact to `.imnota-transactions/superseded-txn-<id>-<id>/` before writing live candidate files. If an incompletely repaired own save already has the exact requested member bytes, the retry keeps the original item instead of creating a redundant conflict copy. Different requested or foreign bytes, and saves without the ownership witness, retain normal conflict-copy protection. Journal preservation also applies when the retry creates a conflict copy. The original before/after images and manifest are retained byte for byte; these directories are for manual recovery and are never replayed or expired automatically.

Ownership is anchored to the project and journal directory before the failed operation writes live files. After failure, the save request, exact file inventory, identities and hashes are captured and checked again before transfer. If a transfer attempt finds unknown entries, links, changed material or missing ownership, or its move fails, the replacement stops before its live commit. Other active journals for which this session has no failed-operation witness are not transferred; their existing open/recovery checks remain in force. An already removed token can be forgotten without filesystem changes. A newly staged candidate remains available if transfer or the later commit fails.

When a project opens, an interrupted save is offered for recovery only while every affected file still has its earlier contents. If the project changed after that save stopped, Imnota moves the journal intact to `.imnota-transactions/superseded-txn-<id>-<time>-<id>/`, names that folder in a warning and opens the current project unchanged. Only a journal marked `applying` may repair live files, and only while `project.json` still has its earlier contents. If `project.json` or one of the save's files changed after a partly applied save, that journal is set aside too. Its text files are left as they are, and the warning says that some may already contain part of that save.

A drawing is the exception, because the editor shows its source and export uses its PNG. If only part of that pair was saved, or `project.json` still describes the earlier drawing, Imnota returns both files to the complete version that fits `project.json` before setting the journal aside. A drawing file changed outside the app is first copied into the journal as `external-<number>-<id>.bin`, where the number is its position in the manifest's `entries`. A drawing saved again after the interruption is left as it is.

A journal that contains an extra file, such as an unfinished `manifest.json.tmp-*`, does not block Restore, Keep or later saves. After the choice is settled, the whole journal is moved to a `superseded-*` folder instead of being deleted.

These witnesses are process-local and bounded to 128 original-item keys with 32 failed attempts each; a journal witness is capped at 512 MiB and uses a 64 KiB hashing buffer. Exceeding a bound preserves the files and reports that ownership could not be recorded. After a restart without the original witness, a stale journal is moved aside on open as described above; its files may need manual inspection. This is not crash-atomic reconciliation across sessions. Node has no conditional directory rename: a concurrent change after the last check can move with the preserved directory, but this transfer does not delete bytes or rewrite live project files.

## Local history snapshots

Local history lives outside active project folders, by default under the workspace's `.imnota-backups/`. Each snapshot has a version-1 `manifest.json` and a `data/` tree using the original relative paths. The manifest records project identity, name, schema, creation time, reason, file lengths and SHA-256 hashes.

Snapshots include canonical metadata, screenshot sources, annotations, descriptions, Markdown and drawing sources/rendered images. Prompt exports and transient recovery caches are excluded. Restore and archive export validate the manifest and reject unsafe paths, links, missing files and changed contents. Archive export is capped at 256 MiB of source content.

Schema 1/2 migration tolerates missing legacy notes and annotation sidecars. A snapshot records those specific absences in `absentLegacySidecars` and preserves them on restore; it does not create substitute source files. Missing screenshot images or required schema 3/4 files still block snapshot creation. Undeclared missing files and absence declarations for unrelated paths fail validation.

A root-local publication ledger identifies snapshots eligible for retention. Copied or unregistered snapshots remain readable but are not automatically deleted. In-place restore creates a safety snapshot and retains the entire previous project in a sibling rollback folder, including extra files. A durable journal supports interrupted folder-swap recovery. Rollback folders are excluded from project lists and automatic retention.

Retention journals the exact published manifest before moving a snapshot into a reserved deletion folder. If locked files interrupt removal, the next retention pass checks the remaining files against that journal and retries. Changed or unknown content stops cleanup. Publication ownership is removed only after deletion succeeds. Snapshot data and recovery folders cannot be opened as active projects; use the history restore actions instead.

## Migration and compatibility

Opening schema 1 or 2 data migrates feedback rounds/subfolders to collections. Existing screenshot descriptions and populated legacy note fields are merged into the single Description. Project-level desired outcome, AI instructions and technical constraints are merged into collection Overall context. Legacy `critical` priority becomes High; tags and screenshot statuses do not enter the schema 3 primary model.

Migration copies source content into `collections/` before committing schema 3 metadata. It preserves `project.v1.backup.json` or `project.v2.backup.json` and the legacy source files for manual recovery. A failed copy leaves the old metadata active so migration can be retried.

Do not open a migrated project in an older Imnota version. To attempt rollback, first copy the whole project, then restore the matching versioned backup as `project.json` and use the retained legacy files. Schema 3 edits are not written back into legacy backups.

Unknown future schema versions are rejected rather than silently rewritten.

Adding the first text block or drawing to a schema 3 project retains `project.v3.backup.json` and commits schema 4 metadata with the new content files through the transaction layer. An existing, different version-3 backup blocks the upgrade rather than being overwritten. Schema 4 edits are not reflected in that backup. Restore only on a copy of the whole project; reverting metadata alone does not preserve later text/drawing edits.

## Hosted artifacts

Hosted sharing is separate from the project format. The native client reads finalized PNG/Markdown bundles and uploads only the approved manifest. Local share history and recovery metadata live in the app profile; editable sources, local project paths, recovery journals and the project folder are not part of the upload. Server storage and retention are documented in the [service guide](../share-service/README.md).

## Deleted-item retention

`.imnota-undo` and `.imnota-content-undo` contain the private journals used by immediate Undo and Recently deleted. Only committed `deleted` records at least 30 days old qualify for expiry when the project opens. Before removal, Imnota validates project identity, collection and restore-path availability, all referenced backup hashes, journal file ownership and absence of links. Pending, malformed, unsafe or unrestorable journals stay intact and failures are reported. Future or invalid deletion timestamps do not expire.

Expiry renames a validated journal to a unique `expired-*` directory within its existing journal root before removing it. This rename is the irreversible retention boundary. If cleanup fails, the remainder is excluded from recovery discovery and automatic cleanup; inspect it manually. This avoids presenting an interrupted cleanup as a valid Undo operation. `damaged-*` quarantine directories are never expiry candidates. These exceptions deliberately favor preserving uncertain data over enforcing a hard disk-space limit.

Project duplication excludes both deletion roots, `.imnota-transactions`, `.imnota-recovery.json` and `.imnota-recovery-backup.json` at the project root (case-insensitively). Same-named folders below collections remain ordinary content. The source is unchanged. A duplicated project starts with a new identity and no inherited private recovery grants.

Opening preflights the deletion list before any retention. An unreadable or unsafe list leaves both journal families and recovered Undo grants intact, skips expiry, and returns a warning. Grants are revoked only for validated journals that crossed the expiry rename, including journals whose subsequent cleanup failed.

Duplicate creates its destination exclusively and copies content before publishing metadata with the new identity. The source `project.json` is never copied. Failed copies remove only the invocation-owned destination after identity and link checks. If those checks or cleanup fail, the error names the retained incomplete folder for manual inspection; it is not reported as a successful duplicate. Preexisting destinations and replaced or linked paths are preserved.
