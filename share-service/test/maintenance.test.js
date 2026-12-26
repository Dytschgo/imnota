import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { directorySize, reconcileArtifacts } from '../src/maintenance.js';

test('directory size tolerates a file removed after enumeration but propagates other errors', async (t) => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'imnota-size-race-'));
  t.after(() => fsp.rm(directory, { recursive: true, force: true }));
  const target = path.join(directory, 'prompt.md');
  await fsp.writeFile(target, 'prompt');
  const stat = fsp.stat.bind(fsp);
  t.mock.method(fsp, 'stat', async (candidate, ...args) => {
    if (candidate === target) await fsp.unlink(target);
    return stat(candidate, ...args);
  });
  assert.equal(await directorySize(directory), 0);
  t.mock.restoreAll();
  await fsp.writeFile(target, 'prompt');
  t.mock.method(fsp, 'stat', async () => {
    throw Object.assign(new Error('denied'), { code: 'EACCES' });
  });
  await assert.rejects(directorySize(directory), { code: 'EACCES' });
});

test('startup reconciliation preserves recent artifacts and rechecks shares committed during scanning', async (t) => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'imnota-reconcile-race-'));
  t.after(() => fsp.rm(directory, { recursive: true, force: true }));
  const timestamp = Date.now();
  const staging = { id: 'recent', created_at: timestamp };
  const committed = new Set();
  const db = {
    prepare(sql) {
      return {
        all: () => (sql.includes('staging_uploads') ? [staging] : []),
        get: (id) => (committed.has(id) ? { id } : undefined),
        run: () => ({ changes: 1 }),
      };
    },
  };
  for (const name of ['recent', '.staging-recent', 'committing', 'old-orphan']) {
    await fsp.mkdir(path.join(directory, name));
    if (!name.includes('recent')) await fsp.utimes(path.join(directory, name), new Date(0), new Date(0));
  }
  const stat = fsp.stat.bind(fsp);
  t.mock.method(fsp, 'stat', async (candidate, ...args) => {
    const value = await stat(candidate, ...args);
    if (candidate === path.join(directory, 'committing')) committed.add('committing');
    return value;
  });
  await reconcileArtifacts({ db, config: { uploadsDir: directory, cleanupGraceMs: 60_000 }, now: timestamp });
  assert.deepEqual((await fsp.readdir(directory)).sort(), ['.staging-recent', 'committing', 'recent']);
});
