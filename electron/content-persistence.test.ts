// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectData, ProjectSnapshot } from '../src/shared/types.js';
import { orderedCollectionItems } from '../src/shared/content-items.js';
import { validateProject } from '../src/shared/schema.js';
import { emptyProject } from '../src/shared/utils.js';
import {
  ContentPersistenceService,
  drawingPngDimensions,
  EMPTY_DRAWING_PNG,
  EMPTY_EXCALIDRAW_SOURCE,
} from './content-persistence.js';
import { ihdrChunk, pngChunk, syntheticPng } from '../src/test/png-fixtures.js';
import { contentItemRelativePaths } from './content-paths.js';
import { recoverContentTrashTransactions } from './content-trash.js';
import { BackupService } from './backup-service.js';
import { DEFAULT_BACKUP_PREFERENCES } from '../src/shared/backups.js';
import { atomicWrite } from './files.js';
import {
  commitScreenshotTransaction,
  recoverScreenshotTransactions,
  replayScreenshotTransaction,
  screenshotTransactionBaseline,
  stageScreenshotTransaction,
} from './screenshot-transactions.js';

const temporary: string[] = [];
const changedDrawingImage = {
  filename: 'candidate.png',
  width: 1,
  height: 1,
  dataUrl:
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWNQCFjwHwADtAIQHQGQNQAAAABJRU5ErkJggg==',
};
const changedDrawingSource = EMPTY_EXCALIDRAW_SOURCE.replace('#ffffff', '#2050a0');

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporary.splice(0).map((entry) => fs.rm(entry, { recursive: true, force: true })));
});

