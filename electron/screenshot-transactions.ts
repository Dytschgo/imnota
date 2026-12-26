import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  assertNoLinks,
  atomicWrite,
  CommittedWriteError,
  isWithin,
  syncDirectoryEntry,
  writeNewFiles,
  type NewFile,
  type WriteNewFiles,
} from './files.js';
import { contentItemRelativePaths } from './content-paths.js';
import {
  quarantineDamagedJournal,
  type DamagedJournalReport,
  type DamagedJournalReporter,
} from './journal-quarantine.js';
import type { DrawingRecord } from '../src/shared/content-items.js';

const TRANSACTION_DIRECTORY = '.imnota-transactions';
const MAX_TRANSACTION_WRITES = 256;
const TOKEN_PATTERN = /^txn-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KINDS = [
  'save',
  'conflict',
  'recovery-restore',
  'content-create',
  'content-save',
  'content-conflict',
  'content-duplicate',
  'capture',
] as const;
// `applying` is durable before the first live write, and a complete rollback returns to `staged`.
// A staged journal therefore owns no live bytes, whatever the project looks like now. Released
// builds reject unknown phases, so do not add one.
const PHASES = ['staged', 'applying', 'committed'] as const;

export type ScreenshotTransactionKind = (typeof KINDS)[number];
type TransactionPhase = (typeof PHASES)[number];

type ScreenshotTransactionBaseline = { state: 'absent' } | { state: 'present'; sha256: string };

export interface ScreenshotTransactionWrite {
  relativePath: string;
  after: Uint8Array | null;
  expectedBefore: ScreenshotTransactionBaseline;
}

interface StageScreenshotTransactionInput {
  kind: ScreenshotTransactionKind;
  writes: ScreenshotTransactionWrite[];
}

export interface ScreenshotTransactionSummary {
  token: string;
  kind: ScreenshotTransactionKind;
  phase: TransactionPhase;
  paths: string[];
  createdAt: string;
}

export interface ScreenshotTransactionCommitResult {
  status: 'committed';
  cleanup: 'complete' | 'pending';
  warning?: string;
}

interface ScreenshotTransactionRecoveryResult {
  token: string;
  kind: ScreenshotTransactionKind;
  status: 'candidate-staged' | 'baseline-restored' | 'committed' | 'superseded';
  candidateAvailable: boolean;
  cleanup?: 'complete' | 'pending';
  warning?: string;
}

export interface ScreenshotTransactionOperations {
  write: typeof atomicWrite;
  /** Create the unreferenced journal blobs together. Without it, each goes through `write`. */
  writeNewFiles?: WriteNewFiles;
  unlink: (target: string) => Promise<void>;
  removeDirectory: (target: string) => Promise<void>;
  /** Told when an unreadable journal was moved aside instead of blocking open or save. */
  damagedJournal?: DamagedJournalReporter;
}

const defaultOperations: ScreenshotTransactionOperations = {
  write: atomicWrite,
  writeNewFiles,
  unlink: (target) => fs.unlink(target),
  removeDirectory: (target) => fs.rm(target, { recursive: true, force: true }),
};

type ErrorCode =
  | 'invalid-project'
  | 'invalid-path'
  | 'invalid-token'
  | 'invalid-journal'
  | 'unreadable-journal'
  | 'baseline-changed'
  | 'commit-failed'
  | 'rollback-failed'
  | 'cleanup-failed';

export class ScreenshotTransactionError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly token?: string,
    public readonly candidateAvailable = false,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ScreenshotTransactionError';
  }
}

interface StoredImage {
  present: boolean;
  size: number;
  sha256: string | null;
  blob: string | null;
}

interface TransactionEntry {
  relativePath: string;
  before: StoredImage;
  after: StoredImage;
}

interface TransactionManifest {
  version: 1;
  token: string;
  kind: ScreenshotTransactionKind;
  phase: TransactionPhase;
  createdAt: string;
  commitPath: 'project.json';
  entries: TransactionEntry[];
}

type LiveState = 'before' | 'after' | 'same' | 'other';

function sha256(value: Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export function screenshotTransactionBaseline(value: Uint8Array | null): ScreenshotTransactionBaseline {
  return value === null ? { state: 'absent' } : { state: 'present', sha256: sha256(value) };
}

function isBaseline(value: unknown): value is ScreenshotTransactionBaseline {
  if (!value || typeof value !== 'object') return false;
  const baseline = value as Record<string, unknown>;
  return (
    (baseline.state === 'absent' && Object.keys(baseline).length === 1) ||
    (baseline.state === 'present' &&
      Object.keys(baseline).length === 2 &&
      typeof baseline.sha256 === 'string' &&
      /^[0-9a-f]{64}$/.test(baseline.sha256))
  );
}

function matchesBaseline(value: Buffer | null, baseline: ScreenshotTransactionBaseline): boolean {
  return baseline.state === 'absent' ? value === null : value !== null && sha256(value) === baseline.sha256;
}

function strictToken(token: string): string {
  if (!TOKEN_PATTERN.test(token))
    throw new ScreenshotTransactionError('invalid-token', 'Invalid screenshot transaction token.');
  return token;
}

function strictRelativePath(value: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 1000 ||
    value.includes('\0') ||
    value.includes('\\') ||
    value.includes(':') ||
    path.posix.isAbsolute(value) ||
    path.win32.isAbsolute(value)
  )
    throw new ScreenshotTransactionError('invalid-path', `Unsafe transaction path: ${value}`);
  const parts = value.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..'))
    throw new ScreenshotTransactionError('invalid-path', `Unsafe transaction path: ${value}`);
  if (parts[0].toLowerCase() === TRANSACTION_DIRECTORY.toLowerCase())
    throw new ScreenshotTransactionError('invalid-path', 'Transactions cannot modify their own journal.');
  return value;
}

