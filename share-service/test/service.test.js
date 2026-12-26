import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import zlib from 'node:zlib';
import request from 'supertest';
import { fromBuffer } from 'yauzl';
import { ZipArchive } from 'archiver';
import { createService, writeArchive } from '../src/app.js';
import { cleanupExpired, reconcileArtifacts } from '../src/maintenance.js';
import { backupMetadata } from '../src/metadata-backup.js';
import { randomToken, tokenHash } from '../src/security.js';
import { writeShareClipboard } from '../public/share-copy.js';

const origin = 'https://app.imnota.xyz';

async function archiveEntries(bytes) {
  const zip = await new Promise((resolve, reject) => {
    fromBuffer(bytes, { lazyEntries: true, strictFileNames: true }, (error, archive) =>
      error ? reject(error) : resolve(archive),
    );
  });
  try {
    return await new Promise((resolve, reject) => {
      const entries = new Map();
      zip.once('error', reject);
      zip.once('end', () => resolve(entries));
      zip.on('entry', async (entry) => {
        try {
          assert.equal(entries.has(entry.fileName), false, 'duplicate archive entry');
          const stream = await new Promise((resolve, reject) => {
            zip.openReadStream(entry, (error, stream) => (error ? reject(error) : resolve(stream)));
          });
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          entries.set(entry.fileName, Buffer.concat(chunks));
          zip.readEntry();
        } catch (error) {
          reject(error);
        }
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}

const receiptSecret = Buffer.alloc(32, 7).toString('base64url');
const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const metaCspDirectives = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "form-action 'self'",
];

function assertMetaCsp(html) {
  const charsetAt = html.indexOf('charset="utf-8"');
  const policyAt = html.indexOf('http-equiv="Content-Security-Policy"');
  const firstResourceAt = Math.min(
    ...['<script', '<link'].map((tag) => {
      const index = html.indexOf(tag);
      return index < 0 ? Number.POSITIVE_INFINITY : index;
    }),
  );
  assert.ok(charsetAt >= 0 && policyAt > charsetAt && policyAt < firstResourceAt);
  for (const directive of metaCspDirectives) assert.ok(html.includes(directive), directive);
}

function pngChunk(type, data = Buffer.alloc(0)) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  result.write(type, 4, 4, 'ascii');
  data.copy(result, 8);
  result.writeUInt32BE(zlib.crc32(result.subarray(4, 8 + data.length)), 8 + data.length);
  return result;
}

function craftedPng(width, height, inflatedData, { depth = 8, colorType = 6 } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = colorType;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(inflatedData)),
    pngChunk('IEND'),
  ]);
}

async function fixture(options = {}) {
  // Production intentionally stores artifacts below a private, dot-prefixed directory.
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), '.imnota-share-test-'));
  let clock = Date.UTC(2026, 8, 8, 12);
  const service = createService({
    dataDir,
    publicOrigin: origin,
    receiptSecret,
    now: () => clock,
    rateLimits: {
      pairing: { windowMs: 60_000, limit: 1_000 },
      upload: { windowMs: 60_000, limit: 1_000 },
      publicRead: { windowMs: 60_000, limit: 1_000 },
    },
    ...options,
  });
  return {
    ...service,
    api: request(service.app),
    advance(ms) {
      clock += ms;
    },
    async destroy() {
      service.close();
      await fsp.rm(dataDir, { recursive: true, force: true });
    },
  };
}

async function pair(instance) {
  const response = await instance.api.post('/api/pairing').set('Origin', origin).send({}).expect(201);
  return response.body.uploadToken;
}

async function share(instance, overrides = {}) {
  const uploadToken = await pair(instance);
  const body = {
    requestId: randomUUID(),
    title: 'Collection one',
    markdown: '# Safe heading\n\nHello **world**.',
    images: [{ filename: 'prompt-001.png', dataBase64: onePixelPng.toString('base64') }],
    includeArchive: true,
    ...overrides,
  };
  return instance.api.post('/api/shares').set('Authorization', `Bearer ${uploadToken}`).send(body);
}

async function assertRecipientMarkdownCases(instance, cases) {
  for (const { name, markdown, html } of cases) {
    const created = await share(instance, { markdown, images: [], includeArchive: false });
    assert.equal(created.status, 201, `${name}: ${created.text}`);
    const publicToken = created.body.url.split('/').at(-1);
    const page = await instance.api.get(`/s/${publicToken}`).expect(200);
    const rendered = page.text.match(
      /<section class="legacy-prompt">[\s\S]*?<article tabindex="0">([\s\S]*?)<\/article>/,
    )?.[1];
    assert.equal(rendered, html, name);
  }
}

function v1Fingerprint(upload, expiresInDays = 1) {
  const hash = createHash('sha256');
  const append = (value) => {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    hash.update(String(data.length)).update(':').update(data).update(';');
  };
  append('imnota-share-upload-v1');
  append(upload.requestId);
  append(upload.title);
  append(upload.markdown);
  append(upload.includeArchive ? '1' : '0');
  append(expiresInDays);
  for (const image of [...upload.images].sort((left, right) =>
    left.filename.localeCompare(right.filename, 'en'),
  )) {
    append(image.filename);
    append(image.data ?? Buffer.from(image.dataBase64, 'base64'));
  }
  return hash.digest('hex');
}

test('health and pairing pages use restrictive security headers', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const home = await instance.api.get('/').expect(200);
  assert.match(home.text, /href="\/new"/);
  assert.match(home.text, /Keep the source local/);
  assert.match(home.headers['x-robots-tag'], /noindex/);
  assert.equal(instance.db.prepare('SELECT COUNT(*) AS count FROM pairings').get().count, 0);
  const health = await instance.api.get('/health').expect(200);
  assert.deepEqual(health.body, {
    status: 'ok',
    storageBytes: 0,
    recordedBytes: 0,
    metadataBytes: 0,
    reservedBytes: 0,
  });
  assert.equal(health.headers['x-powered-by'], undefined);
  assert.match(health.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(health.headers['content-security-policy'], /connect-src 'self'/);
  assert.match(health.headers['content-security-policy'], /frame-src 'none'/);
  assert.equal(health.headers['x-frame-options'], 'DENY');
  assert.equal(health.headers['x-content-type-options'], 'nosniff');
  const page = await instance.api.get('/new').expect(200);
  assert.equal(page.headers['x-robots-tag'], 'noindex, nofollow');
});

test('pairing requires the configured browser origin and issues high-entropy hashed tokens', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  await instance.api
    .post('/api/pairing')
    .send({})
    .expect(403)
    .expect(({ body }) => {
      assert.equal(body.error.code, 'origin_denied');
    });
  const response = await instance.api.post('/api/pairing').set('Origin', origin).send({}).expect(201);
  assert.match(response.body.uploadToken, /^[A-Za-z0-9_-]{43}$/);
  const row = instance.db
    .prepare('SELECT token_hash FROM pairings WHERE id = ?')
    .get(response.body.pairingId);
  assert.equal(row.token_hash, tokenHash(response.body.uploadToken));
  assert.equal(JSON.stringify(row).includes(response.body.uploadToken), false);
  assert.equal(new Set(Array.from({ length: 100 }, randomToken)).size, 100);
});