async function fixture(beforeSchemaMigration?: (projectPath: string, project: ProjectData) => Promise<void>) {
  const projectPath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-content-')));
  temporary.push(projectPath);
  const project = emptyProject('Mixed content', '');
  project.updatedAt = '2026-09-07T00:00:00.000Z';
  await fs.writeFile(path.join(projectPath, 'project.json'), JSON.stringify(project, null, 2));
  let identifier = 0;
  const snapshot = async (target: string): Promise<ProjectSnapshot> => ({
    projectPath: target,
    project: validateProject(JSON.parse(await fs.readFile(path.join(target, 'project.json'), 'utf8'))),
    thumbnails: {},
    recoveryFound: false,
  });
  const service = new ContentPersistenceService({
    snapshot,
    beforeSchemaMigration,
    trashItem: (target) => fs.unlink(target),
    randomId: () => `00000000-0000-4000-8000-${String(++identifier).padStart(12, '0')}`,
    now: () => new Date('2026-09-07T00:00:00.000Z'),
    validatePng: (png, dimensions) => {
      expect(Buffer.from(png).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(dimensions.width * dimensions.height).toBeGreaterThan(0);
    },
  });
  return { projectPath, project, service, snapshot };
}

async function journalFiles(directory: string) {
  return Promise.all(
    (await fs.readdir(directory))
      .sort()
      .map(async (name) => [name, await fs.readFile(path.join(directory, name))] as const),
  );
}

async function cleanupBlockedUndo(kind: 'text' | 'drawing' = 'text') {
  const f = await fixture();
  const created = await f.service.create({
    projectPath: f.projectPath,
    collectionId: '001-collection',
    kind,
  });
  const item = created.project.contentItems![0];
  const deleted = await f.service.delete({ projectPath: f.projectPath, itemId: item.id });
  const blocked = {
    write: atomicWrite,
    removeDirectory: async () => {
      throw new Error('cleanup blocked');
    },
  };
  const retrying = new ContentPersistenceService({
    snapshot: f.snapshot,
    trashItem: (target) => fs.unlink(target),
    trashOperations: blocked,
  });
  await retrying.undoDelete({ projectPath: f.projectPath, undoToken: deleted.undoToken });
  return { ...f, item, deleted, blocked, retrying };
}

async function failedSaveFixture(rollbackFailure = false) {
  const f = await fixture();
  const created = await f.service.create({
    projectPath: f.projectPath,
    collectionId: '001-collection',
    kind: 'text',
  });
  const item = created.project.contentItems![0];
  const other = await f.service.create({
    projectPath: f.projectPath,
    collectionId: '001-collection',
    kind: 'text',
  });
  const otherItem = other.project.contentItems!.find((entry) => entry.id !== item.id)!;
  const loaded = await f.service.load({ projectPath: f.projectPath, itemId: item.id });
  const metadata = path.join(f.projectPath, 'project.json');
  const textFile = path.join(f.projectPath, contentItemRelativePaths(item).markdown!);
  const original = await fs.readFile(textFile);
  let injected = false;
  let rollbackBlocked = false;
  const retrying = new ContentPersistenceService({
    snapshot: f.snapshot,
    trashItem: (target) => fs.unlink(target),
    transactionOperations: {
      write: async (target, bytes) => {
        if (
          injected &&
          rollbackFailure &&
          !rollbackBlocked &&
          target === textFile &&
          Buffer.from(bytes).equals(original)
        ) {
          rollbackBlocked = true;
          throw new Error('controlled repair failure');
        }
        if (target === metadata && !injected) {
          injected = true;
          throw new Error('controlled precommit metadata failure');
        }
        await atomicWrite(target, bytes);
      },
      unlink: (target) => fs.unlink(target),
      removeDirectory: (target) => fs.rm(target, { recursive: true, force: true }),
    },
  });
  const request = {
    projectPath: f.projectPath,
    itemId: item.id,
    contentRevision: loaded.contentRevision,
    markdown: 'Retained retry draft',
  };
  await expect(retrying.save(request)).rejects.toThrow();
  expect(rollbackBlocked).toBe(rollbackFailure);
  const journalRoot = path.join(f.projectPath, '.imnota-transactions');
  const [token] = (await fs.readdir(journalRoot)).filter((name) => name.startsWith('txn-'));
  const failedDirectory = path.join(journalRoot, token);
  const failedFiles = await journalFiles(failedDirectory);
  const renamed = JSON.parse(await fs.readFile(metadata, 'utf8'));
  renamed.name = 'Independent saved metadata';
  await atomicWrite(metadata, JSON.stringify(renamed, null, 2));
  return {
    ...f,
    retrying,
    item,
    otherItem,
    request,
    metadata,
    textFile,
    journalRoot,
    failedDirectory,
    failedFiles,
  };
}

describe('native mixed content persistence', () => {
  it.each(['text', 'drawing'] as const)(
    'restores an archived collection only when a %s creation commits',
    async (kind) => {
      const { projectPath, project, service, snapshot } = await fixture();
      project.collections[0]!.archived = true;
      const projectFile = path.join(projectPath, 'project.json');
      await fs.writeFile(projectFile, JSON.stringify(project, null, 2));
      const created = await service.create({ projectPath, collectionId: '001-collection', kind });
      expect(created.project.collections[0]?.archived).toBe(false);
      expect((await snapshot(projectPath)).project.collections[0]?.archived).toBe(false);

      const archived = (await snapshot(projectPath)).project;
      archived.collections[0]!.archived = true;
      await fs.writeFile(projectFile, JSON.stringify(archived, null, 2));
      const duplicated = await service.duplicate({
        projectPath,
        itemId: created.project.contentItems![0]!.id,
      });
      expect(duplicated.project.collections[0]?.archived).toBe(false);
      expect(duplicated.project.contentItems).toHaveLength(2);
      expect((await snapshot(projectPath)).project.collections[0]?.archived).toBe(false);
    },
  );

  it('keeps an archived collection archived when creation cannot commit its project metadata', async () => {
    const { projectPath, project, snapshot } = await fixture();
    project.collections[0]!.archived = true;
    const projectFile = path.join(projectPath, 'project.json');
    await fs.writeFile(projectFile, JSON.stringify(project, null, 2));
    const before = await fs.readFile(projectFile);
    const failing = new ContentPersistenceService({
      snapshot,
      trashItem: (target) => fs.unlink(target),
      transactionOperations: {
        write: async (target, bytes) => {
          if (target === projectFile) throw new Error('metadata write failed');
          await atomicWrite(target, bytes);
        },
        unlink: (target) => fs.unlink(target),
        removeDirectory: (target) => fs.rm(target, { recursive: true, force: true }),
      },
    });
    await expect(
      failing.create({ projectPath, collectionId: '001-collection', kind: 'text' }),
    ).rejects.toThrow('metadata write failed');
    expect(await fs.readFile(projectFile)).toEqual(before);
    expect((await snapshot(projectPath)).project.collections[0]?.archived).toBe(true);
    expect((await snapshot(projectPath)).project.contentItems ?? []).toHaveLength(0);
  });

  it('preserves unexpected journal files and rejects a restored receipt without commit images', async () => {
    const { projectPath, deleted } = await cleanupBlockedUndo();
    const journal = path.join(projectPath, '.imnota-content-undo', deleted.undoToken);
    const extra = path.join(journal, 'unrelated.txt');
    await fs.writeFile(extra, 'Preserve this file');
    expect(await recoverContentTrashTransactions(projectPath)).toMatchObject([
      { status: 'undo-committed', warning: expect.stringContaining('unknown path') },
    ]);
    expect(await fs.readFile(extra, 'utf8')).toBe('Preserve this file');
    const manifestPath = path.join(journal, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    delete manifest.undoAfter;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await expect(recoverContentTrashTransactions(projectPath)).rejects.toThrow(/commit receipt/);
    expect(await fs.readFile(extra, 'utf8')).toBe('Preserve this file');
  });
  it('refuses adoption without a completion marker and preserves later external edits during recovery', async () => {
    const { projectPath, service, snapshot } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'text' });
    const item = created.project.contentItems![0];
    const deleted = await service.delete({ projectPath, itemId: item.id });
    const retrying = new ContentPersistenceService({
      snapshot,
      trashItem: (target) => fs.unlink(target),
      trashOperations: {
        write: async (target, bytes) => {
          if (
            path.basename(target) === 'manifest.json' &&
            JSON.parse(Buffer.from(bytes).toString()).phase === 'restored'
          )
            throw new Error('completion marker blocked');
          await atomicWrite(target, bytes);
        },
        removeDirectory: (target) => fs.rm(target, { recursive: true, force: true }),
      },
    });
    await expect(retrying.undoDelete({ projectPath, undoToken: deleted.undoToken })).rejects.toThrow(
      /Restore could not be confirmed:.*completion marker blocked/,
    );
    const target = path.join(projectPath, contentItemRelativePaths(item).markdown!);
    await fs.writeFile(target, 'External edit after Undo');
    const metadata = await fs.readFile(path.join(projectPath, 'project.json'));
    expect(await recoverContentTrashTransactions(projectPath)).toMatchObject([
      { status: 'undo-committed', undoAvailable: false },
    ]);
    expect(await fs.readFile(target, 'utf8')).toBe('External edit after Undo');
    expect(await fs.readFile(path.join(projectPath, 'project.json'))).toEqual(metadata);
  });

  it('does not clean a completed receipt transplanted into a different project', async () => {
    const { projectPath, deleted, retrying } = await cleanupBlockedUndo();
    const metadataPath = path.join(projectPath, 'project.json');
    const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
    metadata.id = 'different-project';
    await fs.writeFile(metadataPath, JSON.stringify(metadata, null, 2));
    await expect(recoverContentTrashTransactions(projectPath)).rejects.toThrow(/another project/);
    await expect(retrying.undoDelete({ projectPath, undoToken: deleted.undoToken })).rejects.toThrow(
      /different project/,
    );
    expect(await fs.readdir(path.join(projectPath, '.imnota-content-undo'))).toContain(deleted.undoToken);
  });
  it.each(['text', 'drawing'] as const)(
    'recovers completed %s Undo without overwriting later edits when cleanup was blocked',
    async (kind) => {
      const { projectPath, service, snapshot, item, deleted, blocked, retrying } =
        await cleanupBlockedUndo(kind);
      const loaded = await service.load({ projectPath, itemId: item.id });
      await service.save({
        projectPath,
        itemId: item.id,
        contentRevision: loaded.contentRevision,
        ...(kind === 'text'
          ? { markdown: 'Later text must survive' }
          : {
              source: changedDrawingSource,
              image: { ...changedDrawingImage, filename: loaded.image!.filename },
            }),
      });
      const files = ['project.json', ...Object.values(contentItemRelativePaths(item))];
      const read = () => Promise.all(files.map((file) => fs.readFile(path.join(projectPath, file))));
      const before = await read();
      expect(await recoverContentTrashTransactions(projectPath, blocked)).toMatchObject([
        { status: 'undo-committed', undoAvailable: false, warning: expect.stringContaining('cleanup') },
      ]);
      expect(await read()).toEqual(before);
      await expect(retrying.undoDelete({ projectPath, undoToken: deleted.undoToken })).resolves.toMatchObject(
        { project: (await snapshot(projectPath)).project },
      );
      expect(await read()).toEqual(before);
      expect(await recoverContentTrashTransactions(projectPath)).toMatchObject([
        { status: 'undo-committed', undoAvailable: false },
      ]);
      expect(await read()).toEqual(before);
      expect(await recoverContentTrashTransactions(projectPath)).toEqual([]);
    },
  );

  it.each([
    { kind: 'text' as const, boundary: 'markdown', rollbackFailure: false },
    { kind: 'text' as const, boundary: 'project.json', rollbackFailure: false },
    { kind: 'drawing' as const, boundary: 'source', rollbackFailure: false },
    { kind: 'drawing' as const, boundary: 'image', rollbackFailure: false },
    { kind: 'drawing' as const, boundary: 'project.json', rollbackFailure: false },
    { kind: 'text' as const, boundary: 'project.json', rollbackFailure: true },
    { kind: 'drawing' as const, boundary: 'project.json', rollbackFailure: true },
  ])(
    'recovers $kind after failure at $boundary (rollback failure: $rollbackFailure)',
    async ({ kind, boundary, rollbackFailure }) => {
      const { projectPath, service, snapshot } = await fixture();
      const created = await service.create({ projectPath, collectionId: '001-collection', kind });
      const item = created.project.contentItems![0];
      const unrelated = await service.create({ projectPath, collectionId: '001-collection', kind: 'text' });
      const paths = contentItemRelativePaths(item);
      const failPath = path.join(
        projectPath,
        boundary === 'project.json' ? boundary : paths[boundary as keyof typeof paths]!,
      );
      const allFiles = [
        'project.json',
        ...unrelated.project.contentItems!.flatMap((entry) => Object.values(contentItemRelativePaths(entry))),
      ];
      const read = () => Promise.all(allFiles.map((file) => fs.readFile(path.join(projectPath, file))));
      const baseline = await read();
      let failed = false;
      let rollbackBlocked = false;
      const rollbackTarget = path.join(projectPath, paths.markdown ?? paths.source!);
      const rollbackBytes = await fs.readFile(rollbackTarget);
      const failing = new ContentPersistenceService({
        snapshot,
        trashItem: (target) => fs.unlink(target),
        transactionOperations: {
          write: async (target, bytes) => {
            if (
              failed &&
              rollbackFailure &&
              !rollbackBlocked &&
              target === rollbackTarget &&
              Buffer.from(bytes).equals(rollbackBytes)
            ) {
              rollbackBlocked = true;
              throw new Error('injected rollback failure');
            }
            if (target === failPath && !failed) {
              failed = true;
              throw new Error('injected save failure');
            }
            await atomicWrite(target, bytes);
          },
          unlink: (target) => fs.unlink(target),
          removeDirectory: (target) => fs.rm(target, { recursive: true, force: true }),
        },
      });
      const loaded = await service.load({ projectPath, itemId: item.id });
      await expect(
        failing.save({
          projectPath,
          itemId: item.id,
          contentRevision: loaded.contentRevision,
          ...(kind === 'text'
            ? { markdown: 'Recovered candidate' }
            : {
                source: changedDrawingSource,
                image: { ...changedDrawingImage, filename: loaded.image!.filename },
              }),
        }),
      ).rejects.toThrow();
      expect(failed).toBe(true);
      if (!rollbackFailure) expect(await read()).toEqual(baseline);
      expect(rollbackBlocked).toBe(rollbackFailure);
      const recovery = await recoverScreenshotTransactions(projectPath);
      expect(await read()).toEqual(baseline);
      expect(recovery).toHaveLength(1);
      expect(recovery[0].candidateAvailable).toBe(true);
      await replayScreenshotTransaction(projectPath, recovery[0].token);
      const reopened = new ContentPersistenceService({ snapshot, trashItem: (target) => fs.unlink(target) });
      const recovered = await reopened.load({ projectPath, itemId: item.id });
      expect(kind === 'text' ? recovered.markdown : recovered.source).toBe(
        kind === 'text' ? 'Recovered candidate' : changedDrawingSource,
      );
      if (kind === 'drawing') expect(recovered.image?.dataUrl).toBe(changedDrawingImage.dataUrl);
      const after = await read();
      for (let i = 1; i < allFiles.length; i++)
        if (!Object.values(paths).includes(allFiles[i])) expect(after[i]).toEqual(baseline[i]);
    },
  );
  it.each([false, true])(
    'reopens after same-item Retry and independent metadata (repair failure: %s)',
    async (rollbackFailure) => {
      const f = await failedSaveFixture(rollbackFailure);
      const saved = await f.retrying.save(f.request);
      expect(saved.conflictCreated).toBe(false);
      expect(await fs.readFile(f.textFile, 'utf8')).toBe(f.request.markdown);
      const beforeOpen = await Promise.all([fs.readFile(f.metadata), fs.readFile(f.textFile)]);
      await expect(recoverScreenshotTransactions(f.projectPath)).resolves.toBeDefined();
      expect(await Promise.all([fs.readFile(f.metadata), fs.readFile(f.textFile)])).toEqual(beforeOpen);
      expect((await f.snapshot(f.projectPath)).project.name).toBe('Independent saved metadata');
      const preserved = (await fs.readdir(f.journalRoot)).filter((name) => name.startsWith('superseded-'));
      expect(preserved).toHaveLength(1);
      expect(await journalFiles(path.join(f.journalRoot, preserved[0]))).toEqual(f.failedFiles);
    },
  );

  it('does not transfer a failed journal when an unrelated item saves', async () => {
    const f = await failedSaveFixture();
    const other = await f.retrying.load({ projectPath: f.projectPath, itemId: f.otherItem.id });
    await f.retrying.save({
      projectPath: f.projectPath,
      itemId: f.otherItem.id,
      contentRevision: other.contentRevision,
      markdown: 'Independent item draft',
    });
    expect(await journalFiles(f.failedDirectory)).toEqual(f.failedFiles);
    expect((await fs.readdir(f.journalRoot)).some((name) => name.startsWith('superseded-'))).toBe(false);
    await expect(recoverScreenshotTransactions(f.projectPath)).resolves.toMatchObject([
      { status: 'superseded', candidateAvailable: false },
    ]);
  });

  it('opens after a restart without the witness, leaving live files and the journal intact', async () => {
    const f = await failedSaveFixture(true);
    const restarted = new ContentPersistenceService({
      snapshot: f.snapshot,
      trashItem: (target) => fs.unlink(target),
    });
    expect((await restarted.save(f.request)).conflictCreated).toBe(true);
    expect(await journalFiles(f.failedDirectory)).toEqual(f.failedFiles);
    const live = await fs.readFile(f.textFile);
    await expect(recoverScreenshotTransactions(f.projectPath)).resolves.toMatchObject([
      { status: 'superseded', candidateAvailable: false },
    ]);
    expect(await fs.readFile(f.textFile)).toEqual(live);
    const [aside] = (await fs.readdir(f.journalRoot)).filter((name) => name.startsWith('superseded-'));
    expect(await journalFiles(path.join(f.journalRoot, aside))).toEqual(f.failedFiles);
  });

  it('does not infer the same operation after a logical project replacement at the same path', async () => {
    const f = await failedSaveFixture(true);
    const replaced = JSON.parse(await fs.readFile(f.metadata, 'utf8'));
    replaced.id = 'project_replaced';
    await atomicWrite(f.metadata, JSON.stringify(replaced, null, 2));
    expect((await f.retrying.save(f.request)).conflictCreated).toBe(true);
    expect(await journalFiles(f.failedDirectory)).toEqual(f.failedFiles);
    const live = await fs.readFile(f.textFile);
    await expect(recoverScreenshotTransactions(f.projectPath)).resolves.toMatchObject([
      { status: 'superseded', candidateAvailable: false },
    ]);
    expect(await fs.readFile(f.textFile)).toEqual(live);
    const [aside] = (await fs.readdir(f.journalRoot)).filter((name) => name.startsWith('superseded-'));
    expect(await journalFiles(path.join(f.journalRoot, aside))).toEqual(f.failedFiles);
  });

  it.each(['changed draft', 'foreign bytes'] as const)(
    'keeps conflict-copy protection for an owned retry with %s',
    async (change) => {
      const f = await failedSaveFixture(true);
      const request =
        change === 'changed draft' ? { ...f.request, markdown: 'Newer retry draft' } : f.request;
      if (change === 'foreign bytes') await fs.writeFile(f.textFile, 'Foreign newer content');
      const original = await fs.readFile(f.textFile);
      const saved = await f.retrying.save(request);
      expect(saved.conflictCreated).toBe(true);
      expect(saved.itemId).not.toBe(f.item.id);
      expect(await fs.readFile(f.textFile)).toEqual(original);
      const copy = saved.snapshot.project.contentItems!.find((entry) => entry.id === saved.itemId)!;
      expect(
        await fs.readFile(path.join(f.projectPath, contentItemRelativePaths(copy).markdown!), 'utf8'),
      ).toBe(request.markdown);
      await expect(recoverScreenshotTransactions(f.projectPath)).resolves.toBeDefined();
      const [preserved] = (await fs.readdir(f.journalRoot)).filter((name) => name.startsWith('superseded-'));
      expect(await journalFiles(path.join(f.journalRoot, preserved))).toEqual(f.failedFiles);
    },
  );

  it('does not touch live files when transferring the prior journal is refused', async () => {
    const f = await failedSaveFixture();
    const before = await Promise.all([fs.readFile(f.metadata), fs.readFile(f.textFile)]);
    const rename = fs.rename.bind(fs);
    const refusal = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (source === f.failedDirectory)
        throw Object.assign(new Error('controlled archive refusal'), { code: 'EACCES' });
      return rename(source, destination);
    });
    await expect(f.retrying.save(f.request)).rejects.toThrow(/replacement save is staged/);
    expect(await Promise.all([fs.readFile(f.metadata), fs.readFile(f.textFile)])).toEqual(before);
    expect(await journalFiles(f.failedDirectory)).toEqual(f.failedFiles);
    expect((await fs.readdir(f.journalRoot)).filter((name) => name.startsWith('txn-'))).toHaveLength(2);
    refusal.mockRestore();
    await f.retrying.save(f.request);
    await expect(recoverScreenshotTransactions(f.projectPath)).resolves.toBeDefined();
    expect((await fs.readdir(f.journalRoot)).filter((name) => name.startsWith('superseded-'))).toHaveLength(
      2,
    );
  });

  it('rejects deletion of an unknown item without changing project metadata or content', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'text' });
    const before = await fs.readFile(path.join(projectPath, 'project.json'));
    const item = created.project.contentItems![0];
    const files = Object.values(contentItemRelativePaths(item)).map((relative) =>
      path.join(projectPath, relative),
    );
    const bytes = await Promise.all(files.map((file) => fs.readFile(file)));
    await expect(service.delete({ projectPath, itemId: 'does-not-belong' })).rejects.toThrow(/not found/i);
    expect(await fs.readFile(path.join(projectPath, 'project.json'))).toEqual(before);
    expect(await Promise.all(files.map((file) => fs.readFile(file)))).toEqual(bytes);
  });
  it.each(['text', 'drawing'] as const)(
    'publishes a real schema 3 snapshot before the first %s upgrades the project to schema 4',
    async (kind) => {
      const observations: Array<{ schemaVersion: number; contentExists: boolean }> = [];
      const backupHolder: { current: BackupService | null } = { current: null };
      let createdSnapshot = '';
      const { projectPath, service } = await fixture(async (target, project) => {
        observations.push({
          schemaVersion: project.schemaVersion,
          contentExists: Boolean(
            await fs.stat(path.join(target, 'project.v3.backup.json')).catch(() => null),
          ),
        });
        createdSnapshot = (await backupHolder.current!.createSnapshot(target, 'migration')).snapshotId;
      });
      const backupParent = `${projectPath}-backups`;
      temporary.push(backupParent);
      backupHolder.current = new BackupService({
        getLocation: () => backupParent,
        getWorkspace: () => path.dirname(projectPath),
        getPreferences: () => ({ ...DEFAULT_BACKUP_PREFERENCES, enabled: true }),
        now: () => new Date('2026-09-13T12:00:00.000Z'),
        randomId: () => '00000000-0000-4000-8000-000000000099',
      });
      const beforeProject = await fs.readFile(path.join(projectPath, 'project.json'));
      const created = await service.create({ projectPath, collectionId: '001-collection', kind });
      expect(observations).toEqual([{ schemaVersion: 3, contentExists: false }]);
      expect(created.project.schemaVersion).toBe(4);
      expect((await backupHolder.current.inspectSnapshot(createdSnapshot)).summary).toMatchObject({
        schemaVersion: 3,
        reason: 'migration',
      });
      const snapshotProject = path.join(
        backupParent,
        '.imnota-backups',
        'snapshots',
        createHash('sha256').update(created.project.id).digest('hex').slice(0, 32),
        createdSnapshot,
        'data',
        'project.json',
      );
      expect(await fs.readFile(snapshotProject)).toEqual(beforeProject);
    },
  );

  it('does not reuse an older migration backup even when it belongs to the same project', async () => {
    const { projectPath, service } = await fixture();
    const target = path.join(projectPath, 'project.json');
    const baseline = await fs.readFile(target);
    const older = JSON.parse(baseline.toString('utf8'));
    older.name = 'Old project name';
    const backup = Buffer.from(JSON.stringify(older, null, 2));
    await fs.writeFile(path.join(projectPath, 'project.v3.backup.json'), backup);
    await expect(
      service.create({ projectPath, collectionId: '001-collection', kind: 'text' }),
    ).rejects.toThrow(/backup differs/);
    expect(await fs.readFile(target)).toEqual(baseline);
    expect(await fs.readFile(path.join(projectPath, 'project.v3.backup.json'))).toEqual(backup);
  });
  it('upgrades on first create, writes a byte-exact v3 backup, and inserts after a screenshot', async () => {
    const { projectPath, project, service } = await fixture();
    project.screenshots = [
      {
        collectionId: '001-collection',
        id: 'shot_a',
        originalFilename: 'screen.png',
        storedFilename: 'screen.png',
        title: 'Screen',
        description: '',
        position: 0,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        priority: 'medium',
        annotationFile: 'collections/001-collection/annotations/screen.png.json',
        descriptionFile: 'collections/001-collection/descriptions/screen.png.md',
        originalWidth: 1,
        originalHeight: 1,
        includeInExport: true,
      },
    ];
    const version3Source = JSON.stringify(project, null, 2);
    await fs.writeFile(path.join(projectPath, 'project.json'), version3Source);
    const created = await service.create({
      projectPath,
      collectionId: '001-collection',
      kind: 'text',
      afterItemId: 'shot_a',
    });
    expect(created.project.schemaVersion).toBe(4);
    expect(orderedCollectionItems(created.project, '001-collection').map((item) => item.kind)).toEqual([
      'screenshot',
      'text',
    ]);
    expect(await fs.readFile(path.join(projectPath, 'project.v3.backup.json'), 'utf8')).toBe(version3Source);
    const item = created.project.contentItems![0];
    expect(await fs.readFile(path.join(projectPath, contentItemRelativePaths(item).markdown!), 'utf8')).toBe(
      '',
    );
  });

  it('creates a genuine empty scene and a structurally valid 160x120 white PNG', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({
      projectPath,
      collectionId: '001-collection',
      kind: 'drawing',
    });
    const item = created.project.contentItems![0];
    expect(item).toMatchObject({ kind: 'drawing', originalWidth: 160, originalHeight: 120 });
    const paths = contentItemRelativePaths(item);
    expect(await fs.readFile(path.join(projectPath, paths.source!), 'utf8')).toBe(EMPTY_EXCALIDRAW_SOURCE);
    expect(await fs.readFile(path.join(projectPath, paths.image!))).toEqual(EMPTY_DRAWING_PNG);
    const idatLength = EMPTY_DRAWING_PNG.readUInt32BE(33);
    const pixels = inflateSync(EMPTY_DRAWING_PNG.subarray(41, 41 + idatLength));
    expect([...pixels.subarray(0, 5)]).toEqual([0, 255, 255, 255, 255]);
    const loaded = await service.load({ projectPath, itemId: item.id });
    expect(loaded).toMatchObject({ source: EMPTY_EXCALIDRAW_SOURCE, image: { width: 160, height: 120 } });
  });

  it('round-trips text and preserves a stale autosave as a hidden conflict copy', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'text' });
    const itemId = created.project.contentItems![0].id;
    const empty = await service.load({ projectPath, itemId });
    const saved = await service.save({
      projectPath,
      itemId,
      contentRevision: empty.contentRevision,
      markdown: '# Current\n\nSaved body',
    });
    expect(saved.conflictCreated).toBe(false);
    expect((await service.load({ projectPath, itemId })).markdown).toBe('# Current\n\nSaved body');
    const conflict = await service.save({
      projectPath,
      itemId,
      contentRevision: empty.contentRevision,
      markdown: '# Stale but preserved',
    });
    expect(conflict.conflictCreated).toBe(true);
    expect(conflict.itemId).not.toBe(itemId);
    expect(conflict.snapshot.project.contentItems).toHaveLength(2);
    expect(conflict.snapshot.project.contentItems!.find((item) => item.id === conflict.itemId)).toMatchObject(
      {
        includeInExport: false,
        preview: '# Stale but preserved',
      },
    );
    expect((await service.load({ projectPath, itemId: conflict.itemId })).markdown).toBe(
      '# Stale but preserved',
    );
  });

  it('saves drawing JSON and PNG together and rejects malformed source before mutation', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'drawing' });
    const item = created.project.contentItems![0];
    const loaded = await service.load({ projectPath, itemId: item.id });
    const source = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      source: 'https://excalidraw.com',
      elements: [{ id: 'box', type: 'rectangle', x: 10, y: 12, width: 80, height: 40, version: 1 }],
      appState: { viewBackgroundColor: '#fff' },
      files: {},
    });
    const saved = await service.save({
      projectPath,
      itemId: item.id,
      contentRevision: loaded.contentRevision,
      source,
      image: loaded.image!,
    });
    expect(saved.conflictCreated).toBe(false);
    expect((await service.load({ projectPath, itemId: item.id })).source).toBe(source);
    await expect(
      service.save({
        projectPath,
        itemId: item.id,
        contentRevision: saved.contentRevision,
        source: JSON.stringify({
          type: 'excalidraw',
          version: 2,
          elements: [{ id: 'bad', type: 'rectangle', x: Number.NaN, y: 0, width: 1, height: 1 }],
          appState: {},
          files: {},
        }),
        image: loaded.image!,
      }),
    ).rejects.toThrow(/invalid Excalidraw element/);
    expect((await service.load({ projectPath, itemId: item.id })).source).toBe(source);

    const damaged = Buffer.from(EMPTY_DRAWING_PNG);
    damaged[damaged.length - 8] ^= 1;
    await expect(
      service.save({
        projectPath,
        itemId: item.id,
        contentRevision: saved.contentRevision,
        source,
        image: {
          ...loaded.image!,
          dataUrl: `data:image/png;base64,${damaged.toString('base64')}`,
        },
      }),
    ).rejects.toThrow(/CRC validation/);
  });

  it('saves and reloads a frame with its child and validates frame references', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'drawing' });
    const itemId = created.project.contentItems![0].id;
    const loaded = await service.load({ projectPath, itemId });
    const frame = {
      id: 'frame',
      type: 'frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      version: 1,
      name: 'Frame 1',
    };
    const child = {
      id: 'child',
      type: 'rectangle',
      x: 10,
      y: 10,
      width: 20,
      height: 20,
      version: 1,
      frameId: 'frame',
    };
    const scene = (elements: unknown[]) =>
      JSON.stringify({ type: 'excalidraw', version: 2, elements, appState: {}, files: {} });
    const source = scene([frame, child]);
    const saved = await service.save({
      projectPath,
      itemId,
      contentRevision: loaded.contentRevision,
      source,
      image: loaded.image!,
    });
    expect((await service.load({ projectPath, itemId })).source).toBe(source);
    for (const elements of [
      [{ ...frame, name: 42 }, child],
      [{ ...frame, width: -1 }, child],
      [frame, { ...child, frameId: 'child' }],
      [frame, { ...child, frameId: 42 }],
    ]) {
      await expect(
        service.save({
          projectPath,
          itemId,
          contentRevision: saved.contentRevision,
          source: scene(elements),
          image: loaded.image!,
        }),
      ).rejects.toThrow();
    }
    expect((await service.load({ projectPath, itemId })).source).toBe(source);
    // Released builds saved references to deleted frames, so those files must keep opening.
    const orphan = scene([{ ...child, frameId: 'missing' }]);
    await service.save({
      projectPath,
      itemId,
      contentRevision: saved.contentRevision,
      source: orphan,
      image: loaded.image!,
    });
    expect((await service.load({ projectPath, itemId })).source).toBe(orphan);
  });

  it.each(['a'.repeat(494) + '😀', 'a'.repeat(483) + '😀' + 'b'.repeat(15)])(
    'does not split an emoji when it shortens a copied drawing title',
    async (title) => {
      const { projectPath, service } = await fixture();
      const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'drawing' });
      const record = created.project.contentItems![0];
      if (record.kind === 'drawing') record.title = title;
      await fs.writeFile(path.join(projectPath, 'project.json'), JSON.stringify(created.project));
      const loaded = await service.load({ projectPath, itemId: record.id });
      const save = (source: string) =>
        service.save({
          projectPath,
          itemId: record.id,
          contentRevision: loaded.contentRevision,
          source,
          image: loaded.image!,
        });
      await save(changedDrawingSource);
      const conflict = await save(loaded.source!);
      expect(conflict.conflictCreated).toBe(true);
      const { project } = await service.duplicate({ projectPath, itemId: record.id });
      expect(project.contentItems).toHaveLength(3);
      for (const item of project.contentItems!)
        if (item.kind === 'drawing') expect(encodeURIComponent(item.title)).toBeTruthy();
    },
  );

  it('bounds generated drawing titles for conflict copies and duplicates', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'drawing' });
    const itemId = created.project.contentItems![0].id;
    const loaded = await service.load({ projectPath, itemId });
    const title = 'a'.repeat(500);
    const metadata = created.project;
    const record = metadata.contentItems![0];
    if (record.kind === 'drawing') record.title = title;
    await fs.writeFile(path.join(projectPath, 'project.json'), JSON.stringify(metadata));
    const saved = await service.save({
      projectPath,
      itemId,
      contentRevision: loaded.contentRevision,
      source: loaded.source!,
      image: loaded.image!,
    });
    const duplicate = await service.duplicate({ projectPath, itemId });
    const copy = duplicate.project.contentItems!.find((entry) => entry.id !== itemId)!;
    expect(copy.kind === 'drawing' && copy.title).toBe('a'.repeat(495) + ' copy');
    const original = duplicate.project.contentItems!.find((entry) => entry.id === itemId)!;
    await fs.writeFile(
      path.join(projectPath, contentItemRelativePaths(original).source!),
      changedDrawingSource,
    );
    const conflict = await service.save({
      projectPath,
      itemId,
      contentRevision: saved.contentRevision,
      source: loaded.source!,
      image: { ...changedDrawingImage, filename: loaded.image!.filename },
    });
    const conflictItem = conflict.snapshot.project.contentItems!.find(
      (entry) => entry.id === conflict.itemId,
    )!;
    expect(conflictItem.kind === 'drawing' && conflictItem.title).toBe('a'.repeat(484) + ' — Copy conflict');
  });

  it('duplicates byte-exact content and deletes/undoes it through a recoverable grant', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'text' });
    const itemId = created.project.contentItems![0].id;
    const loaded = await service.load({ projectPath, itemId });
    await service.save({
      projectPath,
      itemId,
      contentRevision: loaded.contentRevision,
      markdown: 'Durable body',
    });
    const duplicated = await service.duplicate({ projectPath, itemId });
    const duplicate = duplicated.project.contentItems!.find((item) => item.id !== itemId)!;
    expect((await service.load({ projectPath, itemId: duplicate.id })).markdown).toBe('Durable body');
    const deleted = await service.delete({ projectPath, itemId: duplicate.id });
    expect(deleted.snapshot.project.contentItems).toHaveLength(1);
    const grants = await recoverContentTrashTransactions(projectPath);
    expect(grants).toEqual([
      expect.objectContaining({ itemId: duplicate.id, undoAvailable: true, status: 'deletion-committed' }),
    ]);
    const restored = await service.undoDelete({ projectPath, undoToken: deleted.undoToken });
    expect(restored.project.contentItems).toHaveLength(2);
    expect((await service.load({ projectPath, itemId: duplicate.id })).markdown).toBe('Durable body');
  });

  it('keeps a drawing restorable locally when system trash fails partway', async () => {
    const { projectPath, service, snapshot } = await fixture();
    const created = await service.create({
      projectPath,
      collectionId: '001-collection',
      kind: 'drawing',
    });
    const item = created.project.contentItems![0];
    const paths = contentItemRelativePaths(item);
    const beforeSource = await fs.readFile(path.join(projectPath, paths.source!));
    const beforeImage = await fs.readFile(path.join(projectPath, paths.image!));
    let calls = 0;
    const failing = new ContentPersistenceService({
      snapshot,
      trashItem: async (target) => {
        calls += 1;
        if (calls === 2) throw new Error('simulated trash failure');
        await fs.unlink(target);
      },
    });
    const deleted = await failing.delete({ projectPath, itemId: item.id });
    expect(deleted.snapshot.warnings?.join(' ')).toContain('Recently deleted');
    expect(deleted.snapshot.project.contentItems).toHaveLength(0);
    await expect(fs.stat(path.join(projectPath, paths.source!))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(projectPath, paths.image!))).rejects.toMatchObject({ code: 'ENOENT' });
    await failing.undoDelete({ projectPath, undoToken: deleted.undoToken });
    expect(await fs.readFile(path.join(projectPath, paths.source!))).toEqual(beforeSource);
    expect(await fs.readFile(path.join(projectPath, paths.image!))).toEqual(beforeImage);
    expect((await snapshot(projectPath)).project.contentItems).toHaveLength(1);
  });

  it('preserves an occupied Undo path, then permits retry after the collision is resolved', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({
      projectPath,
      collectionId: '001-collection',
      kind: 'text',
    });
    const item = created.project.contentItems![0];
    const deleted = await service.delete({ projectPath, itemId: item.id });
    const target = path.join(projectPath, contentItemRelativePaths(item).markdown!);
    await fs.writeFile(target, 'external occupant');
    await expect(service.undoDelete({ projectPath, undoToken: deleted.undoToken })).rejects.toThrow(
      /occupied|changed/,
    );
    expect(await fs.readFile(target, 'utf8')).toBe('external occupant');
    await fs.unlink(target);
    const restored = await service.undoDelete({
      projectPath,
      undoToken: deleted.undoToken,
    });
    expect(restored.project.contentItems).toHaveLength(1);
    expect(await fs.readFile(target, 'utf8')).toBe('');
  });

  it('ignores operating-system files in the content Undo directory during recovery', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'text' });
    const deleted = await service.delete({ projectPath, itemId: created.project.contentItems![0].id });
    const undoRoot = path.join(projectPath, '.imnota-content-undo');
    await fs.writeFile(path.join(undoRoot, '.DS_Store'), 'finder');
    await fs.writeFile(path.join(undoRoot, 'Thumbs.db'), 'explorer');
    await fs.mkdir(path.join(undoRoot, 'unrelated-folder'));

    expect(await recoverContentTrashTransactions(projectPath)).toMatchObject([
      { undoToken: deleted.undoToken, status: 'deletion-committed', undoAvailable: true },
    ]);
    expect((await fs.readdir(undoRoot)).sort()).toEqual(
      ['.DS_Store', 'Thumbs.db', deleted.undoToken, 'unrelated-folder'].sort(),
    );
    const restored = await service.undoDelete({ projectPath, undoToken: deleted.undoToken });
    expect(restored.project.contentItems).toHaveLength(1);
  });

  it('still refuses a linked content Undo token directory', async () => {
    const { projectPath } = await fixture();
    const undoRoot = path.join(projectPath, '.imnota-content-undo');
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-content-')));
    temporary.push(outside);
    await fs.mkdir(undoRoot);
    await fs.symlink(
      outside,
      path.join(undoRoot, 'content-delete-00000000-0000-4000-8000-000000000001'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await expect(recoverContentTrashTransactions(projectPath)).rejects.toThrow('Linked');
  });

  it('moves a content Undo journal with an unreadable manifest aside so the project still opens', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'text' });
    const item = created.project.contentItems![0];
    const deleted = await service.delete({ projectPath, itemId: item.id });
    const undoRoot = path.join(projectPath, '.imnota-content-undo');
    await fs.writeFile(path.join(undoRoot, deleted.undoToken, 'manifest.json'), '');
    const reports: string[] = [];

    expect(
      await recoverContentTrashTransactions(projectPath, {
        write: atomicWrite,
        removeDirectory: (target) => fs.rm(target, { recursive: true, force: true }),
        damagedJournal: (report) => void reports.push(report.relativePath),
      }),
    ).toEqual([]);

    const [quarantined] = await fs.readdir(undoRoot);
    expect(quarantined).toMatch(new RegExp(`^damaged-${deleted.undoToken}-`));
    expect(reports).toEqual([`.imnota-content-undo/${quarantined}`]);
    // The deleted content stays on disk inside the quarantined journal.
    expect(await fs.readdir(path.join(undoRoot, quarantined))).toEqual(
      expect.arrayContaining(['content-0000.bin', 'manifest.json', 'metadata-before.bin']),
    );
    expect(await recoverContentTrashTransactions(projectPath)).toEqual([]);
  });
});

