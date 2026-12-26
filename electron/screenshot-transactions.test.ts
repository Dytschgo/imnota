// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { atomicWrite } from './files.js';
import {
  commitScreenshotTransaction,
  discardScreenshotTransaction,
  listScreenshotTransactions,
  recoverScreenshotTransactions,
  replayScreenshotTransaction,
  ScreenshotTransactionError,
  screenshotTransactionBaseline,
  stageScreenshotTransaction,
  type ScreenshotTransactionOperations,
  type ScreenshotTransactionKind,
} from './screenshot-transactions.js';

const temporaryDirectories: string[] = [];

async function temporaryProject(): Promise<string> {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-screenshot-transaction-test-')),
  );
  temporaryDirectories.push(directory);
  return directory;
}

async function safeCleanup(directory: string): Promise<void> {
  const parent = await fs.realpath(os.tmpdir());
  const resolved = path.resolve(directory);
  if (
    path.dirname(resolved) !== parent ||
    !path.basename(resolved).startsWith('imnota-screenshot-transaction-test-')
  )
    throw new Error(`Refusing unsafe fixture cleanup: ${resolved}`);
  await fs.rm(resolved, { recursive: true, force: true });
}

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) await safeCleanup(directory);
});

const defaultUnlink = (target: string) => fs.unlink(target);
const defaultRemoveDirectory = (target: string) => fs.rm(target, { recursive: true, force: true });

function transactionWrite(relativePath: string, after: Uint8Array | null, before: Uint8Array | null) {
  return { relativePath, after, expectedBefore: screenshotTransactionBaseline(before) };
}

function faultingWrites(failTarget: string): ScreenshotTransactionOperations {
  let failed = false;
  return {
    write: async (target, content) => {
      if (!failed && target === failTarget) {
        failed = true;
        throw new Error(`injected write failure: ${path.basename(target)}`);
      }
      await atomicWrite(target, content);
    },
    unlink: defaultUnlink,
    removeDirectory: defaultRemoveDirectory,
  };
}

async function normalFixture(kind: ScreenshotTransactionKind = 'save') {
  const directory = await temporaryProject();
  const annotationPath = path.join(directory, 'collections/001/annotations/screen.json');
  const descriptionPath = path.join(directory, 'collections/001/descriptions/screen.md');
  const metadataPath = path.join(directory, 'project.json');
  const before = {
    annotation: Buffer.from('annotation-A\n'),
    description: Buffer.from('description-A\n'),
    metadata: Buffer.from('{"version":"A"}\n'),
  };
  const after = {
    annotation: Buffer.from('annotation-B\n'),
    description: Buffer.from('description-B\n'),
    metadata: Buffer.from('{"version":"B"}\n'),
  };
  await atomicWrite(annotationPath, before.annotation);
  await atomicWrite(descriptionPath, before.description);
  await atomicWrite(metadataPath, before.metadata);
  const staged = await stageScreenshotTransaction(directory, {
    kind,
    writes: [
      transactionWrite('collections/001/annotations/screen.json', after.annotation, before.annotation),
      transactionWrite('collections/001/descriptions/screen.md', after.description, before.description),
      transactionWrite('project.json', after.metadata, before.metadata),
    ],
  });
  return {
    directory,
    annotationPath,
    descriptionPath,
    metadataPath,
    before,
    after,
    staged,
  };
}

async function expectBytes(target: string, expected: Uint8Array): Promise<void> {
  expect(await fs.readFile(target)).toEqual(Buffer.from(expected));
}