test('creates, renders and downloads only controlled finalized artifacts', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const created = await share(instance, {
    title: '<img src=x onerror=alert(1)>',
    markdown: '# Heading\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(2))',
    images: [
      { filename: 'prompt-001.png', dataBase64: onePixelPng.toString('base64') },
      { filename: 'prompt-002.png', dataBase64: onePixelPng.toString('base64') },
    ],
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.body.title, '<img src=x onerror=alert(1)>');
  assert.equal(new Date(created.body.createdAt).toISOString(), created.body.createdAt);
  assert.ok(Date.parse(created.body.expiresAt) > Date.parse(created.body.createdAt));
  assert.ok(Number.isSafeInteger(created.body.byteSize) && created.body.byteSize > 0);
  assert.match(created.body.url, /^https:\/\/app\.imnota\.xyz\/s\/[A-Za-z0-9_-]{43}$/);
  assert.match(created.body.managementToken, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(created.body.managementToken, created.body.url.split('/').at(-1));
  const publicToken = created.body.url.split('/').at(-1);
  const database = fs.readFileSync(instance.config.databasePath);
  assert.equal(database.includes(Buffer.from(publicToken)), false);
  assert.equal(database.includes(Buffer.from(created.body.managementToken)), false);

  const page = await instance.api.get(`/s/${publicToken}`).expect(200);
  assert.equal(page.headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(page.headers['cache-control'], 'private, no-store, no-transform');
  assert.doesNotMatch(page.text, /<script>alert/);
  assert.doesNotMatch(page.text, /<img src=x/);
  assert.doesNotMatch(page.text, /href="javascript:/);
  assert.match(page.text, /Available until/);
  assert.match(page.text, /<script type="module" src="\/static\/share-copy\.js\?v=[a-f0-9]{64}"><\/script>/);
  assert.match(page.text, /data-copy-markdown/);
  assert.match(page.text, /data-copy-png/);
  assert.match(page.text, /data-copy-bundle/);
  assert.match(page.text, /data-copy-status/);
  assert.doesNotMatch(page.text, /<script[^>]*>[^<]*(?:alert|markdown)/i);

  const markdown = await instance.api.get(`/s/${publicToken}/markdown`).expect(200);
  assert.match(markdown.headers['content-type'], /^text\/markdown/);
  assert.equal(markdown.headers['content-disposition'], 'attachment; filename="prompt.md"');
  const image = await instance.api.get(`/s/${publicToken}/assets/prompt-001.png`).expect(200);
  const secondImage = await instance.api.get(`/s/${publicToken}/assets/prompt-002.png`).expect(200);
  assert.match(image.headers['content-type'], /^image\/png/);
  assert.equal(image.headers['x-content-type-options'], 'nosniff');
  const zip = await instance.api
    .get(`/s/${publicToken}/archive.zip`)
    .buffer(true)
    .parse((response, callback) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    })
    .expect(200);
  assert.match(zip.headers['content-type'], /^application\/zip/);
  assert.equal(zip.body.subarray(0, 2).toString(), 'PK');
  const entries = await archiveEntries(zip.body);
  assert.deepEqual([...entries.keys()], ['prompt.md', 'prompt-001.png', 'prompt-002.png']);
  assert.equal(entries.get('prompt.md').toString('utf8'), markdown.text);
  assert.deepEqual(entries.get('prompt-001.png'), image.body);
  assert.deepEqual(entries.get('prompt-002.png'), secondImage.body);
});

test('archive entries retain bundle order when filesystem stat callbacks finish out of order', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const directory = path.join(instance.config.dataDir, 'archive-order');
  await fsp.mkdir(directory);
  await fsp.writeFile(path.join(directory, 'prompt.md'), '# Ordered');
  await fsp.writeFile(path.join(directory, 'prompt-001.png'), onePixelPng);
  await fsp.writeFile(path.join(directory, 'prompt-002.png'), onePixelPng);
  const originalLstat = fs.lstat;
  let releaseFirst;
  let secondDelivered = false;
  fs.lstat = (file, ...args) => {
    const callback = args.pop();
    originalLstat(file, ...args, (error, stats) => {
      if (file === path.join(directory, 'prompt-001.png') && !secondDelivered) {
        releaseFirst = () => callback(error, stats);
        return;
      }
      callback(error, stats);
      if (file === path.join(directory, 'prompt-002.png')) {
        // Whichever real stat finishes first, deliver image 2 before image 1.
        secondDelivered = true;
        releaseFirst?.();
        releaseFirst = undefined;
      }
    });
  };
  syncBuiltinESMExports();
  try {
    await writeArchive(directory, [{ filename: 'prompt-001.png' }, { filename: 'prompt-002.png' }]);
    const entries = await archiveEntries(await fsp.readFile(path.join(directory, 'archive.zip')));
    assert.deepEqual([...entries.keys()], ['prompt.md', 'prompt-001.png', 'prompt-002.png']);
    assert.equal(entries.get('prompt.md').toString(), '# Ordered');
    assert.deepEqual(entries.get('prompt-001.png'), onePixelPng);
    assert.deepEqual(entries.get('prompt-002.png'), onePixelPng);
  } finally {
    fs.lstat = originalLstat;
    syncBuiltinESMExports();
  }
});

test('a missing archive source leaves no partial ZIP', async (t) => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'imnota-archive-test-'));
  t.after(() => fsp.rm(directory, { recursive: true, force: true }));
  await fsp.writeFile(path.join(directory, 'prompt.md'), '# Prompt');
  await assert.rejects(writeArchive(directory, [{ filename: 'missing.png' }]), /missing\.png|ENOENT/u);
  assert.deepEqual(await fsp.readdir(directory), ['prompt.md']);
});

test('an archive source disappearing after metadata read removes the partial ZIP', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const directory = path.join(instance.config.dataDir, 'archive-source-race');
  await fsp.mkdir(directory);
  await fsp.writeFile(path.join(directory, 'prompt.md'), '# Prompt');
  const imagePath = path.join(directory, 'missing.png');
  await fsp.writeFile(imagePath, onePixelPng);
  const originalLstat = fsp.lstat;
  fsp.lstat = async (file, ...options) => {
    const stats = await originalLstat(file, ...options);
    if (file === imagePath) await fsp.unlink(file);
    return stats;
  };
  try {
    await assert.rejects(writeArchive(directory, [{ filename: 'missing.png' }]), /missing\.png|ENOENT/u);
    assert.deepEqual(await fsp.readdir(directory), ['prompt.md']);
  } finally {
    fsp.lstat = originalLstat;
  }
});

