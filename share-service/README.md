# Imnota share service

This standalone Node.js service publishes an explicitly selected, finalized Imnota prompt bundle at an unguessable read-only URL. It accepts generated Markdown and PNGs only. It does not accept project folders, source screenshots outside the bundle, recovery data, annotation/drawing source, settings, HTML, SVG, or uploaded archives.

## Local development

Node 22.13 or newer is required because metadata uses the built-in `node:sqlite` API.

ZIP generation uses Archiver 8's `ZipArchive` export. Its `readdir-glob` dependency is constrained to 4.0.0 so the service uses patched Minimatch 11 rather than the vulnerable 10.x chain. The override is scoped to Archiver; archive download bytes and directory/glob compatibility are covered by service tests. `yauzl` is a development-only ZIP reader for those checks. Recheck the override when Archiver updates its own dependency range.

ZIP entries retain bundle order: `prompt.md`, then the normalized PNGs. The service resolves their filesystem metadata before submitting them in that order, so asynchronous metadata completion cannot reorder the archive. Missing sources fail before creating the ZIP; later read/write failures remove the partial ZIP before upload rollback.

```sh
npm ci
npm test
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
IMNOTA_SHARE_PUBLIC_ORIGIN=http://localhost:3000 IMNOTA_SHARE_DATA_DIR=./var IMNOTA_SHARE_RECEIPT_SECRET=paste-generated-value npm start
```

Open `http://localhost:3000/new`, create a one-time code, and submit a bundle using the API below. The production default data path is `$HOME/.imnota-shares`, outside the application source directory. Set `IMNOTA_SHARE_DATA_DIR` explicitly in production.

## API contract

All errors use `{ "error": { "code": "...", "message": "..." } }`. Rate-limited responses include `Retry-After`. Unknown, expired, and revoked public links all return the same 404 page to avoid revealing whether a share existed.

### Pair a browser

`GET /new` shows the pairing UI. Its same-origin script sends `POST /api/pairing` with `{}`. The POST requires an `Origin` exactly matching `IMNOTA_SHARE_PUBLIC_ORIGIN` and returns:

```json
{
  "pairingId": "6f075163-b43d-4a4a-88ba-9c37fcf13bfa",
  "uploadToken": "43-character-base64url-token",
  "expiresAt": "2026-09-08T12:10:00.000Z"
}
```

The upload token contains 256 random bits, expires after 10 minutes by default, and is consumed atomically by one successful upload. The database stores its SHA-256 hash. No cookie or permanent desktop secret is used.

### Create a share

`POST /api/shares` requires `Authorization: Bearer <uploadToken>` and `Content-Type: application/json`:

```json
{
  "requestId": "3e750250-9f46-4d12-96bb-c265c9a93c99",
  "title": "Checkout prompt",
  "markdown": "# Implement checkout\n\nUse the attached reference.",
  "images": [{ "filename": "prompt-001.png", "dataBase64": "iVBORw0KGgo..." }],
  "includeArchive": true,
  "expiresInDays": 30
}
```

Image filenames must be 1–100 ASCII characters, contain no path, match `[A-Za-z0-9][A-Za-z0-9._-]*.png`, and be unique without regard to case. The Markdown download always uses `prompt.md`. `includeArchive` creates a ZIP on the server; compressed input is never accepted.

The response is:

```json
{
  "id": "625c0b65-94a6-42ef-a34a-e5e52479319f",
  "url": "https://app.imnota.xyz/s/<public-token>",
  "title": "Checkout prompt",
  "createdAt": "2026-09-08T12:00:00.000Z",
  "expiresAt": "2026-10-08T12:00:00.000Z",
  "byteSize": 12345,
  "managementToken": "separate-43-character-base64url-token",
  "recovered": false,
  "artifacts": {
    "markdownUrl": "https://app.imnota.xyz/s/<public-token>/markdown",
    "imageUrls": ["https://app.imnota.xyz/s/<public-token>/assets/prompt-001.png"],
    "archiveUrl": "https://app.imnota.xyz/s/<public-token>/archive.zip"
  }
}
```

The public and management tokens are separate, domain-separated HMAC-SHA-256 outputs derived from a private 256-bit server secret, the random 256-bit upload capability, and the client-generated UUID. Only their SHA-256 hashes are stored. The server secret is never distributed to the desktop. The client must retain the URL and management token in local share metadata; neither can be recovered from the service database alone.

Limits are 200 title characters, 1 MiB of Markdown counting the combined document plus per-bundle copies, 20 PNGs, 10 MiB per PNG, 25 MiB per uploaded and normalized bundle, 10,000 pixels per image dimension, 16 megapixels and 64 MiB of inflated scanline data per image, 64 megapixels and 256 MiB of inflated scanline data across the bundle, a 36 MiB encoded JSON body, four concurrent body parsers, and 1–30 days of retention (30 by default). The service validates the structure and dimensions of every PNG first and rejects an excessive aggregate bundle before decoding any image. It then verifies the complete chunk stream, every CRC, IDAT decompression length, IEND, and absence of trailing data. It rejects interlaced PNGs so inflation remains strictly bounded, then decodes and re-encodes accepted images as 8-bit RGBA PNGs without ancillary metadata. Environment variables can lower or raise the limits, but a production change needs matching capacity and abuse review. Each share upload is one request and has no resumable/chunked protocol. The desktop can partition an oversized export into separate shares within these limits; each has an independent link, receipt, expiry and revocation. The desktop may cancel it by aborting the HTTP request. Cancellation is an ambiguous transport outcome until receipt recovery confirms whether the server committed it.