async function projectRoot(projectPath: string): Promise<string> {
  const root = path.resolve(projectPath);
  if (root === path.parse(root).root)
    throw new ScreenshotTransactionError('invalid-project', 'A filesystem root cannot be a project.');
  await assertNoLinks(root);
  const stat = await fs.stat(root).catch(() => null);
  if (!stat?.isDirectory())
    throw new ScreenshotTransactionError('invalid-project', 'The project directory is unavailable.');
  return root;
}

function livePath(root: string, relativePath: string): string {
  const target = path.resolve(root, ...strictRelativePath(relativePath).split('/'));
  if (target === root || !isWithin(root, target))
    throw new ScreenshotTransactionError('invalid-path', `Path leaves the project: ${relativePath}`);
  return target;
}

function journalRoot(root: string): string {
  return path.join(root, TRANSACTION_DIRECTORY);
}

function transactionDirectory(root: string, token: string): string {
  return path.join(journalRoot(root), strictToken(token));
}

export async function readOptional(target: string): Promise<Buffer | null> {
  await assertNoLinks(target);
  return fs.readFile(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

function storedImage(blob: string | null, value: Uint8Array | null): StoredImage {
  return value === null
    ? { present: false, size: 0, sha256: null, blob: null }
    : { present: true, size: value.byteLength, sha256: sha256(value), blob };
}

function sameStoredBytes(left: StoredImage, right: StoredImage): boolean {
  return left.present === right.present && left.size === right.size && left.sha256 === right.sha256;
}

function isStoredImage(value: unknown): value is StoredImage {
  if (!value || typeof value !== 'object') return false;
  const image = value as Record<string, unknown>;
  if (image.present === false) return image.size === 0 && image.sha256 === null && image.blob === null;
  return (
    image.present === true &&
    Number.isSafeInteger(image.size) &&
    (image.size as number) >= 0 &&
    typeof image.sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(image.sha256) &&
    typeof image.blob === 'string' &&
    /^(before|after)-[0-9]{4}\.bin$/.test(image.blob)
  );
}

export function parseScreenshotTransactionManifest(
  value: unknown,
  expectedToken: string,
): TransactionManifest {
  if (!value || typeof value !== 'object')
    throw new ScreenshotTransactionError('invalid-journal', 'Transaction manifest is not an object.');
  const input = value as Record<string, unknown>;
  if (
    input.version !== 1 ||
    input.token !== expectedToken ||
    !KINDS.includes(input.kind as ScreenshotTransactionKind) ||
    !PHASES.includes(input.phase as TransactionPhase) ||
    typeof input.createdAt !== 'string' ||
    input.commitPath !== 'project.json' ||
    !Array.isArray(input.entries) ||
    input.entries.length < 2 ||
    input.entries.length > MAX_TRANSACTION_WRITES
  )
    throw new ScreenshotTransactionError(
      'invalid-journal',
      'Transaction manifest failed validation.',
      expectedToken,
      true,
    );

  const entries: TransactionEntry[] = [];
  const paths = new Set<string>();
  const blobs = new Set<string>();
  for (const raw of input.entries) {
    if (!raw || typeof raw !== 'object')
      throw new ScreenshotTransactionError('invalid-journal', 'Transaction entry is invalid.');
    const entry = raw as Record<string, unknown>;
    if (typeof entry.relativePath !== 'string' || !isStoredImage(entry.before) || !isStoredImage(entry.after))
      throw new ScreenshotTransactionError('invalid-journal', 'Transaction entry failed validation.');
    const relativePath = strictRelativePath(entry.relativePath);
    const key = relativePath.toLowerCase();
    if (paths.has(key))
      throw new ScreenshotTransactionError('invalid-journal', 'Transaction contains aliased paths.');
    paths.add(key);
    for (const image of [entry.before, entry.after]) {
      if (image.blob) {
        if (blobs.has(image.blob))
          throw new ScreenshotTransactionError('invalid-journal', 'Transaction reuses a journal blob.');
        blobs.add(image.blob);
      }
    }
    entries.push({ relativePath, before: entry.before, after: entry.after });
  }
  const commits = entries.filter((entry) => entry.relativePath.toLowerCase() === 'project.json');
  if (commits.length !== 1)
    throw new ScreenshotTransactionError(
      'invalid-journal',
      'Transaction requires one project.json commit point.',
    );
  if (sameStoredBytes(commits[0].before, commits[0].after))
    throw new ScreenshotTransactionError(
      'invalid-journal',
      'project.json must change so the transaction has an unambiguous commit point.',
      expectedToken,
      true,
    );

  return {
    version: 1,
    token: expectedToken,
    kind: input.kind as ScreenshotTransactionKind,
    phase: input.phase as TransactionPhase,
    createdAt: input.createdAt,
    commitPath: 'project.json',
    entries,
  };
}

async function writeJournalFile(
  target: string,
  content: string | Uint8Array,
  operations: ScreenshotTransactionOperations,
): Promise<void> {
  await assertNoLinks(target);
  await operations.write(target, content);
  await assertNoLinks(target);
}

async function writeManifest(
  directory: string,
  manifest: TransactionManifest,
  operations: ScreenshotTransactionOperations,
): Promise<void> {
  await writeJournalFile(
    path.join(directory, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
    operations,
  );
}

async function loadManifest(
  root: string,
  token: string,
): Promise<{ directory: string; manifest: TransactionManifest }> {
  const directory = transactionDirectory(root, token);
  await assertNoLinks(directory);
  const source = await fs.readFile(path.join(directory, 'manifest.json'), 'utf8');
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new ScreenshotTransactionError(
      'unreadable-journal',
      'Transaction manifest is damaged and cannot be read.',
      token,
      false,
      { cause: error },
    );
  }
  return { directory, manifest: parseScreenshotTransactionManifest(value, token) };
}

/**
 * Discovery must not let one truncated manifest block every later open and save. A
 * manifest that is not JSON cannot describe a recoverable state, so its journal is
 * moved aside intact and reported. Manifests that parse but fail validation, and I/O
 * errors, still stop the operation.
 */
async function loadManifestOrQuarantine(
  root: string,
  token: string,
  operations: ScreenshotTransactionOperations,
): Promise<{ directory: string; manifest: TransactionManifest } | null> {
  try {
    return await loadManifest(root, token);
  } catch (error) {
    if (!(error instanceof ScreenshotTransactionError) || error.code !== 'unreadable-journal') throw error;
    const report = await quarantineDamagedJournal(root, transactionDirectory(root, token));
    await operations.damagedJournal?.(report);
    return null;
  }
}

async function imageBytes(directory: string, image: StoredImage): Promise<Buffer | null> {
  if (!image.present) return null;
  const target = path.join(directory, image.blob!);
  await assertNoLinks(target);
  const value = await fs.readFile(target);
  if (value.byteLength !== image.size || sha256(value) !== image.sha256)
    throw new ScreenshotTransactionError('invalid-journal', 'Transaction blob failed integrity validation.');
  return value;
}

export function equalBytes(left: Buffer | null, right: Buffer | null): boolean {
  return left === null ? right === null : right !== null && left.equals(right);
}

async function classifyLive(root: string, directory: string, entry: TransactionEntry): Promise<LiveState> {
  const current = await readOptional(livePath(root, entry.relativePath));
  const before = await imageBytes(directory, entry.before);
  const after = await imageBytes(directory, entry.after);
  const matchesBefore = equalBytes(current, before);
  const matchesAfter = equalBytes(current, after);
  if (matchesBefore && matchesAfter) return 'same';
  if (matchesBefore) return 'before';
  return matchesAfter ? 'after' : 'other';
}

function stateIsAccepted(state: LiveState, accepted: Array<'before' | 'after'>): boolean {
  return state === 'same' ? accepted.length > 0 : accepted.includes(state as 'before' | 'after');
}

async function applyImage(
  target: string,
  value: Buffer | null,
  operations: ScreenshotTransactionOperations,
): Promise<void> {
  await assertNoLinks(target);
  if (value === null) {
    await operations.unlink(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  } else {
    await operations.write(target, value);
  }
  await assertNoLinks(target);
}

async function setPhase(
  directory: string,
  manifest: TransactionManifest,
  phase: TransactionPhase,
  operations: ScreenshotTransactionOperations,
): Promise<TransactionManifest> {
  const next = { ...manifest, phase };
  await writeManifest(directory, next, operations);
  return next;
}

async function assertExpectedState(
  root: string,
  directory: string,
  entries: TransactionEntry[],
  accepted: Array<'before' | 'after'>,
): Promise<void> {
  const collisions: string[] = [];
  for (const entry of entries) {
    const state = await classifyLive(root, directory, entry);
    if (!stateIsAccepted(state, accepted)) collisions.push(entry.relativePath);
  }
  if (collisions.length)
    throw new ScreenshotTransactionError(
      'baseline-changed',
      `Transaction stopped because these paths changed externally: ${collisions.join(', ')}`,
      path.basename(directory),
      true,
    );
}

async function rollbackToBefore(
  root: string,
  directory: string,
  manifest: TransactionManifest,
  operations: ScreenshotTransactionOperations,
): Promise<void> {
  const commit = manifest.entries.find((entry) => entry.relativePath.toLowerCase() === 'project.json')!;
  const commitState = await classifyLive(root, directory, commit);
  if (commitState === 'after') return;
  if (commitState === 'same')
    throw new ScreenshotTransactionError(
      'invalid-journal',
      'project.json does not provide a distinct transaction commit point.',
      manifest.token,
      true,
    );
  if (commitState === 'other')
    throw new ScreenshotTransactionError(
      'baseline-changed',
      'project.json changed externally; transaction data was preserved without overwriting it.',
      manifest.token,
      true,
    );

  const failures: string[] = [];
  const entries = manifest.entries.filter((entry) => entry !== commit).reverse();
  for (const entry of entries) {
    try {
      const state = await classifyLive(root, directory, entry);
      if (state === 'other') {
        failures.push(`${entry.relativePath} changed externally`);
        continue;
      }
      if (state === 'after') {
        await applyImage(
          livePath(root, entry.relativePath),
          await imageBytes(directory, entry.before),
          operations,
        );
        if (!stateIsAccepted(await classifyLive(root, directory, entry), ['before']))
          failures.push(`${entry.relativePath} did not restore byte-exactly`);
      }
    } catch (error) {
      failures.push(`${entry.relativePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length)
    throw new ScreenshotTransactionError(
      'rollback-failed',
      `Transaction rollback needs recovery: ${failures.join('; ')}`,
      manifest.token,
      true,
    );
}

function expectedJournalFiles(manifest: TransactionManifest): Set<string> {
  const expected = new Set(['manifest.json']);
  for (const entry of manifest.entries)
    for (const image of [entry.before, entry.after]) if (image.blob) expected.add(image.blob);
  return expected;
}

/**
 * Remove a settled journal. A crash can leave a file here that the manifest does not list, such as
 * an unfinished manifest replacement. That must not block Keep or later saves, and its name alone
 * does not prove it can be deleted, so the whole journal is moved aside and reported instead.
 */
async function cleanupTransaction(
  directory: string,
  manifest: TransactionManifest,
  operations: ScreenshotTransactionOperations,
): Promise<DamagedJournalReport | undefined> {
  await assertNoLinks(directory);
  const expected = expectedJournalFiles(manifest);
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile())
      throw new ScreenshotTransactionError(
        'cleanup-failed',
        'Transaction cleanup stopped because the journal contains an unknown path.',
        manifest.token,
      );
    await assertNoLinks(path.join(directory, entry.name));
  }
  if (entries.some((entry) => !expected.has(entry.name)))
    return quarantineDamagedJournal(path.dirname(path.dirname(directory)), directory, 'superseded');
  await operations.removeDirectory(directory);
  return undefined;
}

function extraFilesWarning(report: DamagedJournalReport | undefined): string | undefined {
  return report
    ? `An interrupted write left an extra recovery file. Nothing was deleted. Its files are kept in ${report.relativePath} inside the project folder.`
    : undefined;
}

async function cleanupIncompleteTransaction(
  directory: string,
  operations: ScreenshotTransactionOperations,
): Promise<boolean> {
  await assertNoLinks(directory);
  const entries = await fs.readdir(directory, { withFileTypes: true });
  if (entries.some((entry) => entry.name === 'manifest.json')) return false;
  for (const entry of entries) {
    if (!entry.isFile() || !/^(before|after)-[0-9]{4}\.bin$/.test(entry.name))
      throw new ScreenshotTransactionError(
        'invalid-journal',
        'Incomplete transaction cleanup stopped at an unknown path.',
        path.basename(directory),
        true,
      );
    await assertNoLinks(path.join(directory, entry.name));
  }
  await operations.removeDirectory(directory);
  return true;
}

async function cleanupCommittedBeforeStage(
  root: string,
  operations: ScreenshotTransactionOperations,
): Promise<void> {
  for (const token of await transactionTokens(root, operations)) {
    const loaded = await loadManifestOrQuarantine(root, token, operations);
    if (!loaded) continue;
    const { directory, manifest } = loaded;
    try {
      if (manifest.phase === 'committed') {
        const kept = await cleanupTransaction(directory, manifest, operations);
        if (kept) await operations.damagedJournal?.(kept);
        continue;
      }
      if (manifest.phase === 'staged') continue;
      const commit = manifest.entries.find((entry) => entry.relativePath.toLowerCase() === 'project.json')!;
      if ((await classifyLive(root, directory, commit)) !== 'after') continue;
      const result = await finishCommitted(directory, manifest, operations);
      if (result.cleanup === 'pending') throw new Error(result.warning);
    } catch (error) {
      throw new ScreenshotTransactionError(
        'cleanup-failed',
        `A committed transaction journal could not be cleaned before the next save: ${error instanceof Error ? error.message : String(error)}`,
        token,
        false,
        { cause: error },
      );
    }
  }
}

async function finishCommitted(
  directory: string,
  manifest: TransactionManifest,
  operations: ScreenshotTransactionOperations,
): Promise<ScreenshotTransactionCommitResult> {
  let committedManifest = manifest;
  let durabilityWarning: string | undefined;
  try {
    if (manifest.phase !== 'committed')
      committedManifest = await setPhase(directory, manifest, 'committed', operations);
  } catch (error) {
    if (error instanceof CommittedWriteError) durabilityWarning = error.message;
    // project.json is the authoritative commit point. Recovery can infer commit from it.
  }
  try {
    const kept = await cleanupTransaction(directory, committedManifest, operations);
    const warning = [durabilityWarning, extraFilesWarning(kept)].filter(Boolean).join(' ');
    return { status: 'committed', cleanup: 'complete', ...(warning ? { warning } : {}) };
  } catch (error) {
    return {
      status: 'committed',
      cleanup: 'pending',
      warning: [
        durabilityWarning,
        `The save committed, but journal cleanup is pending: ${error instanceof Error ? error.message : String(error)}`,
      ]
        .filter(Boolean)
        .join(' '),
    };
  }
}

export async function stageScreenshotTransaction(
  projectPath: string,
  input: StageScreenshotTransactionInput,
  operations: ScreenshotTransactionOperations = defaultOperations,
): Promise<ScreenshotTransactionSummary> {
  const root = await projectRoot(projectPath);
  await cleanupCommittedBeforeStage(root, operations);
  if (!KINDS.includes(input.kind) || input.writes.length < 2 || input.writes.length > MAX_TRANSACTION_WRITES)
    throw new ScreenshotTransactionError('invalid-journal', 'Transaction input is invalid.');

  const normalized = input.writes.map((write) => ({
    relativePath: strictRelativePath(write.relativePath),
    after: write.after === null ? null : Buffer.from(write.after),
    expectedBefore: write.expectedBefore,
  }));
  if (normalized.some((write) => !isBaseline(write.expectedBefore)))
    throw new ScreenshotTransactionError('invalid-journal', 'Transaction precondition is invalid.');
  const keys = normalized.map((write) => write.relativePath.toLowerCase());
  if (new Set(keys).size !== keys.length)
    throw new ScreenshotTransactionError('invalid-path', 'Transaction contains duplicate or aliased paths.');
  if (normalized.filter((write) => write.relativePath.toLowerCase() === 'project.json').length !== 1)
    throw new ScreenshotTransactionError(
      'invalid-journal',
      'Transaction requires one project.json commit point.',
    );

  const commit = normalized.find((write) => write.relativePath.toLowerCase() === 'project.json')!;
  if (commit.after === null)
    throw new ScreenshotTransactionError('invalid-journal', 'project.json cannot be deleted.');
  const ordered = [...normalized.filter((write) => write !== commit), commit];

  // Capture and validate the complete baseline before creating a journal. In
  // particular, an allocated conflict path must still be absent at this point.
  const snapshots: Array<{ write: (typeof ordered)[number]; before: Buffer | null }> = [];
  for (const write of ordered) {
    const before = await readOptional(livePath(root, write.relativePath));
    if (!matchesBaseline(before, write.expectedBefore))
      throw new ScreenshotTransactionError(
        'baseline-changed',
        `${write.relativePath} no longer matches the caller-observed baseline.`,
      );
    snapshots.push({ write, before });
  }
  const commitSnapshot = snapshots.find(({ write }) => write === commit)!;
  if (equalBytes(commitSnapshot.before, commit.after))
    throw new ScreenshotTransactionError(
      'invalid-journal',
      'project.json must change so the transaction has an unambiguous commit point.',
    );

  const token = `txn-${randomUUID()}`;
  const rootDirectory = journalRoot(root);
  await assertNoLinks(rootDirectory);
  await fs.mkdir(rootDirectory, { recursive: true });
  await assertNoLinks(rootDirectory);
  const directory = transactionDirectory(root, token);
  const entries: TransactionEntry[] = [];
  let manifest: TransactionManifest | undefined;
  let directoryCreated = false;
  try {
    await assertNoLinks(directory);
    await fs.mkdir(directory, { recursive: false });
    directoryCreated = true;
    await assertNoLinks(directory);

    const blobs: NewFile[] = [];
    for (const [index, { write, before }] of snapshots.entries()) {
      const beforeBlob = before === null ? null : `before-${String(index).padStart(4, '0')}.bin`;
      const afterBlob = write.after === null ? null : `after-${String(index).padStart(4, '0')}.bin`;
      if (beforeBlob) blobs.push({ name: beforeBlob, content: before! });
      if (afterBlob) blobs.push({ name: afterBlob, content: write.after! });
      entries.push({
        relativePath: write.relativePath,
        before: storedImage(beforeBlob, before),
        after: storedImage(afterBlob, write.after),
      });
    }

    // Recovery rejects a manifest whose blobs are missing, so they must be durable first.
    if (operations.writeNewFiles) await operations.writeNewFiles(directory, blobs);
    else
      for (const { name, content } of blobs)
        await writeJournalFile(path.join(directory, name), content, operations);

    manifest = {
      version: 1,
      token,
      kind: input.kind,
      phase: 'staged',
      createdAt: new Date().toISOString(),
      commitPath: 'project.json',
      entries,
    };
    await writeManifest(directory, manifest, operations);
    // Live files change next. Persist the journal's own name so a power loss cannot drop it.
    await syncDirectoryEntry(rootDirectory);
    await syncDirectoryEntry(root);
    await assertExpectedState(root, directory, entries, ['before']);
  } catch (error) {
    if (!directoryCreated) throw error;
    try {
      // The caller never receives this token and no live file has changed. A journal left here
      // would make a later open fail once the project has moved on.
      if (!(await cleanupIncompleteTransaction(directory, operations)) && manifest)
        await cleanupTransaction(directory, manifest, operations);
    } catch (cleanupError) {
      throw new ScreenshotTransactionError(
        'cleanup-failed',
        `Transaction staging failed and its incomplete journal could not be cleaned: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
        token,
        false,
        { cause: error },
      );
    }
    // Only the removed journal was written, so do not report a completed file replacement.
    if (error instanceof CommittedWriteError) throw error.cause ?? error;
    if (error instanceof ScreenshotTransactionError)
      throw new ScreenshotTransactionError(error.code, error.message);
    throw error;
  }
  return {
    token,
    kind: manifest.kind,
    phase: manifest.phase,
    paths: entries.map((entry) => entry.relativePath),
    createdAt: manifest.createdAt,
  };
}

function drawingRecords(source: Buffer | null): DrawingRecord[] | null {
  try {
    const { contentItems } = JSON.parse(source!.toString('utf8')) as { contentItems?: DrawingRecord[] };
    return (contentItems ?? []).filter(
      (item) =>
        item.kind === 'drawing' &&
        [item.collectionId, item.sourceFilename, item.imageFilename].every(
          (value) => typeof value === 'string',
        ),
    );
  } catch {
    return null;
  }
}

/** The complete drawing version to restore, or null when the live pair must stay as it is. */
function drawingVersionToRestore(
  live: DrawingRecord,
  before: DrawingRecord | undefined,
  after: DrawingRecord | undefined,
  states: LiveState[],
): 'before' | 'after' | null {
  const changed = new Set(states.filter((state) => state !== 'same'));
  const fits = (stored: DrawingRecord | undefined) =>
    stored?.originalWidth === live.originalWidth && stored?.originalHeight === live.originalHeight;
  // Two files changed outside the app belong together.
  if (states.every((state) => state === 'other')) return null;
  // project.json still describes the last saved drawing, so any other pair is incomplete.
  if (fits(before) && live.updatedAt === before?.updatedAt)
    return changed.has('after') || changed.has('other') ? 'before' : null;
  // project.json describes the new drawing: complete a pair that still mixes both versions. Any other
  // difference was made after the save had finished.
  if (fits(after) && live.updatedAt === after?.updatedAt)
    return changed.size > 1 && !changed.has('other') ? 'after' : null;
  // The drawing's record was saved again. Bytes from neither version belong to that later save.
  if (changed.has('other')) return null;
  const consistent = changed.size < 2;
  const matchesRecord = changed.has('after') ? fits(after) : fits(before) || changed.size === 0;
  if (consistent && matchesRecord) return null;
  if (fits(before)) return 'before';
  return fits(after) ? 'after' : null;
}

const EXTERNAL_COPY_PATTERN = /^external-([0-9]{4})-[0-9a-f]{8}\.bin$/;

/** Paths whose outside edits an interrupted repair already copied into this journal. */
async function preservedExternalPaths(directory: string, manifest: TransactionManifest): Promise<string[]> {
  const paths = (await fs.readdir(directory)).flatMap((name) => {
    const index = EXTERNAL_COPY_PATTERN.exec(name)?.[1];
    return manifest.entries[Number(index)]?.relativePath ?? [];
  });
  return [...new Set(paths)];
}

/**
 * The editor shows a drawing's source and export copies its PNG, so a half-applied pair could export
 * something the user removed. Before a partly applied save is set aside, return such a pair to one
 * stored version. A file changed outside the app is copied into the journal before it is replaced.
 */
async function settleDrawings(
  root: string,
  directory: string,
  manifest: TransactionManifest,
  operations: ScreenshotTransactionOperations,
): Promise<boolean> {
  const entryFor = (relativePath: string) =>
    manifest.entries.find((entry) => entry.relativePath.toLowerCase() === relativePath.toLowerCase());
  const commit = entryFor('project.json')!;
  const before = drawingRecords(await imageBytes(directory, commit.before)) ?? [];
  const after = drawingRecords(await imageBytes(directory, commit.after)) ?? [];
  let settled = false;
  for (const item of drawingRecords(await readOptional(livePath(root, 'project.json'))) ?? before) {
    const paths = contentItemRelativePaths(item);
    const source = entryFor(paths.source!);
    const image = entryFor(paths.image!);
    if (!source || !image) continue;
    const members = [
      { entry: source, state: await classifyLive(root, directory, source) },
      { entry: image, state: await classifyLive(root, directory, image) },
    ];
    const target = drawingVersionToRestore(
      item,
      before.find(({ id }) => id === item.id),
      after.find(({ id }) => id === item.id),
      members.map(({ state }) => state),
    );
    if (!target) continue;
    for (const { entry, state } of members) {
      if (state === target || state === 'same') continue;
      const live = livePath(root, entry.relativePath);
      const edited = state === 'other' ? await readOptional(live) : null;
      if (edited) {
        // Numbered like the journal's other files, so the manifest names the original path.
        const index = String(manifest.entries.indexOf(entry)).padStart(4, '0');
        const name = `external-${index}-${randomUUID().slice(0, 8)}.bin`;
        await writeJournalFile(path.join(directory, name), edited, operations);
      }
      await applyImage(live, await imageBytes(directory, entry[target]), operations);
      settled = true;
    }
  }
  return settled;
}

/** Keep a save that can no longer be replayed for manual recovery, where no build discovers it. */
async function supersede(
  root: string,
  directory: string,
  manifest: TransactionManifest,
  operations: ScreenshotTransactionOperations,
  changedPaths: string[] = [],
): Promise<string> {
  // Only an applying journal can have changed live files.
  const applying = manifest.phase === 'applying';
  const settled = applying && (await settleDrawings(root, directory, manifest, operations));
  const { relativePath } = await quarantineDamagedJournal(root, directory, 'superseded');
  return [
    'An earlier interrupted save no longer matches this project, so it cannot be restored automatically.',
    changedPaths.length ? `Changed since then: ${changedPaths.join(', ')}.` : '',
    applying ? 'Some files may already contain part of it.' : '',
    settled ? 'Half-saved drawings were returned to one complete version. Check them before you export.' : '',
    `Nothing was deleted. Its files are kept in ${relativePath} inside the project folder.`,
  ]
    .filter(Boolean)
    .join(' ');
}

export async function commitScreenshotTransaction(
  projectPath: string,
  token: string,
  operations: ScreenshotTransactionOperations = defaultOperations,
): Promise<ScreenshotTransactionCommitResult> {
  const root = await projectRoot(projectPath);
  const loaded = await loadManifest(root, token);
  let { manifest } = loaded;
  const { directory } = loaded;
  const commit = manifest.entries.find((entry) => entry.relativePath.toLowerCase() === 'project.json')!;

  if (manifest.phase === 'committed') return finishCommitted(directory, manifest, operations);
  if (manifest.phase === 'staged') {
    await assertExpectedState(root, directory, manifest.entries, ['before']);
  } else {
    if ((await classifyLive(root, directory, commit)) === 'after')
      return finishCommitted(directory, manifest, operations);
    await assertExpectedState(root, directory, manifest.entries, ['before', 'after']);
  }

  if (manifest.phase === 'staged') {
    const staged = manifest;
    try {
      manifest = await setPhase(directory, staged, 'applying', operations);
    } catch (error) {
      // No live write has started, so matching live bytes belong to someone else. The marker may
      // have been published without a confirmed flush; put `staged` back when that is possible.
      await setPhase(directory, staged, 'staged', operations).catch(() => undefined);
      const failure = error instanceof CommittedWriteError ? (error.cause ?? error) : error;
      throw new ScreenshotTransactionError(
        'commit-failed',
        `Save failed before any project file changed, and the candidate remains recoverable: ${failure instanceof Error ? failure.message : String(failure)}`,
        token,
        true,
        { cause: failure },
      );
    }
  }

  try {
    for (const entry of manifest.entries.filter((candidate) => candidate !== commit)) {
      const state = await classifyLive(root, directory, entry);
      if (state === 'other')
        throw new ScreenshotTransactionError(
          'baseline-changed',
          `${entry.relativePath} changed externally; candidate was preserved.`,
          token,
          true,
        );
      if (state === 'before')
        await applyImage(
          livePath(root, entry.relativePath),
          await imageBytes(directory, entry.after),
          operations,
        );
      if (!stateIsAccepted(await classifyLive(root, directory, entry), ['after']))
        throw new Error(`${entry.relativePath} did not reach its candidate bytes.`);
    }

    await assertExpectedState(
      root,
      directory,
      manifest.entries.filter((entry) => entry !== commit),
      ['after'],
    );
    if ((await classifyLive(root, directory, commit)) !== 'before')
      throw new ScreenshotTransactionError(
        'baseline-changed',
        'project.json changed before the commit point; candidate was preserved.',
        token,
        true,
      );
    await applyImage(
      livePath(root, commit.relativePath),
      (await imageBytes(directory, commit.after))!,
      operations,
    );
    if ((await classifyLive(root, directory, commit)) !== 'after')
      throw new Error('project.json did not reach its committed bytes.');
    return finishCommitted(directory, manifest, operations);
  } catch (error) {
    if ((await classifyLive(root, directory, commit)) === 'after') {
      const result = await finishCommitted(directory, manifest, operations);
      if (error instanceof CommittedWriteError)
        result.warning = [error.message, result.warning].filter(Boolean).join(' ');
      return result;
    }
    try {
      await rollbackToBefore(root, directory, manifest, operations);
      await setPhase(directory, manifest, 'staged', operations);
    } catch (rollbackError) {
      throw new ScreenshotTransactionError(
        'rollback-failed',
        `Save failed and baseline repair is incomplete: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
        token,
        true,
        { cause: error },
      );
    }
    if (error instanceof ScreenshotTransactionError) throw error;
    // The replacement was just rolled back, so do not repeat its "completed" warning.
    const failure = error instanceof CommittedWriteError ? (error.cause ?? error) : error;
    throw new ScreenshotTransactionError(
      'commit-failed',
      `Save failed; committed content was restored and the candidate remains recoverable: ${failure instanceof Error ? failure.message : String(failure)}`,
      token,
      true,
      { cause: failure },
    );
  }
}

async function transactionTokens(
  root: string,
  operations: ScreenshotTransactionOperations = defaultOperations,
): Promise<string[]> {
  const directory = journalRoot(root);
  await assertNoLinks(directory);
  const entries = await fs
    .readdir(directory, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
  const tokens: string[] = [];
  for (const entry of entries) {
    await assertNoLinks(path.join(directory, entry.name));
    if (!TOKEN_PATTERN.test(entry.name)) continue;
    if (!entry.isDirectory())
      throw new Error('Journal token is not a directory; recovery files were preserved.');
    const manifestPath = path.join(directory, entry.name, 'manifest.json');
    await assertNoLinks(manifestPath);
    const stat = await fs.stat(manifestPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (stat?.isFile()) tokens.push(entry.name);
    else if (stat)
      throw new ScreenshotTransactionError(
        'invalid-journal',
        'Transaction manifest path is not a regular file.',
        entry.name,
        true,
      );
    else {
      const report = await quarantineDamagedJournal(root, path.join(directory, entry.name));
      await operations.damagedJournal?.(report);
    }
  }
  return tokens.sort();
}

export async function listScreenshotTransactions(
  projectPath: string,
): Promise<ScreenshotTransactionSummary[]> {
  const root = await projectRoot(projectPath);
  const summaries: ScreenshotTransactionSummary[] = [];
  for (const token of await transactionTokens(root)) {
    const { manifest } = await loadManifest(root, token);
    summaries.push({
      token,
      kind: manifest.kind,
      phase: manifest.phase,
      paths: manifest.entries.map((entry) => entry.relativePath),
      createdAt: manifest.createdAt,
    });
  }
  return summaries;
}

export async function recoverScreenshotTransactions(
  projectPath: string,
  operations: ScreenshotTransactionOperations = defaultOperations,
): Promise<ScreenshotTransactionRecoveryResult[]> {
  const root = await projectRoot(projectPath);
  const results: ScreenshotTransactionRecoveryResult[] = [];
  const superseded = async (
    directory: string,
    manifest: TransactionManifest,
    changedPaths?: string[],
  ): Promise<ScreenshotTransactionRecoveryResult> => ({
    token: manifest.token,
    kind: manifest.kind,
    status: 'superseded',
    candidateAvailable: false,
    warning: await supersede(root, directory, manifest, operations, changedPaths),
  });
  const journals: Array<{ directory: string; manifest: TransactionManifest }> = [];
  for (const token of await transactionTokens(root, operations)) {
    const loaded = await loadManifestOrQuarantine(root, token, operations);
    if (loaded) journals.push(loaded);
  }
  // Undo the newest save first: each one recorded the files as the save before it had left them.
  // Staged candidates changed nothing, so compare them only with the settled files.
  journals.sort(
    ({ manifest: a }, { manifest: b }) =>
      Number(a.phase === 'staged') - Number(b.phase === 'staged') ||
      Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
  for (const { directory, manifest } of journals) {
    const { token } = manifest;
    const commit = manifest.entries.find((entry) => entry.relativePath.toLowerCase() === 'project.json')!;
    if (manifest.phase === 'committed') {
      const result = await finishCommitted(directory, manifest, operations);
      results.push({
        token,
        kind: manifest.kind,
        status: 'committed',
        candidateAvailable: false,
        cleanup: result.cleanup,
        warning: result.warning,
      });
      continue;
    }
    if (manifest.phase === 'staged') {
      const states = await Promise.all(manifest.entries.map((entry) => classifyLive(root, directory, entry)));
      if (states.every((state) => stateIsAccepted(state, ['before']))) {
        results.push({ token, kind: manifest.kind, status: 'candidate-staged', candidateAvailable: true });
        continue;
      }
      results.push(await superseded(directory, manifest));
      continue;
    }
    const commitState = await classifyLive(root, directory, commit);
    if (commitState === 'after') {
      const result = await finishCommitted(directory, manifest, operations);
      results.push({
        token,
        kind: manifest.kind,
        status: 'committed',
        candidateAvailable: false,
        cleanup: result.cleanup,
        warning: result.warning,
      });
      continue;
    }
    if (commitState === 'same')
      throw new ScreenshotTransactionError(
        'invalid-journal',
        'project.json does not provide a distinct transaction commit point.',
        token,
        true,
      );
    // The project was saved again after this save stopped partway. Undoing it now could overwrite
    // that work, and refusing to open would leave no way forward.
    if (commitState === 'other') {
      results.push(await superseded(directory, manifest));
      continue;
    }
    const members = manifest.entries.filter((entry) => entry !== commit);
    const states = await Promise.all(members.map((entry) => classifyLive(root, directory, entry)));
    // Someone edited one of these files after the save stopped. Decide before undoing anything, so
    // that edit stays and the project still opens.
    const changedPaths = new Set([
      ...members.filter((_, index) => states[index] === 'other').map((entry) => entry.relativePath),
      ...(await preservedExternalPaths(directory, manifest)),
    ]);
    if (changedPaths.size) {
      results.push(await superseded(directory, manifest, [...changedPaths]));
      continue;
    }
    const hadAppliedBytes = states.includes('after');
    await rollbackToBefore(root, directory, manifest, operations);
    await setPhase(directory, manifest, 'staged', operations);
    results.push({
      token,
      kind: manifest.kind,
      status: hadAppliedBytes ? 'baseline-restored' : 'candidate-staged',
      candidateAvailable: true,
    });
  }
  return results;
}

export { commitScreenshotTransaction as replayScreenshotTransaction };

/** Returns a warning when the discarded journal had to be kept. */
export async function discardScreenshotTransaction(
  projectPath: string,
  token: string,
  operations: ScreenshotTransactionOperations = defaultOperations,
): Promise<string | undefined> {
  const root = await projectRoot(projectPath);
  const { directory, manifest } = await loadManifest(root, token);
  if (manifest.phase === 'committed')
    throw new ScreenshotTransactionError(
      'cleanup-failed',
      'A committed transaction cannot be discarded.',
      token,
    );
  await assertExpectedState(root, directory, manifest.entries, ['before']);
  return extraFilesWarning(await cleanupTransaction(directory, manifest, operations));
}