test('archive write failure returns an error without a share or staged files', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const originalCreateWriteStream = fs.createWriteStream;
  fs.createWriteStream = (file, options) => {
    const output = originalCreateWriteStream(file, options);
    if (file.endsWith('archive.zip'))
      output.once('open', () => output.destroy(new Error('simulated archive write failure')));
    return output;
  };
  try {
    const response = await share(instance);
    assert.equal(response.status, 500);
    assert.equal(response.body.error.code, 'internal_error');
    assert.deepEqual(await fsp.readdir(instance.config.uploadsDir), []);
    assert.equal(instance.db.prepare('SELECT COUNT(*) AS count FROM shares').get().count, 0);
    assert.equal(instance.db.prepare('SELECT COUNT(*) AS count FROM staging_uploads').get().count, 0);
  } finally {
    fs.createWriteStream = originalCreateWriteStream;
  }
});

test('keeps archive directory traversal compatible with the patched matcher dependency', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const directory = path.join(instance.config.dataDir, 'archive-source');
  await fsp.mkdir(path.join(directory, 'nested'), { recursive: true });
  await fsp.writeFile(path.join(directory, 'nested', 'note.txt'), 'synthetic note');
  await fsp.writeFile(path.join(directory, 'image.png'), onePixelPng);
  const archive = new ZipArchive({ zlib: { level: 9 } });
  const bytes = (async () => {
    const chunks = [];
    for await (const chunk of archive) chunks.push(chunk);
    return Buffer.concat(chunks);
  })();
  archive.directory(directory, 'bundle');
  archive.glob('**/*.txt', { cwd: directory }, { prefix: 'filtered' });
  await archive.finalize();
  const entries = await archiveEntries(await bytes);
  assert.equal(entries.get('bundle/nested/note.txt').toString(), 'synthetic note');
  assert.deepEqual(entries.get('bundle/image.png'), onePixelPng);
  assert.equal(entries.get('filtered/nested/note.txt').toString(), 'synthetic note');
  assert.equal(entries.has('filtered/image.png'), false);
});

test('keeps established recipient HTML and sanitizes rendered links', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const cases = [
    {
      name: 'bare domain and email',
      markdown: 'Visit example.com and contact hello@example.com.',
      html: '<p>Visit <a href="http://example.com" rel="nofollow noreferrer noopener" target="_blank">example.com</a> and contact <a href="mailto:hello@example.com" rel="nofollow noreferrer noopener" target="_blank">hello@example.com</a>.</p>\n',
    },
    {
      name: 'explicit URL and punctuation',
      markdown: 'Visit example.com, then https://example.com/path. Also example.com、next.',
      html: '<p>Visit <a href="http://example.com" rel="nofollow noreferrer noopener" target="_blank">example.com</a>, then <a href="https://example.com/path" rel="nofollow noreferrer noopener" target="_blank">https://example.com/path</a>. Also <a href="http://example.com" rel="nofollow noreferrer noopener" target="_blank">example.com</a>、next.</p>\n',
    },
    {
      name: 'URL authentication',
      markdown: 'Open http://user:pass@example.com/path.',
      html: '<p>Open <a href="http://user:pass@example.com/path" rel="nofollow noreferrer noopener" target="_blank">http://user:pass@example.com/path</a>.</p>\n',
    },
    {
      name: 'bare IPv4 remains plain text',
      markdown: 'Bare 127.0.0.1 stays plain.',
      html: '<p>Bare 127.0.0.1 stays plain.</p>\n',
    },
    {
      name: 'unsafe schemes',
      markdown: '[script](javascript:alert(1)) [data](data:text/html,hello) [safe](https://example.com)',
      html: '<p>[script](javascript:alert(1)) [data](data:text/html,hello) <a href="https://example.com" rel="nofollow noreferrer noopener" target="_blank">safe</a></p>\n',
    },
    {
      name: 'raw HTML',
      markdown: '<script>alert(1)</script> <img src=x onerror=alert(2)>',
      html: '<p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(2)&gt;</p>\n',
    },
    {
      name: 'autolinks',
      markdown:
        '<https://example.com/path?q=1> <hello@example.com> <javascript:alert(1)> <data:text/html,hello>',
      html: '<p><a href="https://example.com/path?q=1" rel="nofollow noreferrer noopener" target="_blank">https://example.com/path?q=1</a> <a href="mailto:hello@example.com" rel="nofollow noreferrer noopener" target="_blank">hello@example.com</a> &lt;javascript:alert(1)&gt; &lt;data:text/html,hello&gt;</p>\n',
    },
    {
      name: 'post-render scheme allowlist',
      markdown: '[file](ftp://example.com/path)',
      html: '<p><a rel="nofollow noreferrer noopener" target="_blank">file</a></p>\n',
    },
  ];

  await assertRecipientMarkdownCases(instance, cases);
});

test('records markdown-it 15 IPv6 and Unicode URL parsing changes', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const cases = [
    {
      name: 'IPv6 bracket normalization and detection',
      markdown: '<http://[::1]/path> and http://[::1]/path',
      html: '<p><a href="http://[::1]/path" rel="nofollow noreferrer noopener" target="_blank">http://[::1]/path</a> and <a href="http://[::1]/path" rel="nofollow noreferrer noopener" target="_blank">http://[::1]/path</a></p>\n',
    },
    {
      name: 'Unicode punctuation ends an explicit URL path',
      markdown: 'https://example.com/foo、bar',
      html: '<p><a href="https://example.com/foo" rel="nofollow noreferrer noopener" target="_blank">https://example.com/foo</a>、bar</p>\n',
    },
  ];
  await assertRecipientMarkdownCases(instance, cases);
});

test('renders no PNG copy controls for an image-free share and keeps mixed image copies per artifact', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const empty = await share(instance, { images: [], includeArchive: false });
  const emptyToken = empty.body.url.split('/').at(-1);
  const emptyPage = await instance.api.get(`/s/${emptyToken}`).expect(200);
  assert.match(emptyPage.text, /data-copy-markdown/);
  assert.doesNotMatch(emptyPage.text, /data-copy-png/);

  const mixed = await share(instance, {
    images: [
      { filename: 'prompt-001.png', dataBase64: onePixelPng.toString('base64') },
      { filename: 'prompt-002.png', dataBase64: onePixelPng.toString('base64') },
    ],
    includeArchive: false,
  });
  const mixedToken = mixed.body.url.split('/').at(-1);
  const mixedPage = await instance.api.get(`/s/${mixedToken}`).expect(200);
  // One copy control per image, with no duplicate page-level toolbar.
  assert.equal((mixedPage.text.match(/data-copy-png>/g) ?? []).length, 2);
  assert.equal((mixedPage.text.match(/data-copy-bundle>/g) ?? []).length, 2);
  for (const filename of ['prompt-001.png', 'prompt-002.png']) {
    assert.match(mixedPage.text, new RegExp(`data-asset-url="/s/${mixedToken}/assets/${filename}"`));
  }
  assert.match(mixedPage.text, /created by an older Imnota version/);
});

