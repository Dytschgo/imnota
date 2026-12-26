// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  commitScreenshotTransaction,
  discardScreenshotTransaction,
  listScreenshotTransactions,
  recoverScreenshotTransactions,
  screenshotTransactionBaseline,
  stageScreenshotTransaction,
} from './screenshot-transactions.js';
import { CommittedWriteError, writeNewFiles } from './files.js';
import { isCommittedWriteWarning } from '../src/shared/write-outcome.js';
import { interceptWrites } from '../src/test/intercept-writes.js';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const before = { 'a.json': 'annotation-A', 'b.md': 'description-A', 'project.json': '{"version":"A"}' };
const after = { 'a.json': 'annotation-B', 'b.md': 'description-B', 'project.json': '{"version":"B"}' };
type Files = Record<string, string>;

async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-crash-')));
  roots.push(root);
  for (const [name, source] of Object.entries(before)) await fs.writeFile(path.join(root, name), source);
  return root;
}
async function live(root: string): Promise<Files> {
  const entries = Object.keys(before).map(async (name) => [
    name,
    await fs.readFile(path.join(root, name), 'utf8'),
  ]);
  return Object.fromEntries(await Promise.all(entries)) as Files;
}
async function save(root: string) {
  const staged = await stageScreenshotTransaction(root, {
    kind: 'save',
    writes: Object.entries(after).map(([relativePath, source]) => ({
      relativePath,
      after: Buffer.from(source),
      expectedBefore: screenshotTransactionBaseline(Buffer.from(before[relativePath as keyof typeof before])),
    })),
  });
  return commitScreenshotTransaction(root, staged.token);
}

it('makes every journal blob durable before its manifest, and the journal before any live file', async () => {
  const root = await fixture();
  const steps: string[] = [];
  interceptWrites((label) => steps.push(label));
  await save(root);
  vi.restoreAllMocks();
  expect(await live(root)).toEqual(after);

  const manifest = steps.indexOf('rename manifest.json');
  const blobs = ['before', 'after'].flatMap((side) =>
    [0, 1, 2].map((index) => `flush ${side}-000${index}.bin`),
  );
  const lastBlob = Math.max(...blobs.map((blob) => steps.indexOf(blob)));
  for (const blob of blobs) expect(steps.indexOf(blob)).toBeGreaterThan(-1);
  expect(lastBlob).toBeLessThan(manifest);
  const firstLive = Math.min(...Object.keys(after).map((name) => steps.indexOf(`rename ${name}`)));
  expect(manifest).toBeLessThan(firstLive);

  const batch = steps.indexOf('flush txn');
  const journalNamed = steps.indexOf('flush .imnota-transactions');
  if (process.platform === 'win32') {
    // Node cannot flush a directory on Windows.
    expect([batch, journalNamed]).toEqual([-1, -1]);
  } else {
    expect(batch).toBeGreaterThan(lastBlob);
    expect(batch).toBeLessThan(manifest);
    // One directory flush covers the whole batch.
    expect(steps.slice(0, manifest).filter((step) => step === 'flush txn')).toHaveLength(1);
    expect(journalNamed).toBeGreaterThan(manifest);
    expect(journalNamed).toBeLessThan(firstLive);
  }
  expect(steps.indexOf('rename project.json')).toBeGreaterThan(steps.indexOf('rename a.json'));
  expect(steps.indexOf('rename project.json')).toBeGreaterThan(steps.indexOf('rename b.md'));
});

it('recovers exact old or new files when the process stops at any step of a save', async () => {
  const measured = await fixture();
  let total = 0;
  interceptWrites(() => total++);
  await save(measured);
  vi.restoreAllMocks();
  expect(total).toBeGreaterThan(30);

  const outcomes = { before: 0, after: 0 };
  for (let stop = 0; stop < total; stop++) {
    const root = await fixture();
    let step = 0;
    // Every later step fails too: a stopped process cannot run its own cleanup.
    interceptWrites((label) => {
      if (step++ >= stop) throw Object.assign(new Error(`stopped at ${label}`), { code: 'EIO' });
    });
    await save(root).catch(() => undefined);
    vi.restoreAllMocks();
    const recovered = await recoverScreenshotTransactions(root);
    const state = await live(root);
    const outcome = state['project.json'] === after['project.json'] ? 'after' : 'before';
    expect(state, `stopped at step ${stop}`).toEqual(outcome === 'after' ? after : before);
    outcomes[outcome]++;
    // A recovered project accepts the next save.
    if (outcome === 'before') {
      for (const entry of recovered)
        if (entry.candidateAvailable) await discardScreenshotTransaction(root, entry.token);
      expect((await save(root)).status).toBe('committed');
      expect(await live(root)).toEqual(after);
    }
    expect(await listScreenshotTransactions(root)).toEqual([]);
  }
  expect(outcomes.before).toBeGreaterThan(0);
  expect(outcomes.after).toBeGreaterThan(0);
  // About 60 interrupted saves, each recovered and most saved again with real flushes.
}, 30_000);