describe('screenshot multi-file transactions', () => {
  it('does not expose an incomplete pre-manifest candidate or touch live bytes', async () => {
    const directory = await temporaryProject();
    const metadataPath = path.join(directory, 'project.json');
    const sidecarPath = path.join(directory, 'collections/001/annotations/screen.json');
    await atomicWrite(metadataPath, Buffer.from('metadata-A'));
    await atomicWrite(sidecarPath, Buffer.from('sidecar-A'));
    const operations: ScreenshotTransactionOperations = {
      write: async (target, content) => {
        await atomicWrite(target, content);
        if (path.basename(target) === 'after-0000.bin') throw new Error('injected staging failure');
      },
      unlink: defaultUnlink,
      removeDirectory: defaultRemoveDirectory,
    };
    await expect(
      stageScreenshotTransaction(
        directory,
        {
          kind: 'save',
          writes: [
            transactionWrite(
              'collections/001/annotations/screen.json',
              Buffer.from('sidecar-B'),
              Buffer.from('sidecar-A'),
            ),
            transactionWrite('project.json', Buffer.from('metadata-B'), Buffer.from('metadata-A')),
          ],
        },
        operations,
      ),
    ).rejects.toThrow('injected staging failure');
    await expectBytes(sidecarPath, Buffer.from('sidecar-A'));
    await expectBytes(metadataPath, Buffer.from('metadata-A'));
    expect(await fs.readdir(path.join(directory, '.imnota-transactions'))).toEqual([]);
    expect(await listScreenshotTransactions(directory)).toEqual([]);
  });

  it('preserves a missing-manifest transaction directory on startup discovery', async () => {
    const directory = await temporaryProject();
    const token = 'txn-00000000-0000-4000-8000-000000000001';
    const incomplete = path.join(directory, '.imnota-transactions', token);
    await fs.mkdir(incomplete, { recursive: true });
    await atomicWrite(path.join(incomplete, 'before-0000.bin'), Buffer.from('sensitive-baseline'));

    expect(await listScreenshotTransactions(directory)).toEqual([]);
    await expect(fs.stat(incomplete)).rejects.toMatchObject({ code: 'ENOENT' });
    const [quarantined] = await fs.readdir(path.dirname(incomplete));
    expect(quarantined).toContain('damaged-' + token);
    expect(
      await fs.readFile(path.join(path.dirname(incomplete), quarantined, 'before-0000.bin'), 'utf8'),
    ).toContain('sensitive-');
  });

  it('rejects caller-observed digest drift before creating a journal', async () => {
    const directory = await temporaryProject();
    const sidecarPath = path.join(directory, 'collections/001/annotations/screen.json');
    const metadataPath = path.join(directory, 'project.json');
    await atomicWrite(sidecarPath, Buffer.from('sidecar-current'));
    await atomicWrite(metadataPath, Buffer.from('metadata-A'));

    await expect(
      stageScreenshotTransaction(directory, {
        kind: 'save',
        writes: [
          transactionWrite(
            'collections/001/annotations/screen.json',
            Buffer.from('sidecar-candidate'),
            Buffer.from('sidecar-caller-observed'),
          ),
          transactionWrite('project.json', Buffer.from('metadata-B'), Buffer.from('metadata-A')),
        ],
      }),
    ).rejects.toMatchObject({ code: 'baseline-changed', token: undefined });
    await expect(fs.stat(path.join(directory, '.imnota-transactions'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expectBytes(sidecarPath, Buffer.from('sidecar-current'));
  });

  it('stages a complete candidate without changing live bytes and commits metadata last', async () => {
    const fixture = await normalFixture();
    await expectBytes(fixture.annotationPath, fixture.before.annotation);
    await expectBytes(fixture.descriptionPath, fixture.before.description);
    await expectBytes(fixture.metadataPath, fixture.before.metadata);
    expect(await listScreenshotTransactions(fixture.directory)).toMatchObject([
      { token: fixture.staged.token, kind: 'save', phase: 'staged' },
    ]);

    await expect(commitScreenshotTransaction(fixture.directory, fixture.staged.token)).resolves.toEqual({
      status: 'committed',
      cleanup: 'complete',
    });
    await expectBytes(fixture.annotationPath, fixture.after.annotation);
    await expectBytes(fixture.descriptionPath, fixture.after.description);
    await expectBytes(fixture.metadataPath, fixture.after.metadata);
    expect(await listScreenshotTransactions(fixture.directory)).toEqual([]);
  });

  it('commits a description-only save when the annotation sidecar is unchanged', async () => {
    const directory = await temporaryProject();
    const annotationPath = path.join(directory, 'collections/001/annotations/screen.json');
    const descriptionPath = path.join(directory, 'collections/001/descriptions/screen.md');
    const metadataPath = path.join(directory, 'project.json');
    await atomicWrite(annotationPath, Buffer.from('annotation-A'));
    await atomicWrite(descriptionPath, Buffer.from('description-A'));
    await atomicWrite(metadataPath, Buffer.from('{"revision":1}'));

    const staged = await stageScreenshotTransaction(directory, {
      kind: 'save',
      writes: [
        transactionWrite(
          'collections/001/annotations/screen.json',
          Buffer.from('annotation-A'),
          Buffer.from('annotation-A'),
        ),
        transactionWrite(
          'collections/001/descriptions/screen.md',
          Buffer.from('description-B'),
          Buffer.from('description-A'),
        ),
        transactionWrite('project.json', Buffer.from('{"revision":2}'), Buffer.from('{"revision":1}')),
      ],
    });

    await expect(commitScreenshotTransaction(directory, staged.token)).resolves.toMatchObject({
      status: 'committed',
    });
    await expectBytes(annotationPath, Buffer.from('annotation-A'));
    await expectBytes(descriptionPath, Buffer.from('description-B'));
    await expectBytes(metadataPath, Buffer.from('{"revision":2}'));
  });

  it('commits a title-only save when both sidecars are unchanged', async () => {
    const directory = await temporaryProject();
    const annotationPath = path.join(directory, 'collections/001/annotations/screen.json');
    const descriptionPath = path.join(directory, 'collections/001/descriptions/screen.md');
    const metadataPath = path.join(directory, 'project.json');
    await atomicWrite(annotationPath, Buffer.from('annotation-A'));
    await atomicWrite(descriptionPath, Buffer.from('description-A'));
    await atomicWrite(metadataPath, Buffer.from('{"title":"A","revision":1}'));

    const staged = await stageScreenshotTransaction(directory, {
      kind: 'save',
      writes: [
        transactionWrite(
          'collections/001/annotations/screen.json',
          Buffer.from('annotation-A'),
          Buffer.from('annotation-A'),
        ),
        transactionWrite(
          'collections/001/descriptions/screen.md',
          Buffer.from('description-A'),
          Buffer.from('description-A'),
        ),
        transactionWrite(
          'project.json',
          Buffer.from('{"title":"B","revision":2}'),
          Buffer.from('{"title":"A","revision":1}'),
        ),
      ],
    });

    await expect(commitScreenshotTransaction(directory, staged.token)).resolves.toMatchObject({
      status: 'committed',
    });
    await expectBytes(annotationPath, Buffer.from('annotation-A'));
    await expectBytes(descriptionPath, Buffer.from('description-A'));
    await expectBytes(metadataPath, Buffer.from('{"title":"B","revision":2}'));
  });

  it('commits an annotation-only recovery restore with unchanged description and changed metadata', async () => {
    const directory = await temporaryProject();
    const annotationPath = path.join(directory, 'collections/001/annotations/screen.json');
    const descriptionPath = path.join(directory, 'collections/001/descriptions/screen.md');
    const metadataPath = path.join(directory, 'project.json');
    await atomicWrite(annotationPath, Buffer.from('annotation-saved'));
    await atomicWrite(descriptionPath, Buffer.from('description-same'));
    await atomicWrite(metadataPath, Buffer.from('{"revision":7}'));

    const staged = await stageScreenshotTransaction(directory, {
      kind: 'recovery-restore',
      writes: [
        transactionWrite(
          'collections/001/annotations/screen.json',
          Buffer.from('annotation-recovered'),
          Buffer.from('annotation-saved'),
        ),
        transactionWrite(
          'collections/001/descriptions/screen.md',
          Buffer.from('description-same'),
          Buffer.from('description-same'),
        ),
        transactionWrite('project.json', Buffer.from('{"revision":8}'), Buffer.from('{"revision":7}')),
      ],
    });

    await expect(commitScreenshotTransaction(directory, staged.token)).resolves.toMatchObject({
      status: 'committed',
    });
    await expectBytes(annotationPath, Buffer.from('annotation-recovered'));
    await expectBytes(descriptionPath, Buffer.from('description-same'));
    await expectBytes(metadataPath, Buffer.from('{"revision":8}'));
  });

  it('rejects an annotation-only restore with identical project.json before journal writes', async () => {
    const directory = await temporaryProject();
    const annotationPath = path.join(directory, 'collections/001/annotations/screen.json');
    const metadataPath = path.join(directory, 'project.json');
    await atomicWrite(annotationPath, Buffer.from('annotation-saved'));
    await atomicWrite(metadataPath, Buffer.from('{"revision":7}'));
    let journalWrites = 0;
    const operations: ScreenshotTransactionOperations = {
      write: async (target, content) => {
        journalWrites += 1;
        await atomicWrite(target, content);
      },
      unlink: defaultUnlink,
      removeDirectory: defaultRemoveDirectory,
    };

    await expect(
      stageScreenshotTransaction(
        directory,
        {
          kind: 'recovery-restore',
          writes: [
            transactionWrite(
              'collections/001/annotations/screen.json',
              Buffer.from('annotation-recovered'),
              Buffer.from('annotation-saved'),
            ),
            transactionWrite('project.json', Buffer.from('{"revision":7}'), Buffer.from('{"revision":7}')),
          ],
        },
        operations,
      ),
    ).rejects.toMatchObject({ code: 'invalid-journal' });
    expect(journalWrites).toBe(0);
    await expectBytes(annotationPath, Buffer.from('annotation-saved'));
    await expectBytes(metadataPath, Buffer.from('{"revision":7}'));
    await expect(fs.stat(path.join(directory, '.imnota-transactions'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it.each(['annotation', 'description', 'metadata'] as const)(
    'restores byte-exact baseline when the %s write fails and preserves the candidate',
    async (failed) => {
      const fixture = await normalFixture();
      const target = {
        annotation: fixture.annotationPath,
        description: fixture.descriptionPath,
        metadata: fixture.metadataPath,
      }[failed];

      await expect(
        commitScreenshotTransaction(fixture.directory, fixture.staged.token, faultingWrites(target)),
      ).rejects.toMatchObject({
        code: 'commit-failed',
        token: fixture.staged.token,
        candidateAvailable: true,
      });
      await expectBytes(fixture.annotationPath, fixture.before.annotation);
      await expectBytes(fixture.descriptionPath, fixture.before.description);
      await expectBytes(fixture.metadataPath, fixture.before.metadata);
      expect(await listScreenshotTransactions(fixture.directory)).toMatchObject([
        { token: fixture.staged.token, phase: 'staged' },
      ]);

      await replayScreenshotTransaction(fixture.directory, fixture.staged.token);
      await expectBytes(fixture.annotationPath, fixture.after.annotation);
      await expectBytes(fixture.descriptionPath, fixture.after.description);
      await expectBytes(fixture.metadataPath, fixture.after.metadata);
    },
  );

  it.each(['image', 'annotation', 'description', 'metadata'] as const)(
    'rolls back allocated conflict paths when the %s write fails without touching the external source',
    async (failed) => {
      const directory = await temporaryProject();
      const source = path.join(directory, 'collections/001/screenshots/source.png');
      const allocated = {
        image: path.join(directory, 'collections/001/screenshots/conflict.png'),
        annotation: path.join(directory, 'collections/001/annotations/conflict.json'),
        description: path.join(directory, 'collections/001/descriptions/conflict.md'),
        metadata: path.join(directory, 'project.json'),
      };
      await atomicWrite(source, Buffer.from('external-version'));
      await atomicWrite(allocated.metadata, Buffer.from('{"screenshots":[]}'));
      const staged = await stageScreenshotTransaction(directory, {
        kind: 'conflict',
        writes: [
          transactionWrite('collections/001/screenshots/conflict.png', Buffer.from('candidate-image'), null),
          transactionWrite('collections/001/annotations/conflict.json', Buffer.from('candidate-notes'), null),
          transactionWrite('collections/001/descriptions/conflict.md', Buffer.from('candidate-text'), null),
          transactionWrite(
            'project.json',
            Buffer.from('{"screenshots":["conflict"]}'),
            Buffer.from('{"screenshots":[]}'),
          ),
        ],
      });

      await expect(
        commitScreenshotTransaction(directory, staged.token, faultingWrites(allocated[failed])),
      ).rejects.toBeInstanceOf(ScreenshotTransactionError);
      await expectBytes(source, Buffer.from('external-version'));
      for (const target of [allocated.image, allocated.annotation, allocated.description])
        await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
      await expectBytes(allocated.metadata, Buffer.from('{"screenshots":[]}'));
      expect(await listScreenshotTransactions(directory)).toHaveLength(1);

      await replayScreenshotTransaction(directory, staged.token);
      await expectBytes(source, Buffer.from('external-version'));
      await expectBytes(allocated.image, Buffer.from('candidate-image'));
      await expectBytes(allocated.annotation, Buffer.from('candidate-notes'));
      await expectBytes(allocated.description, Buffer.from('candidate-text'));
    },
  );

  it.each([
    'save',
    'capture',
    'conflict',
    'content-create',
    'content-save',
    'content-conflict',
    'content-duplicate',
  ] as const)(
    'opens after a settled failed %s and a later successful save, preserving the candidate',
    async (kind) => {
      const f = await normalFixture(kind);
      await expect(
        commitScreenshotTransaction(f.directory, f.staged.token, faultingWrites(f.metadataPath)),
      ).rejects.toMatchObject({ code: 'commit-failed' });
      const candidateDirectory = path.join(f.directory, '.imnota-transactions', f.staged.token);
      const candidateBytes = await fs.readFile(path.join(candidateDirectory, 'after-0000.bin'));
      const later = await stageScreenshotTransaction(f.directory, {
        kind: 'save',
        writes: [
          transactionWrite(
            'collections/001/annotations/screen.json',
            Buffer.from('later annotation'),
            f.before.annotation,
          ),
          transactionWrite('project.json', Buffer.from('later metadata'), f.before.metadata),
        ],
      });
      await commitScreenshotTransaction(f.directory, later.token);
      const [moved] = await recoverScreenshotTransactions(f.directory);
      expect(moved).toMatchObject({ token: f.staged.token, status: 'superseded', candidateAvailable: false });
      expect(moved.warning).toMatch(/kept in \.imnota-transactions\/superseded-txn-/);
      await expectBytes(f.metadataPath, Buffer.from('later metadata'));
      await expectBytes(f.annotationPath, Buffer.from('later annotation'));
      const [aside] = await fs.readdir(path.dirname(candidateDirectory));
      expect(moved.warning).toContain(aside);
      expect(await fs.readFile(path.join(path.dirname(candidateDirectory), aside, 'after-0000.bin'))).toEqual(
        candidateBytes,
      );
      // The next open has nothing left to ask about.
      expect(await recoverScreenshotTransactions(f.directory)).toEqual([]);
    },
  );

  it('opens after a rollback that could not be recorded and a later save', async () => {
    const f = await normalFixture();
    const faulty = faultingWrites(f.metadataPath);
    const write = faulty.write;
    faulty.write = async (target, content) => {
      if (path.basename(target) === 'manifest.json' && Buffer.from(content).includes('"phase": "staged"'))
        throw new Error('injected marker failure');
      await write(target, content);
    };
    await expect(commitScreenshotTransaction(f.directory, f.staged.token, faulty)).rejects.toMatchObject({
      code: 'rollback-failed',
    });
    expect(await listScreenshotTransactions(f.directory)).toMatchObject([{ phase: 'applying' }]);
    const later = await stageScreenshotTransaction(f.directory, {
      kind: 'save',
      writes: [
        // The retry keeps the failed annotation and changes only the title.
        transactionWrite('collections/001/annotations/screen.json', f.after.annotation, f.before.annotation),
        transactionWrite('project.json', Buffer.from('later metadata'), f.before.metadata),
      ],
    });
    await commitScreenshotTransaction(f.directory, later.token);
    await expect(recoverScreenshotTransactions(f.directory)).resolves.toMatchObject([
      {
        status: 'superseded',
        candidateAvailable: false,
        warning: expect.stringContaining('may already contain part of it'),
      },
    ]);
    await expectBytes(f.metadataPath, Buffer.from('later metadata'));
    await expectBytes(f.annotationPath, f.after.annotation);
    expect(await recoverScreenshotTransactions(f.directory)).toEqual([]);
  });

  it('still offers an earlier failed save after another save fails too', async () => {
    const f = await normalFixture();
    const second = await stageScreenshotTransaction(f.directory, {
      kind: 'save',
      writes: [
        transactionWrite('collections/001/other.md', Buffer.from('other'), null),
        transactionWrite('project.json', Buffer.from('second'), f.before.metadata),
      ],
    });
    for (const { token } of [f.staged, second])
      await expect(
        commitScreenshotTransaction(f.directory, token, faultingWrites(f.metadataPath)),
      ).rejects.toMatchObject({ code: 'commit-failed' });
    const recovered = await recoverScreenshotTransactions(f.directory);
    expect(recovered.map((item) => item.candidateAvailable)).toEqual([true, true]);
  });

  it('leaves an outside edit alone when the save cannot start', async () => {
    const f = await normalFixture();
    const operations: ScreenshotTransactionOperations = {
      write: async (target) => {
        if (path.basename(target) === 'manifest.json') {
          await atomicWrite(f.annotationPath, f.after.annotation);
          throw new Error('injected marker failure');
        }
      },
      unlink: defaultUnlink,
      removeDirectory: defaultRemoveDirectory,
    };
    await expect(commitScreenshotTransaction(f.directory, f.staged.token, operations)).rejects.toMatchObject({
      code: 'commit-failed',
      candidateAvailable: true,
    });
    await expectBytes(f.annotationPath, f.after.annotation);
    await expectBytes(f.metadataPath, f.before.metadata);
  });

  // A staged journal was never applied, or was rolled back completely. Matching bytes are not its own.
  it.each([
    ['the project moved on', 'after', 'later'],
    ['only a sidecar matches the candidate', 'after', 'before'],
    ['only project.json matches the candidate', 'before', 'after'],
  ] as const)(
    'leaves live files and the staged candidate alone when %s',
    async (_name, sidecar, metadata) => {
      const f = await normalFixture();
      const liveMetadata = metadata === 'later' ? Buffer.from('later metadata') : f[metadata].metadata;
      await atomicWrite(f.annotationPath, f[sidecar].annotation);
      await atomicWrite(f.metadataPath, liveMetadata);
      // The cleanup before another save must not treat it as committed either.
      const later = await stageScreenshotTransaction(f.directory, {
        kind: 'save',
        writes: [
          transactionWrite('collections/001/other.md', Buffer.from('other'), null),
          transactionWrite('project.json', Buffer.from('unused'), liveMetadata),
        ],
      });
      await discardScreenshotTransaction(f.directory, later.token);
      await expect(recoverScreenshotTransactions(f.directory)).resolves.toMatchObject([
        { token: f.staged.token, status: 'superseded', candidateAvailable: false },
      ]);
      await expectBytes(f.annotationPath, f[sidecar].annotation);
      await expectBytes(f.metadataPath, liveMetadata);
      const root = path.join(f.directory, '.imnota-transactions');
      const [aside] = await fs.readdir(root);
      await expectBytes(path.join(root, aside, 'after-0000.bin'), f.after.annotation);
    },
  );

  it('writes only journal phases that v0.4.0 can read', async () => {
    const f = await normalFixture();
    const phases = new Set<string>();
    const operations = faultingWrites(f.metadataPath);
    const write = operations.write;
    operations.write = async (target, content) => {
      if (path.basename(target) === 'manifest.json')
        phases.add(JSON.parse(Buffer.from(content).toString()).phase);
      await write(target, content);
    };
    await expect(commitScreenshotTransaction(f.directory, f.staged.token, operations)).rejects.toMatchObject({
      code: 'commit-failed',
    });
    await recoverScreenshotTransactions(f.directory, operations);
    expect([...phases].sort()).toEqual(['applying', 'staged']);
  });

  it('preserves a settled candidate when later metadata alone matches its commit image', async () => {
    const f = await normalFixture();
    await expect(
      commitScreenshotTransaction(f.directory, f.staged.token, faultingWrites(f.metadataPath)),
    ).rejects.toMatchObject({ code: 'commit-failed' });
    await atomicWrite(f.metadataPath, f.after.metadata);
    const later = await stageScreenshotTransaction(f.directory, {
      kind: 'save',
      writes: [
        transactionWrite(
          'collections/001/annotations/screen.json',
          Buffer.from('later annotation'),
          f.before.annotation,
        ),
        transactionWrite('project.json', Buffer.from('later metadata'), f.after.metadata),
      ],
    });
    expect(await listScreenshotTransactions(f.directory)).toHaveLength(2);
    await discardScreenshotTransaction(f.directory, later.token);
    await expect(replayScreenshotTransaction(f.directory, f.staged.token)).rejects.toMatchObject({
      code: 'baseline-changed',
    });
    await expectBytes(f.annotationPath, f.before.annotation);
    await expectBytes(f.metadataPath, f.after.metadata);
    expect(await listScreenshotTransactions(f.directory)).toMatchObject([
      { token: f.staged.token, phase: 'staged' },
    ]);
  });

  it('retains an applying journal when rollback fails, then repairs it on startup recovery', async () => {
    const fixture = await normalFixture();
    let candidateDescriptionFailed = false;
    let annotationRollbackFailed = false;
    const operations: ScreenshotTransactionOperations = {
      write: async (target, content) => {
        const bytes = Buffer.from(content);
        if (target === fixture.descriptionPath && bytes.equals(fixture.after.description)) {
          candidateDescriptionFailed = true;
          throw new Error('injected candidate failure');
        }
        if (
          candidateDescriptionFailed &&
          !annotationRollbackFailed &&
          target === fixture.annotationPath &&
          bytes.equals(fixture.before.annotation)
        ) {
          annotationRollbackFailed = true;
          throw new Error('injected rollback failure');
        }
        await atomicWrite(target, content);
      },
      unlink: defaultUnlink,
      removeDirectory: defaultRemoveDirectory,
    };

    await expect(
      commitScreenshotTransaction(fixture.directory, fixture.staged.token, operations),
    ).rejects.toMatchObject({ code: 'rollback-failed', candidateAvailable: true });
    await expectBytes(fixture.annotationPath, fixture.after.annotation);
    await expectBytes(fixture.descriptionPath, fixture.before.description);
    await expectBytes(fixture.metadataPath, fixture.before.metadata);

    await expect(recoverScreenshotTransactions(fixture.directory)).resolves.toMatchObject([
      { token: fixture.staged.token, status: 'baseline-restored', candidateAvailable: true },
    ]);
    await expectBytes(fixture.annotationPath, fixture.before.annotation);
    await replayScreenshotTransaction(fixture.directory, fixture.staged.token);
    await expectBytes(fixture.metadataPath, fixture.after.metadata);
  });

  it('recognizes the metadata commit point when cleanup fails and cleans it on recovery', async () => {
    const fixture = await normalFixture();
    const operations: ScreenshotTransactionOperations = {
      write: atomicWrite,
      unlink: defaultUnlink,
      removeDirectory: async () => {
        throw new Error('injected cleanup failure');
      },
    };
    await expect(
      commitScreenshotTransaction(fixture.directory, fixture.staged.token, operations),
    ).resolves.toMatchObject({ status: 'committed', cleanup: 'pending' });
    await expectBytes(fixture.metadataPath, fixture.after.metadata);
    expect(await listScreenshotTransactions(fixture.directory)).toMatchObject([
      { token: fixture.staged.token, phase: 'committed' },
    ]);
    const laterMetadata = Buffer.from('{"version":"later-save"}\n');
    await atomicWrite(fixture.metadataPath, laterMetadata);
    await expect(recoverScreenshotTransactions(fixture.directory)).resolves.toMatchObject([
      { token: fixture.staged.token, status: 'committed', cleanup: 'complete' },
    ]);
    await expectBytes(fixture.metadataPath, laterMetadata);
    expect(await listScreenshotTransactions(fixture.directory)).toEqual([]);
  });

  it('cleans a committed journal before a later save without comparing stale metadata', async () => {
    const fixture = await normalFixture();
    const cleanupFailure: ScreenshotTransactionOperations = {
      write: async (target, content) => {
        if (
          path.basename(target) === 'manifest.json' &&
          Buffer.from(content).toString('utf8').includes('"phase": "committed"')
        )
          throw new Error('injected commit receipt failure');
        await atomicWrite(target, content);
      },
      unlink: defaultUnlink,
      removeDirectory: async () => {
        throw new Error('injected cleanup failure');
      },
    };
    await expect(
      commitScreenshotTransaction(fixture.directory, fixture.staged.token, cleanupFailure),
    ).resolves.toMatchObject({ status: 'committed', cleanup: 'pending' });
    expect(await listScreenshotTransactions(fixture.directory)).toMatchObject([{ phase: 'applying' }]);

    const secondMetadata = Buffer.from('{"version":"C"}\n');
    const second = await stageScreenshotTransaction(fixture.directory, {
      kind: 'save',
      writes: [
        transactionWrite(
          'collections/001/annotations/screen.json',
          fixture.after.annotation,
          fixture.after.annotation,
        ),
        transactionWrite('project.json', secondMetadata, fixture.after.metadata),
      ],
    });
    expect((await listScreenshotTransactions(fixture.directory)).map((item) => item.token)).toEqual([
      second.token,
    ]);
    await commitScreenshotTransaction(fixture.directory, second.token);
    await expectBytes(fixture.metadataPath, secondMetadata);
    expect(await listScreenshotTransactions(fixture.directory)).toEqual([]);
  });

  it('reports success when the metadata write committed before its writer surfaced an error', async () => {
    const fixture = await normalFixture();
    let failed = false;
    const operations: ScreenshotTransactionOperations = {
      write: async (target, content) => {
        await atomicWrite(target, content);
        if (!failed && target === fixture.metadataPath) {
          failed = true;
          throw new Error('injected post-commit error');
        }
      },
      unlink: defaultUnlink,
      removeDirectory: defaultRemoveDirectory,
    };
    await expect(
      commitScreenshotTransaction(fixture.directory, fixture.staged.token, operations),
    ).resolves.toMatchObject({ status: 'committed' });
    await expectBytes(fixture.metadataPath, fixture.after.metadata);
    expect(await listScreenshotTransactions(fixture.directory)).toEqual([]);
  });

  it('repairs a persisted mid-application manifest before replaying the candidate', async () => {
    const fixture = await normalFixture();
    const transactionDirectory = path.join(fixture.directory, '.imnota-transactions', fixture.staged.token);
    const manifestPath = path.join(transactionDirectory, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    manifest.phase = 'applying';
    await atomicWrite(manifestPath, JSON.stringify(manifest, null, 2));
    await atomicWrite(fixture.annotationPath, fixture.after.annotation);

    await expect(recoverScreenshotTransactions(fixture.directory)).resolves.toMatchObject([
      { token: fixture.staged.token, status: 'baseline-restored', candidateAvailable: true },
    ]);
    await expectBytes(fixture.annotationPath, fixture.before.annotation);
    await expectBytes(fixture.metadataPath, fixture.before.metadata);
    await replayScreenshotTransaction(fixture.directory, fixture.staged.token);
    await expectBytes(fixture.metadataPath, fixture.after.metadata);
  });

  it('rejects an already occupied allocated path before creating a recoverable journal', async () => {
    const directory = await temporaryProject();
    const metadataPath = path.join(directory, 'project.json');
    const allocatedPath = path.join(directory, 'collections/001/screenshots/conflict.png');
    await atomicWrite(metadataPath, Buffer.from('metadata-A'));
    await atomicWrite(allocatedPath, Buffer.from('external'));

    await expect(
      stageScreenshotTransaction(directory, {
        kind: 'conflict',
        writes: [
          transactionWrite('collections/001/screenshots/conflict.png', Buffer.from('candidate'), null),
          transactionWrite('project.json', Buffer.from('metadata-B'), Buffer.from('metadata-A')),
        ],
      }),
    ).rejects.toMatchObject({ code: 'baseline-changed', candidateAvailable: false });
    await expectBytes(allocatedPath, Buffer.from('external'));
    await expectBytes(metadataPath, Buffer.from('metadata-A'));
    expect(await listScreenshotTransactions(directory)).toEqual([]);
  });

  it('aborts on a newly occupied path and preserves both the external bytes and candidate', async () => {
    const directory = await temporaryProject();
    const metadataPath = path.join(directory, 'project.json');
    const allocatedPath = path.join(directory, 'collections/001/screenshots/conflict.png');
    await atomicWrite(metadataPath, Buffer.from('metadata-A'));
    const staged = await stageScreenshotTransaction(directory, {
      kind: 'conflict',
      writes: [
        transactionWrite('collections/001/screenshots/conflict.png', Buffer.from('candidate'), null),
        transactionWrite('project.json', Buffer.from('metadata-B'), Buffer.from('metadata-A')),
      ],
    });
    await atomicWrite(allocatedPath, Buffer.from('external'));

    await expect(commitScreenshotTransaction(directory, staged.token)).rejects.toMatchObject({
      code: 'baseline-changed',
      candidateAvailable: true,
    });
    await expectBytes(allocatedPath, Buffer.from('external'));
    await expectBytes(metadataPath, Buffer.from('metadata-A'));
    expect(await listScreenshotTransactions(directory)).toHaveLength(1);
    await expect(discardScreenshotTransaction(directory, staged.token)).rejects.toMatchObject({
      code: 'baseline-changed',
    });
  });

  it('aborts when an existing baseline changes instead of clobbering it', async () => {
    const fixture = await normalFixture();
    await atomicWrite(fixture.descriptionPath, Buffer.from('external-description'));
    await expect(commitScreenshotTransaction(fixture.directory, fixture.staged.token)).rejects.toMatchObject({
      code: 'baseline-changed',
    });
    await expectBytes(fixture.descriptionPath, Buffer.from('external-description'));
    await expectBytes(fixture.metadataPath, fixture.before.metadata);
  });

  it('rejects aliases, traversal and linked project paths before writing outside the fixture', async () => {
    const directory = await temporaryProject();
    await atomicWrite(path.join(directory, 'project.json'), Buffer.from('A'));
    for (const relativePath of [
      '../outside',
      'collections/../outside',
      'collections\\001\\outside',
      'C:/outside',
    ]) {
      await expect(
        stageScreenshotTransaction(directory, {
          kind: 'save',
          writes: [
            transactionWrite(relativePath, Buffer.from('candidate'), null),
            transactionWrite('project.json', Buffer.from('B'), Buffer.from('A')),
          ],
        }),
      ).rejects.toMatchObject({ code: 'invalid-path' });
    }
    await expect(
      stageScreenshotTransaction(directory, {
        kind: 'save',
        writes: [
          transactionWrite('collections/Case/file', Buffer.from('one'), null),
          transactionWrite('collections/case/file', Buffer.from('two'), null),
          transactionWrite('project.json', Buffer.from('B'), Buffer.from('A')),
        ],
      }),
    ).rejects.toMatchObject({ code: 'invalid-path' });

    const alias = `${directory}-alias`;
    await fs.symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      await expect(
        stageScreenshotTransaction(alias, {
          kind: 'save',
          writes: [
            transactionWrite('sidecar', Buffer.from('candidate'), null),
            transactionWrite('project.json', Buffer.from('B'), Buffer.from('A')),
          ],
        }),
      ).rejects.toThrow('Linked');
    } finally {
      await fs.unlink(alias);
    }

    const outside = await temporaryProject();
    const linked = path.join(directory, 'collections', 'linked');
    await fs.mkdir(path.dirname(linked), { recursive: true });
    await fs.symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(
      stageScreenshotTransaction(directory, {
        kind: 'save',
        writes: [
          transactionWrite('collections/linked/candidate', Buffer.from('candidate'), null),
          transactionWrite('project.json', Buffer.from('B'), Buffer.from('A')),
        ],
      }),
    ).rejects.toThrow('Linked');
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('keeps the expanded recovery capacity bounded at 256 writes', async () => {
    const directory = await temporaryProject();
    const metadata = Buffer.from('metadata-A');
    await atomicWrite(path.join(directory, 'project.json'), metadata);
    await expect(
      stageScreenshotTransaction(directory, {
        kind: 'recovery-restore',
        writes: [
          ...Array.from({ length: 256 }, (_, index) =>
            transactionWrite(`sidecars/${index}.txt`, Buffer.from('candidate'), null),
          ),
          transactionWrite('project.json', Buffer.from('metadata-B'), metadata),
        ],
      }),
    ).rejects.toMatchObject({ code: 'invalid-journal' });
    expect(await listScreenshotTransactions(directory)).toEqual([]);
  });

  it.each(['', '{"version":1,"token":"txn-', '\0\0\0\0'])(
    'moves a journal with an unreadable manifest aside so open and save continue (%j)',
    async (damaged) => {
      const { directory, staged, before, after, annotationPath, metadataPath } = await normalFixture();
      const journalRoot = path.join(directory, '.imnota-transactions');
      await fs.writeFile(path.join(journalRoot, staged.token, 'manifest.json'), damaged);
      const reports: Array<{ token: string; relativePath: string }> = [];
      const operations: ScreenshotTransactionOperations = {
        write: atomicWrite,
        unlink: defaultUnlink,
        removeDirectory: defaultRemoveDirectory,
        damagedJournal: (report) => void reports.push(report),
      };

      expect(await recoverScreenshotTransactions(directory, operations)).toEqual([]);

      expect(reports).toHaveLength(1);
      expect(reports[0].token).toBe(staged.token);
      const [quarantined] = await fs.readdir(journalRoot);
      expect(quarantined).toMatch(new RegExp(`^damaged-${staged.token}-\\d{8}T\\d{6}Z-[0-9a-f]{8}$`));
      expect(reports[0].relativePath).toBe(`.imnota-transactions/${quarantined}`);
      // Nothing is deleted: the damaged manifest and every candidate blob stay recoverable.
      const preserved = await fs.readdir(path.join(journalRoot, quarantined));
      expect(preserved).toContain('manifest.json');
      expect(preserved.filter((name) => name.startsWith('after-'))).toHaveLength(3);
      await expectBytes(annotationPath, before.annotation);
      await expectBytes(metadataPath, before.metadata);

      // The quarantined journal no longer blocks recovery, listing, or the next save.
      expect(await recoverScreenshotTransactions(directory, operations)).toEqual([]);
      expect(await listScreenshotTransactions(directory)).toEqual([]);
      const next = await stageScreenshotTransaction(directory, {
        kind: 'save',
        writes: [
          transactionWrite('collections/001/annotations/screen.json', after.annotation, before.annotation),
          transactionWrite('project.json', after.metadata, before.metadata),
        ],
      });
      await expect(commitScreenshotTransaction(directory, next.token)).resolves.toMatchObject({
        status: 'committed',
      });
      await expectBytes(metadataPath, after.metadata);
      expect(await fs.readdir(journalRoot)).toEqual([quarantined]);
      expect(reports).toHaveLength(1);
    },
  );

  it('quarantines an unreadable journal found before staging instead of failing the save', async () => {
    const { directory, staged, before, after, metadataPath } = await normalFixture();
    const journalRoot = path.join(directory, '.imnota-transactions');
    await fs.writeFile(path.join(journalRoot, staged.token, 'manifest.json'), '{');
    const next = await stageScreenshotTransaction(directory, {
      kind: 'save',
      writes: [
        transactionWrite('collections/001/annotations/screen.json', after.annotation, before.annotation),
        transactionWrite('project.json', after.metadata, before.metadata),
      ],
    });
    await commitScreenshotTransaction(directory, next.token);
    await expectBytes(metadataPath, after.metadata);
    expect(await fs.readdir(journalRoot)).toEqual([expect.stringMatching(`^damaged-${staged.token}-`)]);
  });

  it('still fails closed for a readable manifest that fails validation and for direct use', async () => {
    const { directory, staged } = await normalFixture();
    const manifestPath = path.join(directory, '.imnota-transactions', staged.token, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, version: 2 }));
    await expect(recoverScreenshotTransactions(directory)).rejects.toMatchObject({ code: 'invalid-journal' });
    await fs.writeFile(manifestPath, '{');
    await expect(commitScreenshotTransaction(directory, staged.token)).rejects.toMatchObject({
      code: 'unreadable-journal',
      token: staged.token,
    });
    expect(await fs.readdir(path.join(directory, '.imnota-transactions'))).toEqual([staged.token]);
  });
});

describe('crash leftovers and outside edits', () => {
  const leaveManifestTemporary = (directory: string, token: string) =>
    fs.writeFile(
      path.join(
        directory,
        '.imnota-transactions',
        token,
        'manifest.json.tmp-00000000-0000-4000-8000-000000000000',
      ),
      '{"version":',
    );

  async function saveAgain(f: Awaited<ReturnType<typeof normalFixture>>) {
    const current = await fs.readFile(f.metadataPath);
    const description = await fs.readFile(f.descriptionPath);
    const later = await stageScreenshotTransaction(f.directory, {
      kind: 'save',
      writes: [
        transactionWrite('collections/001/descriptions/screen.md', Buffer.from('later'), description),
        transactionWrite('project.json', Buffer.from('later metadata'), current),
      ],
    });
    await commitScreenshotTransaction(f.directory, later.token);
    await expectBytes(f.descriptionPath, Buffer.from('later'));
  }

  it.each(['Keep', 'Restore'])('%s works when a manifest replacement was interrupted', async (choice) => {
    const f = await normalFixture();
    await leaveManifestTemporary(f.directory, f.staged.token);
    await expect(recoverScreenshotTransactions(f.directory)).resolves.toMatchObject([
      { status: 'candidate-staged' },
    ]);
    const warning =
      choice === 'Keep'
        ? await discardScreenshotTransaction(f.directory, f.staged.token)
        : (await replayScreenshotTransaction(f.directory, f.staged.token)).warning;
    await expectBytes(f.descriptionPath, choice === 'Keep' ? f.before.description : f.after.description);
    const [aside, ...rest] = await fs.readdir(path.join(f.directory, '.imnota-transactions'));
    expect(rest).toEqual([]);
    expect(warning).toContain(`.imnota-transactions/${aside}`);
    expect(await fs.readdir(path.join(f.directory, '.imnota-transactions', aside))).toHaveLength(8);
    await expect(recoverScreenshotTransactions(f.directory)).resolves.toEqual([]);
    await saveAgain(f);
  });

  it('saves again when recording an earlier commit was interrupted', async () => {
    const f = await normalFixture();
    await commitScreenshotTransaction(f.directory, f.staged.token, {
      write: atomicWrite,
      unlink: defaultUnlink,
      removeDirectory: async () => {
        throw new Error('interrupted');
      },
    });
    await leaveManifestTemporary(f.directory, f.staged.token);
    await saveAgain(f);
  });

  it('opens and keeps an outside edit made to a file the interrupted save had replaced', async () => {
    const f = await normalFixture();
    let stopped = false;
    const guard = <T extends unknown[]>(run: (...args: T) => Promise<void>) => {
      return async (...args: T) => {
        if (args[0] === f.metadataPath) stopped = true;
        if (stopped) throw new Error('process stopped');
        await run(...args);
      };
    };
    await expect(
      commitScreenshotTransaction(f.directory, f.staged.token, {
        write: guard(atomicWrite),
        unlink: guard(defaultUnlink),
        removeDirectory: guard(defaultRemoveDirectory),
      }),
    ).rejects.toMatchObject({ code: 'rollback-failed' });
    await fs.writeFile(f.descriptionPath, 'edited outside');
    const [result] = await recoverScreenshotTransactions(f.directory);
    expect(result).toMatchObject({ status: 'superseded', candidateAvailable: false });
    expect(result.warning).toContain('collections/001/descriptions/screen.md');
    await expectBytes(f.descriptionPath, Buffer.from('edited outside'));
    await expectBytes(f.annotationPath, f.after.annotation);
    await expect(recoverScreenshotTransactions(f.directory)).resolves.toEqual([]);
    await saveAgain(f);
  });
});