test('shows each structured bundle with its own sanitized prompt text beside its copy controls', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const created = await share(instance, {
    title: 'Checkout bugs',
    markdown: '# Aggregate only',
    senderName: 'Åda',
    bundles: [
      {
        bundleNumber: 1,
        markdown: '# Checkout bugs\n\n### Visible text\n\nTotal $42\nPay now\n\n<script>alert(1)</script>',
        imageFilename: 'prompt-001.png',
      },
      { bundleNumber: 2, markdown: 'Text only [bad](javascript:alert(2))', imageFilename: null },
    ],
  });
  assert.equal(created.status, 201, created.text);
  const publicToken = created.body.url.split('/').at(-1);
  const page = await instance.api.get(`/s/${publicToken}`).expect(200);
  const cards = page.text.split('<li class="bundle-card').slice(1);
  assert.equal(cards.length, 2);
  assert.match(cards[0], new RegExp(`data-markdown-url="/s/${publicToken}/bundles/1/markdown"`));
  assert.match(cards[0], /Total \$42<br \/>\s*Pay now/);
  assert.match(cards[0], /data-copy-png/);
  assert.match(cards[1], /^ is-text-only/);
  assert.match(cards[1], /Text only/);
  assert.doesNotMatch(cards[1], /data-copy-png/);
  assert.doesNotMatch(page.text, /Aggregate only|older Imnota version|data-bundle-picker/);
  assert.doesNotMatch(page.text, /<script>alert|href="javascript:/);
  assert.match(page.text, /<strong>Åda<\/strong> shared these prompt bundles with you/);
  assert.match(page.text, /<h1>Checkout bugs<\/h1>/);
  assert.match(page.text, /Expires in 24 hours/);
  assert.match(page.text, /Download all \(ZIP\)/);
});

test('persists bounded structured bundles without counting database Markdown as artifact bytes', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const created = await share(instance, {
    markdown: '# Aggregate',
    images: [
      { filename: 'bundle-one.png', dataBase64: onePixelPng.toString('base64') },
      { filename: 'bundle-two.png', dataBase64: onePixelPng.toString('base64') },
    ],
    includeArchive: false,
    senderName: '  Åda  ',
    bundles: [
      { bundleNumber: 2, markdown: 'Second bundle', imageFilename: 'bundle-two.png' },
      { bundleNumber: 1, markdown: 'First bundle', imageFilename: 'bundle-one.png' },
      { bundleNumber: 3, markdown: 'Text only bundle', imageFilename: null },
    ],
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.body.expiresAt, new Date(Date.UTC(2026, 8, 9, 12)).toISOString());
  const record = instance.db
    .prepare('SELECT sender_name, byte_size FROM shares WHERE id = ?')
    .get(created.body.id);
  assert.equal(record.sender_name, 'Åda');
  const bundles = instance.db
    .prepare(
      'SELECT bundle_number, markdown, image_filename FROM share_bundles WHERE share_id = ? ORDER BY bundle_number',
    )
    .all(created.body.id)
    .map((bundle) => ({ ...bundle }));
  assert.deepEqual(bundles, [
    { bundle_number: 1, markdown: 'First bundle', image_filename: 'bundle-one.png' },
    { bundle_number: 2, markdown: 'Second bundle', image_filename: 'bundle-two.png' },
    { bundle_number: 3, markdown: 'Text only bundle', image_filename: null },
  ]);
  const assets = instance.db.prepare('SELECT byte_size FROM assets WHERE share_id = ?').all(created.body.id);
  assert.equal(
    record.byte_size,
    Buffer.byteLength('# Aggregate') + assets.reduce((sum, asset) => sum + asset.byte_size, 0),
  );

  const publicToken = created.body.url.split('/').at(-1);
  const first = await instance.api.get(`/s/${publicToken}/bundles/1/markdown`).expect(200);
  assert.match(first.headers['content-type'], /^text\/markdown/);
  assert.equal(first.headers['content-disposition'], 'attachment; filename="bundle-1.md"');
  assert.equal(first.text, 'First bundle');
  let copied;
  await writeShareClipboard({
    markdownPath: `/s/${publicToken}/bundles/1/markdown`,
    locationObject: { href: created.body.url, origin },
    ClipboardItemCtor: class {
      constructor(parts) {
        this.parts = parts;
      }
    },
    clipboard: {
      async write(items) {
        copied = await items[0].parts['text/plain'].then((blob) => blob.text());
      },
    },
    fetchImpl: async (url) => {
      const result = await instance.api.get(new URL(url).pathname).expect(200);
      return new Response(result.text, { headers: { 'Content-Type': result.headers['content-type'] } });
    },
  });
  assert.equal(copied, 'First bundle');
  await instance.api.get(`/s/${publicToken}/bundles/01/markdown`).expect(404);
  await instance.api.get(`/s/${publicToken}/bundles/4/markdown`).expect(404);
});

test('keeps legacy fingerprints unchanged and binds structured metadata to idempotency', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const uploadToken = await pair(instance);
  const legacy = {
    requestId: randomUUID(),
    title: 'Legacy upload',
    markdown: 'Aggregate',
    images: [{ filename: 'legacy.png', dataBase64: onePixelPng.toString('base64') }],
    includeArchive: false,
  };
  const created = await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${uploadToken}`)
    .send(legacy)
    .expect(201);
  const row = instance.db.prepare('SELECT payload_hash FROM shares WHERE id = ?').get(created.body.id);
  const storedImage = await fsp.readFile(
    path.join(instance.config.uploadsDir, created.body.id, 'legacy.png'),
  );
  assert.equal(
    row.payload_hash,
    v1Fingerprint({ ...legacy, images: [{ ...legacy.images[0], data: storedImage }] }),
  );

  const structuredToken = await pair(instance);
  const structured = {
    requestId: randomUUID(),
    title: 'Structured upload',
    markdown: 'Aggregate',
    images: [{ filename: 'bundle.png', dataBase64: onePixelPng.toString('base64') }],
    includeArchive: false,
    senderName: 'Ada',
    bundles: [{ bundleNumber: 1, markdown: 'Bundle source', imageFilename: 'bundle.png' }],
  };
  await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${structuredToken}`)
    .send(structured)
    .expect(201);
  await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${structuredToken}`)
    .send({ ...structured, senderName: 'Grace' })
    .expect(409)
    .expect(({ body }) => assert.equal(body.error.code, 'idempotency_conflict'));
  await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${structuredToken}`)
    .send({ ...structured, bundles: [{ ...structured.bundles[0], markdown: 'Changed bundle source' }] })
    .expect(409)
    .expect(({ body }) => assert.equal(body.error.code, 'idempotency_conflict'));
});