describe('drawing PNG structural messages', () => {
  it('keeps its own message for each structural defect', () => {
    const valid = syntheticPng(4, 3);
    const idat = pngChunk('IDAT', Buffer.alloc(3));
    const iend = pngChunk('IEND');
    const flipped = (index: number) => {
      const copy = Buffer.from(valid);
      copy[index] ^= 1;
      return copy;
    };
    const cases: Array<[Uint8Array, string]> = [
      [valid.subarray(0, 32), 'Drawing image is not a valid PNG.'],
      [flipped(0), 'Drawing image is not a valid PNG.'],
      [
        syntheticPng(4, 3, [pngChunk('tEXt', Buffer.alloc(13)), idat, iend]),
        'Drawing image is not a valid PNG.',
      ],
      [syntheticPng(16_385, 1), 'Drawing image dimensions are outside supported limits.'],
      [syntheticPng(8_000, 8_000), 'Drawing image dimensions are outside supported limits.'],
      [
        syntheticPng(4, 3, [ihdrChunk(4, 3, { 8: 16 }), idat, iend]),
        'Drawing PNG uses unsupported encoding.',
      ],
      [syntheticPng(4, 3, [ihdrChunk(4, 3, { 9: 1 }), idat, iend]), 'Drawing PNG uses unsupported encoding.'],
      [Buffer.concat([valid.subarray(0, 33), idat, Buffer.alloc(5)]), 'Drawing PNG is truncated.'],
      [
        Buffer.concat([
          valid.subarray(0, valid.length - 12),
          Buffer.from([0, 0, 0, 99]),
          Buffer.from('IEND'),
          Buffer.alloc(20),
        ]),
        'Drawing PNG contains a truncated chunk.',
      ],
      [flipped(valid.length - 20), 'Drawing PNG IDAT chunk failed CRC validation.'],
      [
        syntheticPng(4, 3, [
          ihdrChunk(4, 3),
          idat,
          ...Array.from({ length: 9_998 }, () => pngChunk('tEXt')),
          iend,
        ]),
        'Drawing PNG contains too many chunks.',
      ],
      [
        syntheticPng(4, 3, [ihdrChunk(4, 3), idat, pngChunk('IEND', Buffer.alloc(1))]),
        'Drawing PNG has an invalid ending.',
      ],
      [Buffer.concat([valid, Buffer.alloc(1)]), 'Drawing PNG has an invalid ending.'],
      [syntheticPng(4, 3, [ihdrChunk(4, 3), iend, idat]), 'Drawing PNG has an invalid ending.'],
      [syntheticPng(4, 3, [ihdrChunk(4, 3), iend]), 'Drawing PNG is incomplete.'],
      [syntheticPng(4, 3, [ihdrChunk(4, 3), idat]), 'Drawing PNG is incomplete.'],
    ];
    expect(drawingPngDimensions(valid)).toEqual({ width: 4, height: 3 });
    // A repeated IHDR stays an ordinary ancillary-looking chunk for drawings, as before.
    expect(drawingPngDimensions(syntheticPng(4, 3, [ihdrChunk(4, 3), ihdrChunk(4, 3), idat, iend]))).toEqual({
      width: 4,
      height: 3,
    });
    for (const [bytes, message] of cases) expect(() => drawingPngDimensions(bytes), message).toThrow(message);
  });

  it('rejects chunk types that are not ASCII letters, including high-bit aliases of critical chunks', () => {
    const idat = pngChunk('IDAT', Buffer.alloc(3));
    const iend = pngChunk('IEND');
    // '\u00c9END' has bytes C9 45 4E 44, a high-bit alias of IEND.
    for (const type of ['\u00c9END', '\u00c9HDR', '\u00c9DAT', 'I\u00c4AT', 'IEN\u00c4', '1HDR'])
      expect(
        () => drawingPngDimensions(syntheticPng(4, 3, [ihdrChunk(4, 3), pngChunk(type), idat, iend])),
        type,
      ).toThrow('Drawing PNG contains an invalid chunk type.');
    // A high-bit alias in place of the first IHDR is not a header at all.
    const aliasedHeader = Buffer.from(syntheticPng(4, 3));
    aliasedHeader[12] = 0xc9;
    expect(() => drawingPngDimensions(aliasedHeader)).toThrow('Drawing image is not a valid PNG.');
  });

  it('rejects an oversized drawing data URL with its size message before decoding it', async () => {
    const { projectPath, service } = await fixture();
    const created = await service.create({ projectPath, collectionId: '001-collection', kind: 'drawing' });
    const item = created.project.contentItems![0];
    const loaded = await service.load({ projectPath, itemId: item.id });
    const save = (dataUrl: string) =>
      service.save({
        projectPath,
        itemId: item.id,
        contentRevision: loaded.contentRevision,
        source: loaded.source!,
        image: { ...loaded.image!, dataUrl },
      });
    // 'A' * n decodes to floor(3n / 4) bytes: this is one character past the longest
    // payload that still fits in 100,000,000 bytes, with room for two '=' characters.
    const oversized = `data:image/png;base64,${'A'.repeat(133_333_335)}==`;
    const decodes = vi.spyOn(Buffer, 'from');
    await expect(save(oversized)).rejects.toThrow('Drawing PNG is too large.');
    await expect(save(`data:image/png;base64,${'*'.repeat(133_333_337)}`)).rejects.toThrow(
      'Drawing PNG is too large.',
    );
    expect(decodes.mock.calls.filter((call: unknown[]) => call[1] === 'base64')).toEqual([]);
    decodes.mockRestore();
    await expect(save('data:image/png;base64,AA AA')).rejects.toThrow(
      'Drawing image must be a base64 PNG data URL.',
    );
  });
});

