// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { importTransactions } from '../src/test/import-transactions.js';
import { interceptWrites } from '../src/test/intercept-writes.js';
import type { ProjectData } from '../src/shared/types.js';
import { emptyProject } from '../src/shared/utils.js';
import { ensureCollection } from './collections.js';
import { atomicWrite } from './files.js';
import {
  discardScreenshotTransaction,
  recoverScreenshotTransactions,
  replayScreenshotTransaction,
} from './screenshot-transactions.js';
import { importScreenshot } from './screenshot-import.js';

const { createFromPath } = vi.hoisted(() => ({ createFromPath: vi.fn() }));
vi.mock('electron', () => ({ nativeImage: { createFromPath } }));

const roots: string[] = [];
beforeEach(() =>
  createFromPath
    .mockReset()
    .mockReturnValue({ isEmpty: () => false, getSize: () => ({ width: 2, height: 3 }) }),
);
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const folders = ['screenshots', 'annotations', 'descriptions'] as const;

async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-import-')));
  roots.push(root);
  const projectPath = path.join(root, 'project');
  const project = emptyProject('Import', '');
  const collectionId = project.collections[0].id;
  await ensureCollection(projectPath, collectionId);
  const metadata = path.join(projectPath, 'project.json');
  await fs.writeFile(metadata, JSON.stringify(project, null, 2));
  const source = path.join(root, 'picked.png');
  await fs.writeFile(source, 'picked image');
  const read = async () => JSON.parse(await fs.readFile(metadata, 'utf8')) as ProjectData;
  const host = {
    ...importTransactions(),
    atomicWrite,
    readProject: read,
    uniqueStoredName: async () => '001-picked.png',
    nextScreenshotPosition: () => 0,
  };
  /** Every file on disk must be listed by the project, and every listed file must exist. */
  const expectConsistent = async (context: string) => {
    const listed = (await read()).screenshots;
    const stored = await Promise.all(
      folders.map((folder) => fs.readdir(path.join(projectPath, 'collections', collectionId, folder))),
    );
    expect(stored, context).toEqual(
      listed.length ? [['001-picked.png'], ['001-picked.png.json'], ['001-picked.png.md']] : [[], [], []],
    );
    if (listed.length)
      expect(
        await fs.readFile(
          path.join(projectPath, 'collections', collectionId, 'screenshots', '001-picked.png'),
          'utf8',
        ),
      ).toBe('picked image');
    expect(await fs.readFile(source, 'utf8'), context).toBe('picked image');
    return listed.length;
  };
  return { projectPath, metadata, source, host, read, expectConsistent };
}

it('leaves no unlisted file when the process stops at any step of an import', async () => {
  const measured = await fixture();
  let total = 0;
  interceptWrites(() => total++);
  await importScreenshot(measured.host, measured.projectPath, measured.source);
  vi.restoreAllMocks();
  expect(await measured.expectConsistent('uninterrupted')).toBe(1);

  const outcomes = { rolledBack: 0, restored: 0, imported: 0 };
  for (let stop = 0; stop < total; stop++) {
    const project = await fixture();
    let step = 0;
    interceptWrites((label) => {
      if (step++ >= stop) throw Object.assign(new Error(`stopped at ${label}`), { code: 'EIO' });
    });
    await importScreenshot(project.host, project.projectPath, project.source).catch(() => undefined);
    vi.restoreAllMocks();
    const recovered = await recoverScreenshotTransactions(project.projectPath);
    const listed = await project.expectConsistent(`recovered after stop ${stop}`);
    const candidate = recovered.find((entry) => entry.candidateAvailable);
    if (!candidate) {
      outcomes[listed ? 'imported' : 'rolledBack']++;
      continue;
    }
    // Opening the project offers both choices; alternate so each is checked across the save.
    if (stop % 2) {
      await replayScreenshotTransaction(project.projectPath, candidate.token);
      expect(await project.expectConsistent(`restored after stop ${stop}`)).toBe(1);
      outcomes.restored++;
    } else {
      await discardScreenshotTransaction(project.projectPath, candidate.token);
      expect(await project.expectConsistent(`declined after stop ${stop}`)).toBe(0);
      outcomes.rolledBack++;
    }
  }
  expect(Math.min(...Object.values(outcomes))).toBeGreaterThan(0);
  // About 45 interrupted imports, each recovered with real flushes.
}, 30_000);

it('restores the project and leaves nothing to recover when a save step fails', async () => {
  const { host, projectPath, source, metadata, expectConsistent } = await fixture();
  const failure = Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
  const rename = fs.rename.bind(fs);
  const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === metadata) throw failure;
    await rename(from, to);
  });
  await expect(importScreenshot(host, projectPath, source)).rejects.toBe(failure);
  spy.mockRestore();
  expect(await expectConsistent('failed')).toBe(0);
  expect(await recoverScreenshotTransactions(projectPath)).toEqual([]);
  expect(await importScreenshot(host, projectPath, source)).toEqual([]);
  expect(await expectConsistent('retried')).toBe(1);
});

it('does not claim a completed write when an import was rolled back', async () => {
  const { host, projectPath, source, expectConsistent } = await fixture();
  const failure = Object.assign(new Error('flush failed'), { code: 'EIO' });
  let stored = false;
  let failed = false;
  interceptWrites((label) => {
    if (label === 'rename 001-picked.png') stored = true;
    if (stored && !failed && label.startsWith('flush')) {
      failed = true;
      throw failure;
    }
  });
  const error = await importScreenshot(host, projectPath, source).catch((reason: unknown) => reason);
  vi.restoreAllMocks();
  // Windows has no directory flush, so the next file's own flush fails there instead.
  expect(error).toBe(failure);
  expect(await expectConsistent('rolled back')).toBe(0);
  expect(await recoverScreenshotTransactions(projectPath)).toEqual([]);
});

it('does not overwrite a project edited while the import was prepared', async () => {
  const { host, projectPath, source, metadata, read, expectConsistent } = await fixture();
  const edited = { ...(await read()), name: 'Edited elsewhere' };
  await expect(
    importScreenshot(
      {
        ...host,
        uniqueStoredName: async () => {
          await fs.writeFile(metadata, JSON.stringify(edited));
          return '001-picked.png';
        },
      },
      projectPath,
      source,
    ),
  ).rejects.toThrow('changed');
  expect((await read()).name).toBe('Edited elsewhere');
  expect(await expectConsistent('edited')).toBe(0);
});

it('refuses an oversized image before the native decoder runs', async () => {
  const { host, projectPath, source, expectConsistent } = await fixture();
  const header = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).copy(header);
  header.write('IHDR', 12, 'latin1');
  header.writeUInt32BE(100_000, 16);
  header.writeUInt32BE(100_000, 20);
  await fs.writeFile(source, header);
  await expect(importScreenshot(host, projectPath, source)).rejects.toThrow(
    'picked.png is 100000 × 100000 pixels',
  );
  expect(createFromPath).not.toHaveBeenCalled();
  await fs.writeFile(source, 'picked image');
  expect(await expectConsistent('refused')).toBe(0);
});