test('charges persisted bundle metadata to quota and releases it with expired shares', async (t) => {
  const instance = await fixture({ maxStorageBytes: 150, cleanupGraceMs: 1 });
  t.after(() => instance.destroy());
  const structuredText = 'm'.repeat(90);
  const upload = {
    markdown: '',
    images: [],
    includeArchive: false,
    bundles: [{ bundleNumber: 1, markdown: structuredText, imageFilename: null }],
  };
  const first = await share(instance, upload);
  assert.equal(first.status, 201, first.text);
  const health = await instance.api.get('/health').expect(200);
  assert.equal(health.body.recordedBytes, 0);
  assert.equal(health.body.storageBytes, 0);
  assert.equal(health.body.metadataBytes, Buffer.byteLength(structuredText));

  const second = await share(instance, upload);
  assert.equal(second.status, 507, second.text);
  assert.equal(second.body.error.code, 'quota_exceeded');

  const cleanup = await cleanupExpired({
    db: instance.db,
    config: instance.config,
    now: Date.UTC(2026, 8, 9, 12) + 2,
  });
  assert.equal(cleanup.deletedShares, 1);
  const afterCleanup = await instance.api.get('/health').expect(200);
  assert.equal(afterCleanup.body.metadataBytes, 0);
});

test('rejects unsafe sender metadata, unmapped images, and oversized combined Markdown', async (t) => {
  const instance = await fixture({ maxMarkdownBytes: 16, maxBundleBytes: 128 });
  t.after(() => instance.destroy());
  const base = {
    title: 'Structured validation',
    markdown: 'short',
    images: [{ filename: 'bundle.png', dataBase64: onePixelPng.toString('base64') }],
    includeArchive: false,
    bundles: [{ bundleNumber: 1, markdown: 'source', imageFilename: 'bundle.png' }],
  };
  for (const [body, status] of [
    [{ ...base, senderName: 'Ada\u202E' }, 400],
    [{ ...base, bundles: [{ ...base.bundles[0], imageFilename: null }] }, 400],
    [
      { ...base, bundles: [{ ...base.bundles[0], markdown: 'this makes aggregate Markdown too large' }] },
      413,
    ],
  ]) {
    const response = await share(instance, body);
    assert.equal(response.status, status, response.text);
    assert.match(response.body.error.code, /invalid_request|payload_too_large/);
  }
});

test('fully validates, bounds, and re-encodes PNGs before private storage', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const truncated = onePixelPng.subarray(0, 33);
  const badCrc = Buffer.from(onePixelPng);
  badCrc[29] ^= 1;
  const trailing = Buffer.concat([onePixelPng, Buffer.from('<script>')]);
  const bomb = craftedPng(1, 1, Buffer.alloc(1024 * 1024));
  const oversizedArea = craftedPng(4_001, 4_000, Buffer.alloc(1));
  for (const [name, data] of [
    ['truncated.png', truncated],
    ['bad-crc.png', badCrc],
    ['trailing.png', trailing],
    ['compression-bomb.png', bomb],
    ['oversized-area.png', oversizedArea],
  ]) {
    const response = await share(instance, {
      title: name,
      markdown: '',
      images: [{ filename: name, dataBase64: data.toString('base64') }],
      includeArchive: false,
    });
    assert.equal(response.status, 400, response.text);
    assert.equal(response.body.error.code, 'invalid_request');
    if (name === 'oversized-area.png')
      assert.match(response.body.error.message, /pixel area must not exceed/);
  }

  const privateText = Buffer.from('Comment\0C:\\Users\\Dylan\\private-project', 'latin1');
  const withAncillary = Buffer.concat([
    onePixelPng.subarray(0, onePixelPng.length - 12),
    pngChunk('tEXt', privateText),
    onePixelPng.subarray(onePixelPng.length - 12),
  ]);
  const normalized = await share(instance, {
    images: [{ filename: 'native-export.png', dataBase64: withAncillary.toString('base64') }],
    includeArchive: false,
  });
  assert.equal(normalized.status, 201, normalized.text);
  const stored = await fsp.readFile(
    path.join(instance.config.uploadsDir, normalized.body.id, 'native-export.png'),
  );
  assert.equal(stored.includes(Buffer.from('private-project')), false);
  assert.ok(stored.length > 40);
  const token = normalized.body.url.split('/').at(-1);
  await instance.api.get(`/s/${token}/assets/native-export.png`).expect(200);
});

test('rejects aggregate PNG work before decoding an excessive bundle', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const scanlineBytes = (Math.ceil(4_000 / 8) + 1) * 4_000;
  const validSixteenMegapixelPng = craftedPng(4_000, 4_000, Buffer.alloc(scanlineBytes), {
    depth: 1,
    colorType: 0,
  });
  const uploadToken = await pair(instance);
  await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${uploadToken}`)
    .send({
      requestId: randomUUID(),
      title: 'Too many large images',
      markdown: '',
      images: Array.from({ length: 5 }, (_, index) => ({
        filename: `large-${index}.png`,
        dataBase64: validSixteenMegapixelPng.toString('base64'),
      })),
    })
    .expect(413)
    .expect(({ body }) => {
      assert.equal(body.error.code, 'payload_too_large');
      assert.match(body.error.message, /64000000 pixel/);
    });

  const inflatedLimited = await fixture({ maxBundleInflatedPngBytes: 5 });
  t.after(() => inflatedLimited.destroy());
  const secondToken = await pair(inflatedLimited);
  await inflatedLimited.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({
      requestId: randomUUID(),
      title: 'Too much scanline data',
      markdown: '',
      images: [0, 1].map((index) => ({
        filename: `pixel-${index}.png`,
        dataBase64: onePixelPng.toString('base64'),
      })),
    })
    .expect(413)
    .expect(({ body }) => {
      assert.equal(body.error.code, 'payload_too_large');
      assert.match(body.error.message, /inflated PNG memory/);
    });
});

test('a server-only receipt secret binds token derivation to the service configuration', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const uploadToken = await pair(instance);
  const requestId = randomUUID();
  const created = await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${uploadToken}`)
    .send({
      requestId,
      title: 'Secret-bound',
      markdown: '',
      images: [],
    })
    .expect(201);
  const obsoleteBearerOnlyGuess = createHmac('sha256', uploadToken)
    .update(`imnota-share-v1:public:${requestId}`)
    .digest('base64url');
  assert.notEqual(obsoleteBearerOnlyGuess, created.body.url.split('/').at(-1));
  const row = instance.db
    .prepare('SELECT public_token_hash, management_token_hash FROM shares WHERE id = ?')
    .get(created.body.id);
  assert.equal(row.public_token_hash, tokenHash(created.body.url.split('/').at(-1)));
  assert.equal(row.management_token_hash, tokenHash(created.body.managementToken));
  assert.throws(
    () =>
      createService({ dataDir: instance.config.dataDir, publicOrigin: origin, receiptSecret: 'too-short' }),
    /32-byte server secret/,
  );
  assert.throws(
    () =>
      createService({
        dataDir: instance.config.dataDir,
        publicOrigin: origin,
        receiptSecret: Buffer.alloc(32, 8).toString('base64url'),
      }),
    /Receipt secret does not match this database/,
  );
  const reopened = createService({ dataDir: instance.config.dataDir, publicOrigin: origin, receiptSecret });
  assert.equal(reopened.db.prepare('SELECT COUNT(*) AS count FROM shares').get().count, 1);
  reopened.close();
});