describe('a drawing save that stopped partway', () => {
  /** Save a changed drawing, then stop every write once `liveWrites` project files were replaced. */
  async function stoppedDrawingSave(liveWrites: number) {
    const f = await fixture();
    const created = await f.service.create({
      projectPath: f.projectPath,
      collectionId: '001-collection',
      kind: 'drawing',
    });
    const item = created.project.contentItems![0];
    const paths = contentItemRelativePaths(item);
    const source = path.join(f.projectPath, paths.source!);
    const image = path.join(f.projectPath, paths.image!);
    const metadata = path.join(f.projectPath, 'project.json');
    const loaded = await f.service.load({ projectPath: f.projectPath, itemId: item.id });
    const before = { source: await fs.readFile(source), image: await fs.readFile(image) };
    let remaining = liveWrites;
    let stopped = false;
    const stopping = new ContentPersistenceService({
      snapshot: f.snapshot,
      trashItem: (target) => fs.unlink(target),
      transactionOperations: {
        write: async (target, bytes) => {
          if ([source, image, metadata].includes(target) && remaining-- === 0) stopped = true;
          if (stopped) throw new Error('process stopped');
          await atomicWrite(target, bytes);
        },
        unlink: (target) => fs.unlink(target),
        removeDirectory: async () => {
          throw new Error('process stopped');
        },
      },
    });
    const save = stopping.save({
      projectPath: f.projectPath,
      itemId: item.id,
      contentRevision: loaded.contentRevision,
      source: changedDrawingSource,
      image: { ...changedDrawingImage, filename: (item as { imageFilename: string }).imageFilename },
    });
    if (liveWrites < 3) await expect(save).rejects.toMatchObject({ code: 'rollback-failed' });
    else await save;
    const rename = async () => {
      const project = JSON.parse(await fs.readFile(metadata, 'utf8'));
      await fs.writeFile(metadata, JSON.stringify({ ...project, name: 'Renamed outside' }));
    };
    const load = () => f.service.load({ projectPath: f.projectPath, itemId: item.id });
    return { ...f, source, image, metadata, before, rename, load };
  }

  async function journalContents(projectPath: string) {
    const root = path.join(projectPath, '.imnota-transactions');
    const [aside, ...rest] = await fs.readdir(root);
    expect(rest).toEqual([]);
    expect(aside).toMatch(/^superseded-/);
    return Promise.all(
      (await fs.readdir(path.join(root, aside))).map((name) =>
        fs.readFile(path.join(root, aside, name), 'utf8'),
      ),
    );
  }

  it.each([1, 2])('returns to one complete version after %s replaced files and a rename', async (count) => {
    const f = await stoppedDrawingSave(count);
    await f.rename();
    const [result] = await recoverScreenshotTransactions(f.projectPath);
    expect(result).toMatchObject({ status: 'superseded', candidateAvailable: false });
    expect(result.warning).toContain('Half-saved drawings');
    expect(await fs.readFile(f.source)).toEqual(f.before.source);
    expect(await fs.readFile(f.image)).toEqual(f.before.image);
    expect(JSON.parse(await fs.readFile(f.metadata, 'utf8')).name).toBe('Renamed outside');
    await expect(f.load()).resolves.toMatchObject({ source: f.before.source.toString('utf8') });
    expect(await journalContents(f.projectPath)).toContain(changedDrawingSource);
    await expect(recoverScreenshotTransactions(f.projectPath)).resolves.toEqual([]);
  });

  it.each(['first', 'last'])('undoes two stopped saves in turn when the older sorts %s', async (position) => {
    const f = await stoppedDrawingSave(1);
    const root = path.join(f.projectPath, '.imnota-transactions');
    const [older] = await fs.readdir(root);
    const project = JSON.parse(await fs.readFile(f.metadata, 'utf8'));
    project.contentItems[0].updatedAt = '2026-09-09T00:00:00.000Z';
    const write = async (target: string, after: string) => ({
      relativePath: path.relative(f.projectPath, target).split(path.sep).join('/'),
      after: Buffer.from(after),
      expectedBefore: screenshotTransactionBaseline(await fs.readFile(target)),
    });
    const { token: newer } = await stageScreenshotTransaction(f.projectPath, {
      kind: 'content-save',
      writes: [
        await write(f.source, 'newer source'),
        await write(f.image, 'newer image'),
        await write(f.metadata, JSON.stringify(project)),
      ],
    });
    let stopped = false;
    await expect(
      commitScreenshotTransaction(f.projectPath, newer, {
        write: async (target, bytes) => {
          stopped ||= target === f.image;
          if (stopped) throw new Error('process stopped');
          await atomicWrite(target, bytes);
        },
        unlink: (target) => fs.unlink(target),
        removeDirectory: async () => undefined,
      }),
    ).rejects.toMatchObject({ code: 'rollback-failed' });
    // Journal names are random, so give each save a fixed place in the listing.
    const names = ['0', 'f'].map((digit) => `txn-${digit.repeat(8)}-0000-4000-8000-000000000000`);
    if (position === 'last') names.reverse();
    for (const [index, token] of [older, newer].entries()) {
      const manifestPath = path.join(root, token, 'manifest.json');
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      const createdAt = `2026-09-0${index + 1}T00:00:00.000Z`;
      await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, token: names[index], createdAt }));
      await fs.rename(path.join(root, token), path.join(root, names[index]));
    }
    await f.rename();
    const results = await recoverScreenshotTransactions(f.projectPath);
    expect(results.map(({ status }) => status)).toEqual(['superseded', 'superseded']);
    expect(await fs.readFile(f.source)).toEqual(f.before.source);
    expect(await fs.readFile(f.image)).toEqual(f.before.image);
  });

  it('keeps a title given to the drawing and still restores a pair that fits it', async () => {
    const f = await stoppedDrawingSave(2);
    const project = JSON.parse(await fs.readFile(f.metadata, 'utf8'));
    Object.assign(project.contentItems[0], { title: 'New title', updatedAt: '2026-09-08T00:00:00.000Z' });
    await fs.writeFile(f.metadata, JSON.stringify(project));
    await recoverScreenshotTransactions(f.projectPath);
    await expect(f.load()).resolves.toMatchObject({
      item: { title: 'New title' },
      source: f.before.source.toString('utf8'),
    });
  });

  it('completes the new pair when project.json already describes it', async () => {
    const f = await stoppedDrawingSave(1);
    const root = path.join(f.projectPath, '.imnota-transactions');
    const [token] = await fs.readdir(root);
    const manifest = JSON.parse(await fs.readFile(path.join(root, token, 'manifest.json'), 'utf8'));
    const commit = manifest.entries.at(-1);
    const saved = JSON.parse(await fs.readFile(path.join(root, token, commit.after.blob), 'utf8'));
    await fs.writeFile(f.metadata, JSON.stringify({ ...saved, name: 'Copied outside' }));
    await recoverScreenshotTransactions(f.projectPath);
    await expect(f.load()).resolves.toMatchObject({ source: changedDrawingSource });
  });

  it('leaves a later complete save of the same drawing alone', async () => {
    const f = await stoppedDrawingSave(1);
    const loaded = await f.load();
    const source = EMPTY_EXCALIDRAW_SOURCE.replace('#ffffff', '#00aa00');
    await f.service.save({
      projectPath: f.projectPath,
      itemId: loaded.item.id,
      contentRevision: loaded.contentRevision,
      source,
      image: {
        ...changedDrawingImage,
        filename: (loaded.item as { imageFilename: string }).imageFilename,
      },
    });
    const [result] = await recoverScreenshotTransactions(f.projectPath);
    expect(result).toMatchObject({ status: 'superseded' });
    await expect(f.load()).resolves.toMatchObject({ source });
  });

  it.each(['source', 'image'] as const)(
    'restores the pair when only its %s was edited and the other file never changed',
    async (edited) => {
      const f = await stoppedDrawingSave(1);
      const root = path.join(f.projectPath, '.imnota-transactions');
      const [token] = await fs.readdir(root);
      const manifestPath = path.join(root, token, 'manifest.json');
      // Make the unedited file identical in both versions, as when a drawing is only moved.
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      const suffix = edited === 'source' ? /\.png$/ : /\.(json|excalidraw)$/;
      const entry = manifest.entries.find((candidate: { relativePath: string }) =>
        suffix.test(candidate.relativePath),
      );
      await fs.copyFile(path.join(root, token, entry.before.blob), path.join(root, token, entry.after.blob));
      entry.after = { ...entry.before, blob: entry.after.blob };
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      await fs.writeFile(f.source, f.before.source);
      await fs.writeFile(f[edited], 'edited outside');
      const [result] = await recoverScreenshotTransactions(f.projectPath);
      expect(result).toMatchObject({ status: 'superseded' });
      expect(await fs.readFile(f.source)).toEqual(f.before.source);
      expect(await fs.readFile(f.image)).toEqual(f.before.image);
      expect(await journalContents(f.projectPath)).toContain('edited outside');
    },
  );

  it('finishes setting the save aside when its repair was interrupted', async () => {
    const f = await stoppedDrawingSave(2);
    await fs.writeFile(f.source, 'edited outside');
    const stop = async () => {
      throw new Error('process stopped');
    };
    await expect(
      recoverScreenshotTransactions(f.projectPath, {
        write: async (target, bytes) => (target === f.image ? stop() : atomicWrite(target, bytes)),
        unlink: stop,
        removeDirectory: stop,
      }),
    ).rejects.toThrow('process stopped');
    const [result] = await recoverScreenshotTransactions(f.projectPath);
    expect(result).toMatchObject({ status: 'superseded', candidateAvailable: false });
    expect(result.warning).toContain('Changed since then: collections/');
    expect(await fs.readFile(f.source)).toEqual(f.before.source);
    expect(await fs.readFile(f.image)).toEqual(f.before.image);
    expect(await journalContents(f.projectPath)).toContain('edited outside');
  });

  it('keeps the new drawing when the save had already reached project.json', async () => {
    const f = await stoppedDrawingSave(3);
    const manifest = path.join(f.projectPath, '.imnota-transactions');
    const [token] = await fs.readdir(manifest);
    const manifestPath = path.join(manifest, token, 'manifest.json');
    const recorded = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    await fs.writeFile(manifestPath, JSON.stringify({ ...recorded, phase: 'applying' }));
    await f.rename();
    const [result] = await recoverScreenshotTransactions(f.projectPath);
    expect(result).toMatchObject({ status: 'superseded' });
    await expect(f.load()).resolves.toMatchObject({ source: changedDrawingSource });
  });

  it.each([1, 2])('keeps a copy of an outside edit to the source after %s replaced files', async (count) => {
    const f = await stoppedDrawingSave(count);
    const edited = EMPTY_EXCALIDRAW_SOURCE.replace('#ffffff', '#aa0000');
    await fs.writeFile(f.source, edited);
    const [result] = await recoverScreenshotTransactions(f.projectPath);
    expect(result).toMatchObject({ status: 'superseded' });
    await expect(f.load()).resolves.toMatchObject({ source: f.before.source.toString('utf8') });
    expect(await fs.readFile(f.image)).toEqual(f.before.image);
    const kept = await journalContents(f.projectPath);
    expect(kept).toContain(edited);
    expect(kept).toContain(changedDrawingSource);
  });
});