it.each(['rename manifest.json', 'flush txn', 'flush .imnota-transactions', 'flush project'])(
  'leaves no journal that blocks a later open when staging fails at %s',
  async (failAt) => {
    // Node cannot flush a directory on Windows, so only the rename can fail there.
    if (process.platform === 'win32' && failAt.startsWith('flush')) return;
    const root = path.join(await fixture(), 'project');
    await fs.mkdir(root);
    for (const [name, source] of Object.entries(before)) await fs.writeFile(path.join(root, name), source);
    const failure = Object.assign(new Error(`failed at ${failAt}`), { code: 'EIO' });
    let named = false;
    let failed = false;
    interceptWrites((label) => {
      // The directory flush of interest is the one after the manifest has its final name.
      if (!failed && label === failAt && (named || failAt.startsWith('rename'))) {
        failed = true;
        throw failure;
      }
      if (label === 'rename manifest.json') named = true;
    });
    const error = await save(root).catch((reason: unknown) => reason);
    vi.restoreAllMocks();
    expect(failed).toBe(true);
    // Nothing was replaced, so the failure must not claim a completed write.
    expect(error).toBe(failure);
    expect(error).not.toBeInstanceOf(CommittedWriteError);
    expect(await live(root)).toEqual(before);
    expect(await listScreenshotTransactions(root)).toEqual([]);

    // Another program or a later save moves the project on; opening it must still work.
    await fs.writeFile(path.join(root, 'project.json'), '{"version":"C"}');
    expect(await recoverScreenshotTransactions(root)).toEqual([]);
  },
);

it.skipIf(process.platform === 'win32')(
  'flushes an existing transaction root before retrying after a failed first stage',
  async () => {
    const root = path.join(await fixture(), 'project');
    await fs.mkdir(root);
    for (const [name, source] of Object.entries(before)) await fs.writeFile(path.join(root, name), source);
    let failed = false;
    interceptWrites((label) => {
      if (!failed && label === 'create after-0000.bin') {
        failed = true;
        throw new Error('controlled first-stage failure');
      }
    });
    await expect(save(root)).rejects.toThrow('controlled first-stage failure');
    vi.restoreAllMocks();
    expect(failed).toBe(true);
    const steps: string[] = [];
    interceptWrites((label) => steps.push(label));
    await save(root);
    vi.restoreAllMocks();
    const flushed = steps.indexOf('flush project');
    expect(flushed).toBeGreaterThan(-1);
    expect(flushed).toBeLessThan(steps.indexOf('rename a.json'));
  },
);

it('does not claim a completed write when a save was rolled back', async () => {
  if (process.platform === 'win32') return; // Node cannot flush a directory on Windows.
  const root = await fixture();
  const failure = Object.assign(new Error('flush failed'), { code: 'EIO' });
  let replaced = false;
  let failed = false;
  interceptWrites((label) => {
    if (label === 'rename a.json') replaced = true;
    if (replaced && !failed && label.startsWith('flush')) {
      failed = true;
      throw failure;
    }
  });
  const error = await save(root).catch((reason: unknown) => reason);
  vi.restoreAllMocks();
  expect(error).toMatchObject({ code: 'commit-failed', candidateAvailable: true, cause: failure });
  expect(isCommittedWriteWarning(error)).toBe(false);
  expect(await live(root)).toEqual(before);
});

it('removes the journal when a file changes while the save is being staged', async () => {
  const root = await fixture();
  const edited = '{"version":"C"}';
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to);
    if (path.basename(String(to)) === 'manifest.json')
      await fs.writeFile(path.join(root, 'project.json'), edited);
  });
  await expect(save(root)).rejects.toMatchObject({
    code: 'baseline-changed',
    token: undefined,
    candidateAvailable: false,
  });
  vi.restoreAllMocks();
  expect(await live(root)).toEqual({ ...before, 'project.json': edited });
  expect(await recoverScreenshotTransactions(root)).toEqual([]);
});

it('finishes in-flight files before reporting a batch failure', async () => {
  const root = await fixture();
  await fs.writeFile(path.join(root, 'two'), 'existing');
  const files = ['one', 'two', 'three', 'four', 'five'].map((name) => ({ name, content: Buffer.from(name) }));
  await expect(writeNewFiles(root, files)).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await fs.readFile(path.join(root, 'two'), 'utf8')).toBe('existing');
  expect(await fs.readFile(path.join(root, 'four'), 'utf8')).toBe('four');
  await expect(fs.stat(path.join(root, 'five'))).rejects.toMatchObject({ code: 'ENOENT' });
  const relative = path.relative(process.cwd(), root);
  // Windows has no relative path between drives.
  if (process.platform !== 'win32') expect(path.isAbsolute(relative)).toBe(false);
  await writeNewFiles(relative, [{ name: 'six', content: Buffer.from('six') }]);
  expect(await fs.readFile(path.join(root, 'six'), 'utf8')).toBe('six');
  await expect(writeNewFiles(root, [{ name: '../escape', content: Buffer.from('x') }])).rejects.toThrow(
    'invalid',
  );
});