test('concurrent identical POSTs create one share and recover one receipt', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const uploadToken = await pair(instance);
  const upload = { requestId: randomUUID(), title: 'Concurrent', markdown: 'same', images: [] };
  const [left, right] = await Promise.all([
    instance.api.post('/api/shares').set('Authorization', `Bearer ${uploadToken}`).send(upload),
    instance.api.post('/api/shares').set('Authorization', `Bearer ${uploadToken}`).send(upload),
  ]);
  assert.deepEqual([left.status, right.status].sort(), [200, 201]);
  assert.equal(left.body.id, right.body.id);
  assert.equal(left.body.url, right.body.url);
  assert.equal(instance.db.prepare('SELECT COUNT(*) AS count FROM shares').get().count, 1);
  assert.equal(instance.db.prepare('SELECT COUNT(*) AS count FROM staging_uploads').get().count, 0);
});

test('startup reconciliation removes crash artifacts and reservations while preserving active shares', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const active = await share(instance, { images: [], includeArchive: false });
  assert.equal(active.status, 201, active.text);
  const crashId = randomUUID();
  const unknownId = randomUUID();
  instance.db
    .prepare(
      'INSERT INTO staging_uploads (id, upload_token_hash, request_id, payload_hash, created_at, reserved_bytes) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(crashId, tokenHash(randomToken()), randomUUID(), 'a'.repeat(64), Date.UTC(2026, 8, 8, 12), 4096);
  await fsp.mkdir(path.join(instance.config.uploadsDir, crashId));
  await fsp.writeFile(path.join(instance.config.uploadsDir, crashId, 'orphan.bin'), Buffer.alloc(37));
  await fsp.mkdir(path.join(instance.config.uploadsDir, `.staging-${unknownId}`));
  await fsp.writeFile(
    path.join(instance.config.uploadsDir, `.staging-${unknownId}`, 'orphan.bin'),
    Buffer.alloc(23),
  );
  const before = await instance.api.get('/health').expect(200);
  assert.ok(before.body.storageBytes > before.body.recordedBytes);
  assert.equal(before.body.reservedBytes, 4096);

  const result = await reconcileArtifacts({
    db: instance.db,
    config: instance.config,
    now: Date.now() + instance.config.cleanupGraceMs + 1_000,
  });
  assert.ok(result.deletedDirectories >= 2);
  assert.equal(result.deletedReservations, 1);
  assert.equal(fs.existsSync(path.join(instance.config.uploadsDir, active.body.id)), true);
  assert.equal(fs.existsSync(path.join(instance.config.uploadsDir, crashId)), false);
  assert.equal(fs.existsSync(path.join(instance.config.uploadsDir, `.staging-${unknownId}`)), false);
  assert.equal(instance.db.prepare('SELECT COUNT(*) AS count FROM staging_uploads').get().count, 0);
  const activeToken = active.body.url.split('/').at(-1);
  await instance.api.get(`/s/${activeToken}`).expect(200);
});

test('a waiting replay refuses the receipt of a different request that reused its token', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const send = (token, title) =>
    instance.api
      .post('/api/shares')
      .set('Authorization', `Bearer ${token}`)
      .send({ requestId: requests[title], title, markdown: title, images: [] });
  const requests = { First: randomUUID(), Second: randomUUID() };
  const uploadToken = await pair(instance);
  const other = await send(await pair(instance), 'Second');
  assert.equal(other.status, 201, other.text);
  let replay;
  const mkdir = fsp.mkdir.bind(fsp);
  const hook = t.mock.method(fsp, 'mkdir', async (target, ...args) => {
    if (replay || !path.basename(String(target)).startsWith('.staging-')) return mkdir(target, ...args);
    // The same request waits for this upload. Before its next poll the upload loses its
    // reservation and the other request commits with the token.
    replay = send(uploadToken, 'First').then((response) => response);
    await new Promise((resolve) => setTimeout(resolve, 100));
    instance.db.prepare('DELETE FROM staging_uploads').run();
    instance.db
      .prepare('UPDATE shares SET upload_token_hash = ? WHERE id = ?')
      .run(tokenHash(uploadToken), other.body.id);
    throw new Error('simulated interruption');
  });
  await send(uploadToken, 'First');
  hook.mock.restore();
  const refused = await replay;
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.body.error.code, 'idempotency_conflict');
});

test('an upload whose reservation was cleaned up fails cleanly and can be retried', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const uploadToken = await pair(instance);
  const upload = { requestId: randomUUID(), title: 'Slow', markdown: 'same', images: [] };
  const send = () =>
    instance.api.post('/api/shares').set('Authorization', `Bearer ${uploadToken}`).send(upload);
  const rename = fsp.rename.bind(fsp);
  const hook = t.mock.method(fsp, 'rename', async (...args) => {
    await rename(...args);
    const result = await reconcileArtifacts({
      db: instance.db,
      config: instance.config,
      now: Date.now() + instance.config.cleanupGraceMs + 1_000,
    });
    assert.equal(result.deletedReservations, 1);
  });
  const interrupted = await send();
  hook.mock.restore();
  assert.equal(interrupted.status, 409, interrupted.text);
  assert.equal(interrupted.body.error.code, 'upload_interrupted');
  assert.equal(instance.db.prepare('SELECT COUNT(*) AS count FROM shares').get().count, 0);
  assert.deepEqual(await fsp.readdir(instance.config.uploadsDir), []);
  const retried = await send();
  assert.equal(retried.status, 201, retried.text);
});

test('cleanup keeps the files of an upload that commits before its reservation is claimed', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const id = randomUUID();
  const directory = path.join(instance.config.uploadsDir, id);
  instance.db
    .prepare(
      'INSERT INTO staging_uploads (id, upload_token_hash, request_id, payload_hash, created_at, reserved_bytes) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, tokenHash(randomToken()), randomUUID(), 'a'.repeat(64), 0, 4096);
  await fsp.mkdir(directory);
  const stat = fsp.stat.bind(fsp);
  t.mock.method(fsp, 'stat', async (candidate, ...args) => {
    const value = await stat(candidate, ...args);
    // The writer's commit removes its reservation in the same transaction as the share insert.
    if (candidate === directory) instance.db.prepare('DELETE FROM staging_uploads WHERE id = ?').run(id);
    return value;
  });
  const result = await reconcileArtifacts({
    db: instance.db,
    config: instance.config,
    now: Date.now() + instance.config.cleanupGraceMs + 1_000,
  });
  assert.equal(result.deletedReservations, 0);
  assert.equal(fs.existsSync(directory), true);
});