Before upload, the client persists the pairing bearer and `requestId` as a pending recovery capability. A successful initial POST returns `recovered: false` with status 201. Repeating the same bearer, UUID, and normalized payload within 24 hours is one logical upload and returns the original receipt with status 200 and `recovered: true`; it never creates a second share. If the response is lost or the client restarts without retained artifacts, it can send `GET /api/shares/receipt/:requestId` with the original upload bearer and no body. That returns the same 200 receipt with `recovered: true`. The client deletes the pending capability after saving the receipt or when recovery expires.

Expected upload codes are `invalid_token` or `pairing_expired` (401), `pairing_used`, `idempotency_conflict`, or `upload_interrupted` (409), `recovery_expired` (410), `invalid_request` (400), `payload_too_large` (413), `rate_limited` (429), `server_busy` (503), and `quota_exceeded` (507). Receipt lookup additionally uses `receipt_not_found` (404). The recovery window defaults to 24 hours.

### Read and manage

- `GET /s/:token` renders one card per bundle with its PNG preview beside its own sanitized Markdown, per-bundle copy and download actions, whole-share downloads, and the expiry. Rich copy puts plain Markdown, its escaped HTML representation, and the PNG on the browser clipboard. Text-only cards copy Markdown. Each successful write records the selected format on that card. The menu offers individual formats for image bundles and downloads for every bundle. Shares without bundle metadata show the complete Markdown once.
- `GET /s/:token/markdown` downloads `prompt.md`.
- `GET /s/:token/assets/:filename` serves a validated file as `image/png`.
- `GET /s/:token/archive.zip` downloads the optional server-generated archive.
- `GET /api/shares` with a management bearer returns the single record controlled by that token. Its `url` is `null`; raw public tokens are deliberately unrecoverable and the desktop holds the URL locally.
- `GET /api/shares/receipt/:requestId` with the original upload bearer recovers a committed receipt for 24 hours without resending artifact data.
- `POST /api/shares/:id/revoke` with that share's management bearer immediately disables public access and is idempotent.

Recipient Markdown links bare domains and email addresses while leaving bare IPv4 addresses as text. Markdown-it 15 preserves brackets in IPv6 URL hosts and treats Unicode punctuation as the end of an automatically detected URL: `https://example.com/foo、bar` links only `https://example.com/foo`. Explicit linkification options retain earlier option choices, rather than every parser edge case. Raw HTML remains escaped, and the rendered result passes through the existing tag, attribute and HTTP/HTTPS/mailto scheme allowlists.

### Browser entry and owner console

`GET /` explains the sharing handoff and links to `/new`. Pairing displays the code's remaining lifetime, clears an expired code, offers retry and manual-copy fallback, and directs the user back to Imnota for upload progress and the resulting link. The browser page does not poll or claim to detect code consumption.

`GET /owner` retains the existing access-key session and is unavailable when owner access is not configured. The console provides Overview, Shares, Pairing, and Storage views. Share details identify the selected record and show lifecycle timestamps, artifact counts, stored bytes, and successful request totals. These counts represent requests, not unique recipients.

The additional read-only routes use the same owner session checks, no-store headers, and rate limits as the existing owner API:

- `GET /api/owner/overview`: bounded aggregates for shares, pairing, storage, and configured retention.
- `GET /api/owner/pairings`: the latest 100 pairing records with lifecycle timestamps and redacted references; never one-time codes or token hashes.
- `GET /api/owner/shares?status=expiring`: active shares expiring within 24 hours, with the existing bounded pagination.

Owner data does not include bearer tokens, prompt bodies, image contents, local paths, or editable source. Revocation keeps its existing origin and CSRF checks. No schema migration or authentication reconfiguration is needed for this UI change. The console exposes the configured cleanup policy; it does not add manual cleanup or claim to have a cleanup event history.

There are no public indexes, sitemaps, discovery APIs, analytics, or recipient accounts. Share pages send `X-Robots-Tag: noindex, nofollow`, `Cache-Control: private, no-store`, a restrictive CSP, frame restrictions, no-referrer policy, MIME sniffing protection, and other Helmet defaults. `/health` reports actual artifact bytes, committed metadata bytes, and reserved in-progress bytes without exposing paths or names.

## Operations

The process creates a consistent private SQLite backup on startup and daily, pruning copies older than 31 days. `npm run backup` runs the same operation manually. See [Hostinger deployment](docs/hostinger-deployment.md) for the production directory, environment, TLS proxy, paired artifact backups, restore, cleanup, monitoring, and rollback procedure.