test('creates consistent private SQLite backups and prunes retention-expired copies', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const active = await share(instance, { images: [], includeArchive: false });
  assert.equal(active.status, 201, active.text);
  const first = await backupMetadata({ db: instance.db, config: instance.config, now: Date.UTC(2026, 8, 8) });
  const firstPath = path.join(instance.config.backupsDir, first.filename);
  const staleTime = new Date(Date.UTC(2026, 6, 1));
  await fsp.utimes(firstPath, staleTime, staleTime);
  const second = await backupMetadata({
    db: instance.db,
    config: instance.config,
    now: Date.UTC(2026, 8, 8),
  });
  assert.equal(second.deletedBackups, 1);
  assert.equal(fs.existsSync(firstPath), false);
  const secondPath = path.join(instance.config.backupsDir, second.filename);
  const restored = new DatabaseSync(secondPath, { readOnly: true });
  assert.equal(restored.prepare('SELECT COUNT(*) AS count FROM shares').get().count, 1);
  assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  restored.close();
  const entries = await fsp.readdir(instance.config.backupsDir);
  assert.deepEqual(entries, [second.filename]);
  const restarted = await backupMetadata({ db: instance.db, config: instance.config, onlyIfDue: true });
  assert.equal(restarted.skipped, true);
  assert.deepEqual(await fsp.readdir(instance.config.backupsDir), entries);
});

test('pairing is one logical upload, supports receipt recovery, and management revokes only its share', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const uploadToken = await pair(instance);
  const upload = {
    requestId: randomUUID(),
    title: 'First',
    markdown: 'Text',
    images: [],
  };
  const first = await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${uploadToken}`)
    .send(upload)
    .expect(201);
  assert.equal(first.body.recovered, false);
  const replay = await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${uploadToken}`)
    .send(upload)
    .expect(200);
  assert.equal(replay.body.recovered, true);
  assert.equal(replay.body.id, first.body.id);
  assert.equal(replay.body.url, first.body.url);
  assert.equal(replay.body.managementToken, first.body.managementToken);
  await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${uploadToken}`)
    .send({
      ...upload,
      markdown: 'Changed',
    })
    .expect(409)
    .expect(({ body }) => assert.equal(body.error.code, 'idempotency_conflict'));

  const receipt = await instance.api
    .get(`/api/shares/receipt/${upload.requestId}`)
    .set('Authorization', `Bearer ${uploadToken}`)
    .expect(200);
  assert.equal(receipt.body.recovered, true);
  assert.equal(receipt.body.managementToken, first.body.managementToken);
  instance.db.prepare('DELETE FROM pairings WHERE token_hash = ?').run(tokenHash(uploadToken));
  await instance.api
    .get(`/api/shares/receipt/${upload.requestId}`)
    .set('Authorization', `Bearer ${uploadToken}`)
    .expect(200);
  await instance.api
    .get(`/api/shares/receipt/${randomUUID()}`)
    .set('Authorization', `Bearer ${uploadToken}`)
    .expect(404)
    .expect(({ body }) => assert.equal(body.error.code, 'receipt_not_found'));
  await instance.api
    .get(`/api/shares/receipt/${upload.requestId}`)
    .set('Authorization', `Bearer ${randomToken()}`)
    .expect(401);

  const listing = await instance.api
    .get('/api/shares')
    .set('Authorization', `Bearer ${first.body.managementToken}`)
    .expect(200);
  assert.equal(listing.body.shares.length, 1);
  assert.equal(listing.body.shares[0].id, first.body.id);
  assert.equal(listing.body.shares[0].url, null);
  await instance.api
    .post(`/api/shares/not-${first.body.id}/revoke`)
    .set('Authorization', `Bearer ${first.body.managementToken}`)
    .expect(404);
  await instance.api
    .post(`/api/shares/${first.body.id}/revoke`)
    .set('Authorization', `Bearer ${randomToken()}`)
    .expect(401);
  const revoked = await instance.api
    .post(`/api/shares/${first.body.id}/revoke`)
    .set('Authorization', `Bearer ${first.body.managementToken}`)
    .expect(200);
  assert.ok(revoked.body.revokedAt);
  const token = first.body.url.split('/').at(-1);
  await instance.api
    .get(`/s/${token}`)
    .expect(404)
    .expect(({ text }) => assert.match(text, /expired, or was revoked/));
  const repeated = await instance.api
    .post(`/api/shares/${first.body.id}/revoke`)
    .set('Authorization', `Bearer ${first.body.managementToken}`)
    .expect(200);
  assert.equal(repeated.body.revokedAt, revoked.body.revokedAt);
});

test('expired shares are unavailable and cleanup removes only records beyond grace', async (t) => {
  const instance = await fixture({ cleanupGraceMs: 1_000 });
  t.after(() => instance.destroy());
  const created = await share(instance, { images: [], includeArchive: false, expiresInDays: 1 });
  assert.equal(created.status, 201, created.text);
  const token = created.body.url.split('/').at(-1);
  instance.advance(24 * 60 * 60 * 1000 + 1);
  await instance.api.get(`/s/${token}`).expect(404);
  let cleanup = await cleanupExpired({
    db: instance.db,
    config: instance.config,
    now: Date.UTC(2026, 8, 9, 12, 0, 0, 1),
  });
  assert.equal(cleanup.deletedShares, 0);
  cleanup = await cleanupExpired({
    db: instance.db,
    config: instance.config,
    now: Date.UTC(2026, 8, 9, 12, 0, 1, 2),
  });
  assert.equal(cleanup.deletedShares, 1);
  assert.equal(instance.db.prepare('SELECT COUNT(*) AS count FROM shares').get().count, 0);
});

test('receipt recovery is bounded independently from share expiry', async (t) => {
  const instance = await fixture({ receiptRecoveryMs: 1_000 });
  t.after(() => instance.destroy());
  const uploadToken = await pair(instance);
  const upload = { requestId: randomUUID(), title: 'Recover once', markdown: 'Text', images: [] };
  await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${uploadToken}`)
    .send(upload)
    .expect(201);
  instance.advance(1_001);
  await instance.api
    .get(`/api/shares/receipt/${upload.requestId}`)
    .set('Authorization', `Bearer ${uploadToken}`)
    .expect(410)
    .expect(({ body }) => assert.equal(body.error.code, 'recovery_expired'));
  await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${uploadToken}`)
    .send(upload)
    .expect(410)
    .expect(({ body }) => assert.equal(body.error.code, 'recovery_expired'));
});

test('rejects expired pairing, unsafe names, non-PNG data, oversized content and invalid expiry', async (t) => {
  const instance = await fixture({
    pairingTtlMs: 1_000,
    maxMarkdownBytes: 8,
    maxBundleBytes: 128,
    maxImageBytes: 128,
  });
  t.after(() => instance.destroy());
  const expiredToken = await pair(instance);
  instance.advance(1_001);
  await instance.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${expiredToken}`)
    .send({ requestId: randomUUID(), title: 'Late', markdown: '', images: [] })
    .expect(401)
    .expect(({ body }) => assert.equal(body.error.code, 'pairing_expired'));

  const cases = [
    {
      requestId: randomUUID(),
      title: 'Unsafe',
      markdown: '',
      images: [{ filename: '../secret.png', dataBase64: onePixelPng.toString('base64') }],
    },
    {
      requestId: randomUUID(),
      title: 'Wrong type',
      markdown: '',
      images: [{ filename: 'safe.png', dataBase64: Buffer.from('<script>').toString('base64') }],
    },
    { requestId: randomUUID(), title: 'Too much', markdown: '123456789', images: [] },
    { requestId: randomUUID(), title: 'Forever', markdown: '', images: [], expiresInDays: 31 },
  ];
  for (const body of cases) {
    const response = await share(instance, { ...body, includeArchive: false });
    assert.ok([400, 413].includes(response.status), response.text);
    if (body.title === 'Unsafe')
      assert.match(response.body.error.message, /safe \.png filename without a path/);
  }
  await instance.api.get('/s/sequential-id').expect(404);
  await instance.api.get('/s/not-a-token/assets/%2e%2e%2fshares.sqlite').expect(404);
});

test('enforces service quota, request limits and endpoint rate limits with stable error shapes', async (t) => {
  const limited = await fixture({
    maxStorageBytes: 2,
    jsonLimit: '200b',
    rateLimits: {
      pairing: { windowMs: 60_000, limit: 1 },
      upload: { windowMs: 60_000, limit: 100 },
      publicRead: { windowMs: 60_000, limit: 100 },
    },
  });
  t.after(() => limited.destroy());
  const token = await pair(limited);
  await limited.api
    .post('/api/pairing')
    .set('Origin', origin)
    .send({})
    .expect(429)
    .expect(({ body }) => {
      assert.equal(body.error.code, 'rate_limited');
    });
  await limited.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${token}`)
    .send({ requestId: randomUUID(), title: 'Quota', markdown: 'abc', images: [] })
    .expect(507)
    .expect(({ body }) => assert.equal(body.error.code, 'quota_exceeded'));

  const bodyLimited = await fixture({ jsonLimit: '80b' });
  t.after(() => bodyLimited.destroy());
  const secondToken = await pair(bodyLimited);
  await bodyLimited.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({ requestId: randomUUID(), title: 'Body', markdown: 'x'.repeat(100), images: [] })
    .expect(413)
    .expect(({ body }) => assert.equal(body.error.code, 'payload_too_large'));
  await bodyLimited.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${secondToken}`)
    .set('Content-Type', 'application/json')
    .send('{')
    .expect(400)
    .expect(({ body }) => assert.equal(body.error.code, 'invalid_request'));

  const filesystemLimited = await fixture({ maxStorageBytes: 50 });
  t.after(() => filesystemLimited.destroy());
  const untrackedDirectory = path.join(filesystemLimited.config.uploadsDir, randomUUID());
  await fsp.mkdir(untrackedDirectory);
  await fsp.writeFile(path.join(untrackedDirectory, 'crash.bin'), Buffer.alloc(49));
  const filesystemResponse = await share(filesystemLimited, {
    title: 'Actual usage',
    markdown: 'xx',
    images: [],
    includeArchive: false,
  });
  assert.equal(filesystemResponse.status, 507);
  assert.equal(filesystemResponse.body.error.code, 'quota_exceeded');

  const parserLimited = await fixture({
    jsonLimit: '80b',
    rateLimits: {
      pairing: { windowMs: 60_000, limit: 100 },
      upload: { windowMs: 60_000, limit: 1 },
      publicRead: { windowMs: 60_000, limit: 100 },
    },
  });
  t.after(() => parserLimited.destroy());
  await parserLimited.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${randomToken()}`)
    .send({})
    .expect(401);
  await parserLimited.api
    .post('/api/shares')
    .set('Authorization', `Bearer ${randomToken()}`)
    .send({ padding: 'x'.repeat(200) })
    .expect(429)
    .expect(({ body }) => assert.equal(body.error.code, 'rate_limited'));

  const publicLimited = await fixture({
    rateLimits: {
      pairing: { windowMs: 60_000, limit: 100 },
      upload: { windowMs: 60_000, limit: 100 },
      publicRead: { windowMs: 60_000, limit: 1 },
    },
  });
  t.after(() => publicLimited.destroy());
  await publicLimited.api.get('/new').expect(200);
  await publicLimited.api
    .get(`/s/${randomToken()}`)
    .expect(429)
    .expect(({ body }) => {
      assert.equal(body.error.code, 'rate_limited');
    });
});

test('every service HTML entry uses byte-versioned assets while private pages remain no-store', async (t) => {
  const instance = await fixture({
    ownerAccessKeyHash: createHash('sha256').update('test-owner').digest('hex'),
  });
  t.after(() => instance.destroy());
  const receipt = await share(instance);
  assert.equal(receipt.status, 201);
  const publicPath = new URL(receipt.body.url).pathname;
  const entries = [
    ['/', 200, ['share.css']],
    ['/new', 200, ['share.css', 'new.js']],
    ['/owner', 200, ['owner.css', 'owner.js']],
    [publicPath, 200, ['share.css', 'share-copy.js']],
    [`/s/${randomToken()}`, 404, ['share.css']],
  ];
  for (const [route, status, names] of entries) {
    const page = await instance.api.get(route).expect(status);
    assertMetaCsp(page.text);
    assert.match(page.headers['cache-control'], route === '/' || route === '/new' ? /max-age=0/ : /no-store/);
    const head = page.text.split('</head>')[0];
    for (const name of names) {
      const bytes = fs.readFileSync(new URL(`../public/${name}`, import.meta.url));
      const hash = createHash('sha256').update(bytes).digest('hex');
      const url = `/static/${name}?v=${hash}`;
      assert.ok(head.includes(`"${url}"`), `${route} references current ${name}`);
      assert.ok(!head.includes(`"/static/${name}"`));
      const asset = await instance.api.get(url).expect(200);
      assert.equal(asset.text, bytes.toString('utf8'));
    }
  }
});

test('split shares keep original bundle numbers without a misleading local total', async (t) => {
  const instance = await fixture();
  t.after(() => instance.destroy());
  const created = await share(instance, {
    images: [],
    includeArchive: false,
    bundles: [
      { bundleNumber: 21, markdown: 'Part 21', imageFilename: null },
      { bundleNumber: 22, markdown: 'Part 22', imageFilename: null },
    ],
  });
  assert.equal(created.status, 201, created.text);
  const token = created.body.url.split('/').at(-1);
  const page = await instance.api.get(`/s/${token}`).expect(200);
  assert.match(page.text, /<h2>Bundle 21<\/h2>/);
  assert.match(page.text, /<h2>Bundle 22<\/h2>/);
  assert.doesNotMatch(page.text, /Bundle 21 <span>of 2/);
});
