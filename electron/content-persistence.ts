import { restoreConfirmation } from './restore-confirmation.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import type {
  ContentItem,
  ContentItemContent,
  ContentItemKind,
  SaveContentItemResult,
} from '../src/shared/content-items.js';
import type { ImagePayload, ProjectData, ProjectSnapshot } from '../src/shared/types.js';
import { filenameSchema, validateProject } from '../src/shared/schema.js';
import {
  crc32,
  PNG_SIGNATURE,
  validatePng,
  type PngValidationFailure,
  type PngValidationPolicy,
} from '../src/shared/png.js';
import { decodePngDataUrl, PNG_DATA_URL_PREFIX } from './png-data-url.js';
import { assertNoLinks, atomicWrite, isWithin } from './files.js';
import {
  screenshotTransactionBaseline,
  ScreenshotTransactionError,
  type ScreenshotTransactionOperations,
  type ScreenshotTransactionWrite,
} from './screenshot-transactions.js';
import {
  witnessFailedSaveJournal,
  witnessSaveStage,
  preserveSupersededSaveJournal,
  type FailedSaveJournalWitness,
  type SaveStageWitness,
} from './failed-save-journals.js';
import {
  commitScreenshotFileTransaction,
  nextProjectMutationTimestamp,
  type CommitScreenshotFileTransactionInput,
} from './screenshot-transaction-adapter.js';
import {
  deleteContentItemToTrash,
  undoContentItemDelete,
  type ContentTrashOperations,
} from './content-trash.js';
import { contentItemRelativePaths } from './content-paths.js';

const MAX_PROJECT_BYTES = 20_000_000;
const MAX_MARKDOWN_BYTES = 2_000_000;
const MAX_DRAWING_SOURCE_BYTES = 20_000_000;
const MAX_DRAWING_PNG_BYTES = 100_000_000;
const MAX_DRAWING_PIXELS = 40_000_000;
// Longest data URL the decoder accepts that can still hold at most MAX_DRAWING_PNG_BYTES:
// unpadded or non-canonical payload characters plus two '=' (floor(3n / 4) <= limit).
const MAX_DRAWING_PNG_DATA_URL_LENGTH =
  PNG_DATA_URL_PREFIX.length + Math.ceil(((MAX_DRAWING_PNG_BYTES + 1) * 4) / 3) - 1 + 2;

export const EMPTY_EXCALIDRAW_SOURCE = JSON.stringify(
  {
    type: 'excalidraw',
    version: 2,
    source: 'https://excalidraw.com',
    elements: [],
    appState: { viewBackgroundColor: '#ffffff' },
    files: {},
  },
  null,
  2,
);

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const output = Buffer.alloc(12 + data.byteLength);
  output.writeUInt32BE(data.byteLength, 0);
  typeBytes.copy(output, 4);
  Buffer.from(data).copy(output, 8);
  output.writeUInt32BE(crc32(output.subarray(4, 8 + data.byteLength)), 8 + data.byteLength);
  return output;
}

function whitePng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rowBytes = width * 4;
  const pixels = Buffer.alloc((rowBytes + 1) * height, 255);
  for (let row = 0; row < height; row++) pixels[row * (rowBytes + 1)] = 0;
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Empty editor canvas: deterministic opaque white, then decoded again by Electron in production.
export const EMPTY_DRAWING_PNG = whitePng(160, 120);

export interface ContentPersistenceDependencies {
  snapshot(projectPath: string): Promise<ProjectSnapshot>;
  beforeSchemaMigration?(projectPath: string, project: ProjectData): Promise<void>;
  transactionOperations?: ScreenshotTransactionOperations;
  trashOperations?: ContentTrashOperations;
  ownsRestoreRevision?(projectPath: string, revision: string): boolean;
  restoreVerificationReadHooks?(projectPath: string): import('./files.js').StableReadHooks | undefined;
  trashItem(target: string): Promise<void>;
  randomId?: () => string;
  now?: () => Date;
  validatePng?: (png: Uint8Array, dimensions: { width: number; height: number }) => void;
}

interface ProjectBaseline {
  project: ProjectData;
  source: Buffer;
  revision: string;
}

function sha256(...values: Array<string | Uint8Array>): string {
  const hash = createHash('sha256');
  for (const value of values) hash.update(value).update('\0');
  return hash.digest('hex');
}

function projectRevision(source: Uint8Array): string {
  return createHash('sha256').update(source).digest('hex');
}

function strictRelativePath(value: string): string {
  if (
    !value ||
    value.length > 1000 ||
    value.includes('\\') ||
    value.includes(':') ||
    path.posix.isAbsolute(value) ||
    path.win32.isAbsolute(value) ||
    value.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new Error(`Unsafe content path: ${value}`);
  return value;
}

function resolveContentPath(projectPath: string, relativePath: string): string {
  const target = path.resolve(projectPath, ...strictRelativePath(relativePath).split('/'));
  if (target === path.resolve(projectPath) || !isWithin(projectPath, target))
    throw new Error('Content path leaves the project.');
  return target;
}

async function readOptionalBounded(target: string, maximum: number): Promise<Buffer | null> {
  await assertNoLinks(target);
  const stat = await fs.stat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`Expected a regular content file: ${path.basename(target)}`);
  if (stat.size > maximum) throw new Error(`Content file is too large: ${path.basename(target)}`);
  const value = await fs.readFile(target);
  if (value.byteLength > maximum) throw new Error(`Content file is too large: ${path.basename(target)}`);
  return value;
}

async function readRequiredBounded(target: string, maximum: number): Promise<Buffer> {
  const value = await readOptionalBounded(target, maximum);
  if (!value) throw new Error(`Content file is missing: ${path.basename(target)}`);
  return value;
}

const DRAWING_PNG_POLICY: PngValidationPolicy = {
  maxEdge: 16_384,
  maxPixels: MAX_DRAWING_PIXELS,
  allowedColorTypes: [0, 2, 3, 4, 6],
  maxChunks: 10_000,
  requireLetterChunkTypes: true,
};

function drawingPngMessage(failure: PngValidationFailure): string {
  switch (failure.reason) {
    case 'dimensions':
      return 'Drawing image dimensions are outside supported limits.';
    case 'encoding':
      return 'Drawing PNG uses unsupported encoding.';
    case 'truncated':
      return 'Drawing PNG is truncated.';
    case 'truncated-chunk':
      return 'Drawing PNG contains a truncated chunk.';
    case 'crc':
      return `Drawing PNG ${failure.chunkType} chunk failed CRC validation.`;
    case 'too-many-chunks':
      return 'Drawing PNG contains too many chunks.';
    case 'chunk-type':
      return 'Drawing PNG contains an invalid chunk type.';
    case 'end-before-data':
      return failure.trailing ? 'Drawing PNG has an invalid ending.' : 'Drawing PNG is incomplete.';
    case 'end-not-empty':
    case 'trailing-data':
      return 'Drawing PNG has an invalid ending.';
    case 'incomplete':
      return 'Drawing PNG is incomplete.';
    default:
      return 'Drawing image is not a valid PNG.';
  }
}

export function drawingPngDimensions(value: Uint8Array): { width: number; height: number } {
  const result = validatePng(value, DRAWING_PNG_POLICY);
  if (!result.ok) throw new Error(drawingPngMessage(result));
  return { width: result.header.width, height: result.header.height };
}

function parsePngPayload(image: ImagePayload, expectedFilename: string): Buffer {
  filenameSchema.parse(image.filename);
  if (image.filename !== expectedFilename) throw new Error('Drawing image filename does not match its item.');
  // Any accepted data URL longer than this decodes to more than the byte limit.
  if (typeof image.dataUrl === 'string' && image.dataUrl.length > MAX_DRAWING_PNG_DATA_URL_LENGTH)
    throw new Error('Drawing PNG is too large.');
  const value = decodePngDataUrl(image.dataUrl, MAX_DRAWING_PNG_DATA_URL_LENGTH);
  if (!value) throw new Error('Drawing image must be a base64 PNG data URL.');
  if (value.byteLength > MAX_DRAWING_PNG_BYTES) throw new Error('Drawing PNG is too large.');
  const dimensions = drawingPngDimensions(value);
  if (image.width !== dimensions.width || image.height !== dimensions.height)
    throw new Error('Drawing image dimensions do not match the PNG bytes.');
  return value;
}

function validateDrawingSource(source: string): void {
  if (Buffer.byteLength(source, 'utf8') > MAX_DRAWING_SOURCE_BYTES)
    throw new Error('Drawing source is too large.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error('Drawing source is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('Drawing source must be an Excalidraw scene.');
  const scene = parsed as Record<string, unknown>;
  if (
    scene.type !== 'excalidraw' ||
    !Number.isInteger(scene.version) ||
    !Array.isArray(scene.elements) ||
    !scene.appState ||
    typeof scene.appState !== 'object' ||
    !scene.files ||
    typeof scene.files !== 'object'
  )
    throw new Error('Drawing source must be a genuine Excalidraw-compatible scene.');
  if (scene.elements.length > 100_000) throw new Error('Drawing contains too many elements.');
  if (Object.keys(scene.files as Record<string, unknown>).length)
    throw new Error('Drawing embeds and external files are not supported.');
  const allowedTypes = new Set([
    'rectangle',
    'diamond',
    'ellipse',
    'line',
    'arrow',
    'freedraw',
    'text',
    'frame',
  ]);
  const ids = new Set<string>();
  const referencedElementIds: string[] = [];
  const frames = new Set<string>();
  const frameReferences: string[] = [];
  let totalPoints = 0;
  const finiteGeometry = (value: unknown, allowNegative = true) =>
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= 10_000_000 &&
    (allowNegative || value >= 0);
  for (const raw of scene.elements) {
    if (!raw || typeof raw !== 'object') throw new Error('Drawing contains an invalid element.');
    const element = raw as Record<string, unknown>;
    if (
      typeof element.id !== 'string' ||
      !element.id ||
      element.id.length > 200 ||
      ids.has(element.id) ||
      typeof element.type !== 'string' ||
      !allowedTypes.has(element.type) ||
      !finiteGeometry(element.x) ||
      !finiteGeometry(element.y) ||
      !finiteGeometry(element.width, false) ||
      !finiteGeometry(element.height, false) ||
      !Number.isInteger(element.version) ||
      (element.version as number) < 1
    )
      throw new Error('Drawing contains an invalid Excalidraw element.');
    ids.add(element.id);
    if (element.type === 'frame') {
      if (element.name !== null && (typeof element.name !== 'string' || element.name.length > 2_000_000))
        throw new Error('Drawing frame name is invalid.');
      frames.add(element.id);
    }
    if (element.frameId !== undefined && element.frameId !== null) {
      if (
        typeof element.frameId !== 'string' ||
        !element.frameId ||
        element.frameId.length > 200 ||
        element.frameId === element.id
      )
        throw new Error('Drawing frame reference is invalid.');
      frameReferences.push(element.frameId);
    }
    if (element.link !== undefined && element.link !== null && element.link !== '')
      throw new Error('Drawing element links are not supported.');
    if (element.fileId !== undefined && element.fileId !== null)
      throw new Error('Drawing file elements are not supported.');
    if (element.angle !== undefined && !finiteGeometry(element.angle))
      throw new Error('Drawing contains a non-finite angle.');
    if (element.points !== undefined) {
      if (!Array.isArray(element.points) || element.points.length > 200_000)
        throw new Error('Drawing element points are invalid.');
      totalPoints += element.points.length;
      if (
        totalPoints > 400_000 ||
        element.points.some(
          (point) =>
            !Array.isArray(point) ||
            point.length !== 2 ||
            !finiteGeometry(point[0]) ||
            !finiteGeometry(point[1]),
        )
      )
        throw new Error('Drawing element points are outside supported limits.');
    }
    if (
      element.groupIds !== undefined &&
      (!Array.isArray(element.groupIds) ||
        element.groupIds.length > 100 ||
        element.groupIds.some((id) => typeof id !== 'string' || !id || id.length > 200))
    )
      throw new Error('Drawing group references are invalid.');
    for (const key of ['startBinding', 'endBinding'] as const) {
      const binding = element[key];
      if (
        binding !== undefined &&
        binding !== null &&
        (typeof binding !== 'object' ||
          typeof (binding as Record<string, unknown>).elementId !== 'string' ||
          !(binding as Record<string, unknown>).elementId)
      )
        throw new Error('Drawing connector binding is invalid.');
      if (binding && typeof binding === 'object')
        referencedElementIds.push((binding as Record<string, unknown>).elementId as string);
    }
    if (
      element.boundElements !== undefined &&
      element.boundElements !== null &&
      (!Array.isArray(element.boundElements) ||
        element.boundElements.length > 10_000 ||
        element.boundElements.some(
          (binding) =>
            !binding ||
            typeof binding !== 'object' ||
            typeof (binding as Record<string, unknown>).id !== 'string',
        ))
    )
      throw new Error('Drawing bound-element references are invalid.');
    if (Array.isArray(element.boundElements))
      for (const binding of element.boundElements)
        referencedElementIds.push((binding as Record<string, unknown>).id as string);
    if (element.text !== undefined && (typeof element.text !== 'string' || element.text.length > 2_000_000))
      throw new Error('Drawing text is invalid.');
  }
  if (frameReferences.some((id) => !frames.has(id)))
    throw new Error('Drawing contains a dangling frame reference.');
  if (referencedElementIds.some((id) => !ids.has(id)))
    throw new Error('Drawing contains a dangling element binding.');
}

export function textPreview(markdown: string): string | undefined {
  const firstLine = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine?.slice(0, 500);
}

function nextTimestamp(project: ProjectData, now: Date): string {
  return nextProjectMutationTimestamp(project.updatedAt, now);
}

function withMixedInsertion(project: ProjectData, item: ContentItem, afterItemId?: string): ProjectData {
  const existing = [
    ...project.screenshots.filter((entry) => entry.collectionId === item.collectionId),
    ...(project.contentItems ?? []).filter((entry) => entry.collectionId === item.collectionId),
  ].sort(
    (a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  let insertion = existing.length;
  if (afterItemId) {
    const index = existing.findIndex((entry) => entry.id === afterItemId);
    if (index < 0) throw new Error('The requested insertion item is not in this collection.');
    insertion = index + 1;
  }
  existing.splice(insertion, 0, item);
  const positions = new Map(existing.map((entry, position) => [entry.id, position]));
  return validateProject({
    ...project,
    schemaVersion: 4,
    screenshots: project.screenshots.map((entry) =>
      entry.collectionId === item.collectionId ? { ...entry, position: positions.get(entry.id)! } : entry,
    ),
    contentItems: [...(project.contentItems ?? []), item].map((entry) =>
      entry.collectionId === item.collectionId ? { ...entry, position: positions.get(entry.id)! } : entry,
    ),
  });
}

function withWarning(snapshot: ProjectSnapshot, warning?: string): ProjectSnapshot {
  if (!warning) return snapshot;
  return { ...snapshot, warnings: [...(snapshot.warnings ?? []), warning] };
}

export class ContentPersistenceService {
  private readonly randomId: () => string;
  private readonly now: () => Date;
  private readonly failedSaves = new Map<string, FailedSaveJournalWitness[]>();

  constructor(private readonly dependencies: ContentPersistenceDependencies) {
    this.randomId = dependencies.randomId ?? randomUUID;
    this.now = dependencies.now ?? (() => new Date());
  }

  private async baseline(projectPath: string): Promise<ProjectBaseline> {
    const root = path.resolve(projectPath);
    if (root === path.parse(root).root) throw new Error('A filesystem root cannot be a project.');
    await assertNoLinks(root);
    const rootStat = await fs.stat(root).catch(() => null);
    if (!rootStat?.isDirectory()) throw new Error('The project directory is unavailable.');
    const metadataPath = path.join(root, 'project.json');
    const source = await readRequiredBounded(metadataPath, MAX_PROJECT_BYTES);
    const project = validateProject(JSON.parse(source.toString('utf8')));
    return { project, source, revision: projectRevision(source) };
  }

  private async assertBaseline(projectPath: string, baseline: ProjectBaseline): Promise<void> {
    const source = await readRequiredBounded(path.join(projectPath, 'project.json'), MAX_PROJECT_BYTES);
    if (projectRevision(source) !== baseline.revision)
      throw new Error('The project changed while content was being saved. Reload it and try again.');
  }

  private async commit(
    projectPath: string,
    kind: 'content-create' | 'content-save' | 'content-conflict' | 'content-duplicate',
    baseline: ProjectBaseline,
    writes: ScreenshotTransactionWrite[],
    assertContent?: () => Promise<void>,
    lifecycle?: Pick<CommitScreenshotFileTransactionInput, 'beforeCommit' | 'onStaged'>,
  ): Promise<string | undefined> {
    const result = await commitScreenshotFileTransaction(projectPath, {
      kind,
      writes,
      ...lifecycle,
      assertBaseline: async () => {
        await this.assertBaseline(projectPath, baseline);
        await assertContent?.();
      },
      operations: this.dependencies.transactionOperations ?? {
        write: atomicWrite,
        unlink: (target) => fs.unlink(target),
        removeDirectory: (target) => fs.rm(target, { recursive: true, force: true }),
      },
    });
    return result.warning;
  }

  async create(input: {
    projectPath: string;
    collectionId: string;
    kind: ContentItemKind;
    afterItemId?: string;
  }): Promise<ProjectSnapshot> {
    filenameSchema.parse(input.collectionId);
    const baseline = await this.baseline(input.projectPath);
    const collection = baseline.project.collections.find((entry) => entry.id === input.collectionId);
    if (!collection) throw new Error('Choose a collection before adding content.');
    if (baseline.project.schemaVersion === 3)
      await this.dependencies.beforeSchemaMigration?.(input.projectPath, baseline.project);
    const identifier = `${input.kind}_${this.randomId()}`;
    if (!/^[a-zA-Z0-9_-]+$/.test(identifier) || identifier.length > 200)
      throw new Error('Could not create a safe content identifier.');
    const timestamp = nextTimestamp(baseline.project, this.now());
    let item: ContentItem;
    let contentWrites: ScreenshotTransactionWrite[];
    if (input.kind === 'drawing') {
      const drawingNumber =
        (baseline.project.contentItems ?? []).filter(
          (entry) => entry.collectionId === collection.id && entry.kind === 'drawing',
        ).length + 1;
      item = {
        id: identifier,
        collectionId: collection.id,
        kind: 'drawing',
        position: 0,
        includeInExport: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        title: `Drawing ${drawingNumber}`,
        description: '',
        sourceFilename: `${identifier}.json`,
        imageFilename: `${identifier}.png`,
        originalWidth: 160,
        originalHeight: 120,
      };
      const paths = contentItemRelativePaths(item);
      this.dependencies.validatePng?.(EMPTY_DRAWING_PNG, { width: 160, height: 120 });
      contentWrites = [
        {
          relativePath: paths.source!,
          after: Buffer.from(EMPTY_EXCALIDRAW_SOURCE),
          expectedBefore: screenshotTransactionBaseline(null),
        },
        {
          relativePath: paths.image!,
          after: EMPTY_DRAWING_PNG,
          expectedBefore: screenshotTransactionBaseline(null),
        },
      ];
    } else {
      item = {
        id: identifier,
        collectionId: collection.id,
        kind: 'text',
        position: 0,
        includeInExport: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        markdownFilename: `${identifier}.md`,
      };
      contentWrites = [
        {
          relativePath: contentItemRelativePaths(item).markdown!,
          after: Buffer.alloc(0),
          expectedBefore: screenshotTransactionBaseline(null),
        },
      ];
    }
    if (
      baseline.project.screenshots.some((entry) => entry.id === item.id) ||
      (baseline.project.contentItems ?? []).some((entry) => entry.id === item.id)
    )
      throw new Error('Content identifier collision. Try again.');
    const next = withMixedInsertion(
      {
        ...baseline.project,
        collections: baseline.project.collections.map((entry) =>
          entry.id === collection.id ? { ...entry, archived: false } : entry,
        ),
        updatedAt: timestamp,
      },
      item,
      input.afterItemId,
    );
    const projectAfter = Buffer.from(JSON.stringify(next, null, 2));
    const backupPath = 'project.v3.backup.json';
    const writes = [...contentWrites];
    if (baseline.project.schemaVersion === 3) {
      const existingBackup = await readOptionalBounded(
        path.join(input.projectPath, backupPath),
        MAX_PROJECT_BYTES,
      );
      if (existingBackup) {
        const backupProject = validateProject(JSON.parse(existingBackup.toString('utf8')));
        if (backupProject.schemaVersion !== 3 || backupProject.id !== baseline.project.id)
          throw new Error('Existing version 3 backup does not belong to this project.');
        if (!existingBackup.equals(baseline.source))
          throw new Error(
            'Existing version 3 backup differs from the current project. Preserve or rename the backup before upgrading.',
          );
      } else {
        writes.push({
          relativePath: backupPath,
          after: baseline.source,
          expectedBefore: screenshotTransactionBaseline(null),
        });
      }
    }
    writes.push({
      relativePath: 'project.json',
      after: projectAfter,
      expectedBefore: screenshotTransactionBaseline(baseline.source),
    });
    const warning = await this.commit(input.projectPath, 'content-create', baseline, writes);
    return withWarning(await this.dependencies.snapshot(input.projectPath), warning);
  }

  private async readItemFiles(
    projectPath: string,
    item: ContentItem,
  ): Promise<{
    source?: Buffer;
    image?: Buffer;
    markdown?: Buffer;
    revision: string;
  }> {
    const paths = contentItemRelativePaths(item);
    if (item.kind === 'drawing') {
      const [source, image] = await Promise.all([
        readRequiredBounded(resolveContentPath(projectPath, paths.source!), MAX_DRAWING_SOURCE_BYTES),
        readRequiredBounded(resolveContentPath(projectPath, paths.image!), MAX_DRAWING_PNG_BYTES),
      ]);
      validateDrawingSource(source.toString('utf8'));
      const dimensions = drawingPngDimensions(image);
      this.dependencies.validatePng?.(image, dimensions);
      if (dimensions.width !== item.originalWidth || dimensions.height !== item.originalHeight)
        throw new Error('Drawing PNG dimensions do not match project metadata.');
      return { source, image, revision: sha256('drawing', source, image) };
    }
    const markdown = await readRequiredBounded(
      resolveContentPath(projectPath, paths.markdown!),
      MAX_MARKDOWN_BYTES,
    );
    return { markdown, revision: sha256('text', markdown) };
  }

  async load(input: { projectPath: string; itemId: string }): Promise<ContentItemContent> {
    const baseline = await this.baseline(input.projectPath);
    const item = (baseline.project.contentItems ?? []).find((entry) => entry.id === input.itemId);
    if (!item) throw new Error('Content item does not belong to this project.');
    const files = await this.readItemFiles(input.projectPath, item);
    await this.assertBaseline(input.projectPath, baseline);
    if (item.kind === 'drawing') {
      return {
        item,
        source: files.source!.toString('utf8'),
        image: {
          filename: item.imageFilename,
          dataUrl: `data:image/png;base64,${files.image!.toString('base64')}`,
          width: item.originalWidth,
          height: item.originalHeight,
        },
        contentRevision: files.revision,
      };
    }
    return {
      item,
      markdown: files.markdown!.toString('utf8'),
      contentRevision: files.revision,
    };
  }

  private preparedContent(
    item: ContentItem,
    input: { markdown?: string; source?: string; image?: ImagePayload },
  ): { source?: Buffer; image?: Buffer; markdown?: Buffer; width?: number; height?: number } {
    if (item.kind === 'drawing') {
      if (input.markdown !== undefined || input.source === undefined || input.image === undefined)
        throw new Error('Drawing saves require source and PNG together.');
      validateDrawingSource(input.source);
      const image = parsePngPayload(input.image, item.imageFilename);
      return {
        source: Buffer.from(input.source),
        image,
        width: input.image.width,
        height: input.image.height,
      };
    }
    if (input.source !== undefined || input.image !== undefined || input.markdown === undefined)
      throw new Error('Text saves require Markdown only.');
    if (Buffer.byteLength(input.markdown, 'utf8') > MAX_MARKDOWN_BYTES)
      throw new Error('Text block is too large.');
    return { markdown: Buffer.from(input.markdown) };
  }

  async save(input: {
    projectPath: string;
    itemId: string;
    contentRevision: string;
    markdown?: string;
    source?: string;
    image?: ImagePayload;
  }): Promise<SaveContentItemResult> {
    if (!/^[a-f0-9]{64}$/.test(input.contentRevision)) throw new Error('Invalid content revision.');
    const baseline = await this.baseline(input.projectPath);
    const trusted = (baseline.project.contentItems ?? []).find((entry) => entry.id === input.itemId);
    if (!trusted) throw new Error('Content item does not belong to this project.');
    const prepared = this.preparedContent(trusted, input);
    if (prepared.image)
      this.dependencies.validatePng?.(prepared.image, {
        width: prepared.width!,
        height: prepared.height!,
      });
    const current = await this.readItemFiles(input.projectPath, trusted);
    const failedKey = JSON.stringify([
      await fs.realpath(input.projectPath),
      baseline.project.id,
      trusted.kind,
      input.itemId,
    ]);
    const desiredRevision =
      trusted.kind === 'drawing'
        ? sha256('drawing', prepared.source!, prepared.image!)
        : sha256('text', prepared.markdown!);
    // An incompletely repaired own save may already contain the exact intended
    // member bytes. Its validated replacement need not manufacture a conflict copy.
    const matchesOwnedRetry = this.failedSaves.has(failedKey) && current.revision === desiredRevision;
    const conflict = current.revision !== input.contentRevision && !matchesOwnedRetry;
    const timestamp = nextTimestamp(baseline.project, this.now());
    let savedItem: ContentItem;
    let next: ProjectData;
    let writes: ScreenshotTransactionWrite[];
    if (conflict) {
      const identifier = `${trusted.kind}_${this.randomId()}`;
      if (!/^[a-zA-Z0-9_-]+$/.test(identifier) || identifier.length > 200)
        throw new Error('Could not create a safe conflict identifier.');
      savedItem =
        trusted.kind === 'drawing'
          ? {
              ...trusted,
              id: identifier,
              title: `${trusted.title.slice(0, 484)} — Copy conflict`,
              sourceFilename: `${identifier}.json`,
              imageFilename: `${identifier}.png`,
              originalWidth: prepared.width!,
              originalHeight: prepared.height!,
              includeInExport: false,
              createdAt: timestamp,
              updatedAt: timestamp,
            }
          : {
              ...trusted,
              id: identifier,
              markdownFilename: `${identifier}.md`,
              preview: textPreview(input.markdown!),
              includeInExport: false,
              createdAt: timestamp,
              updatedAt: timestamp,
            };
      next = withMixedInsertion({ ...baseline.project, updatedAt: timestamp }, savedItem);
      const paths = contentItemRelativePaths(savedItem);
      writes =
        savedItem.kind === 'drawing'
          ? [
              {
                relativePath: paths.source!,
                after: prepared.source!,
                expectedBefore: screenshotTransactionBaseline(null),
              },
              {
                relativePath: paths.image!,
                after: prepared.image!,
                expectedBefore: screenshotTransactionBaseline(null),
              },
            ]
          : [
              {
                relativePath: paths.markdown!,
                after: prepared.markdown!,
                expectedBefore: screenshotTransactionBaseline(null),
              },
            ];
    } else {
      savedItem =
        trusted.kind === 'drawing'
          ? {
              ...trusted,
              originalWidth: prepared.width!,
              originalHeight: prepared.height!,
              updatedAt: timestamp,
            }
          : { ...trusted, preview: textPreview(input.markdown!), updatedAt: timestamp };
      next = validateProject({
        ...baseline.project,
        updatedAt: timestamp,
        contentItems: (baseline.project.contentItems ?? []).map((entry) =>
          entry.id === trusted.id ? savedItem : entry,
        ),
      });
      const paths = contentItemRelativePaths(trusted);
      writes =
        trusted.kind === 'drawing'
          ? [
              {
                relativePath: paths.source!,
                after: prepared.source!,
                expectedBefore: screenshotTransactionBaseline(current.source!),
              },
              {
                relativePath: paths.image!,
                after: prepared.image!,
                expectedBefore: screenshotTransactionBaseline(current.image!),
              },
            ]
          : [
              {
                relativePath: paths.markdown!,
                after: prepared.markdown!,
                expectedBefore: screenshotTransactionBaseline(current.markdown!),
              },
            ];
    }
    const projectAfter = Buffer.from(JSON.stringify(next, null, 2));
    writes.push({
      relativePath: 'project.json',
      after: projectAfter,
      expectedBefore: screenshotTransactionBaseline(baseline.source),
    });
    const kind = conflict ? 'content-conflict' : 'content-save';
    const preserved: string[] = [];
    let warning: string | undefined;
    let stage: SaveStageWitness | undefined;
    try {
      warning = await this.commit(
        input.projectPath,
        kind,
        baseline,
        writes,
        async () => {
          const fresh = await this.readItemFiles(input.projectPath, trusted);
          if (fresh.revision !== current.revision)
            throw new Error('Content changed while the save was prepared. Reload it and try again.');
        },
        {
          beforeCommit: async () => {
            // The replacement candidate is durable before transferring any prior
            // failed attempt belonging to this original item (including conflict copies).
            const pending = this.failedSaves.get(failedKey);
            while (pending?.length) {
              const location = await preserveSupersededSaveJournal(input.projectPath, pending[0]);
              if (location) preserved.push(location);
              pending.shift();
            }
            this.failedSaves.delete(failedKey);
          },
          onStaged: async (staged) => {
            stage = await witnessSaveStage(input.projectPath, staged.token);
          },
        },
      );
    } catch (error) {
      if (
        error instanceof ScreenshotTransactionError &&
        error.token &&
        error.candidateAvailable &&
        stage?.token === error.token
      ) {
        try {
          const pending = this.failedSaves.get(failedKey) ?? [];
          if (pending.length >= 32 || (!this.failedSaves.has(failedKey) && this.failedSaves.size >= 128))
            throw new Error('Failed-save ownership capacity reached; recovery files remain in place.');
          pending.push(await witnessFailedSaveJournal(stage, kind, writes));
          this.failedSaves.set(failedKey, pending);
        } catch (witnessError) {
          throw new AggregateError(
            [error, witnessError],
            'Save failed; recovery files were preserved but ownership could not be recorded.',
          );
        }
      }
      throw error;
    }
    warning =
      [warning, ...preserved.map((location) => `Previous save recovery files were preserved at ${location}.`)]
        .filter(Boolean)
        .join(' ') || undefined;
    return {
      snapshot: withWarning(await this.dependencies.snapshot(input.projectPath), warning),
      itemId: savedItem.id,
      contentRevision: desiredRevision,
      projectRevisionTransition: { before: baseline.revision, after: projectRevision(projectAfter) },
      conflictCreated: conflict,
    };
  }

  async duplicate(input: { projectPath: string; itemId: string }): Promise<ProjectSnapshot> {
    const baseline = await this.baseline(input.projectPath);
    const source = (baseline.project.contentItems ?? []).find((entry) => entry.id === input.itemId);
    if (!source) throw new Error('Content item does not belong to this project.');
    const files = await this.readItemFiles(input.projectPath, source);
    const identifier = `${source.kind}_${this.randomId()}`;
    if (!/^[a-zA-Z0-9_-]+$/.test(identifier) || identifier.length > 200)
      throw new Error('Could not create a safe duplicate identifier.');
    const timestamp = nextTimestamp(baseline.project, this.now());
    const duplicate: ContentItem =
      source.kind === 'drawing'
        ? {
            ...source,
            id: identifier,
            title: `${source.title.slice(0, 495)} copy`,
            sourceFilename: `${identifier}.json`,
            imageFilename: `${identifier}.png`,
            includeInExport: true,
            createdAt: timestamp,
            updatedAt: timestamp,
          }
        : {
            ...source,
            id: identifier,
            markdownFilename: `${identifier}.md`,
            includeInExport: true,
            createdAt: timestamp,
            updatedAt: timestamp,
          };
    const next = withMixedInsertion(
      {
        ...baseline.project,
        collections: baseline.project.collections.map((entry) =>
          entry.id === source.collectionId ? { ...entry, archived: false } : entry,
        ),
        updatedAt: timestamp,
      },
      duplicate,
      source.id,
    );
    const paths = contentItemRelativePaths(duplicate);
    const writes: ScreenshotTransactionWrite[] =
      duplicate.kind === 'drawing'
        ? [
            {
              relativePath: paths.source!,
              after: files.source!,
              expectedBefore: screenshotTransactionBaseline(null),
            },
            {
              relativePath: paths.image!,
              after: files.image!,
              expectedBefore: screenshotTransactionBaseline(null),
            },
          ]
        : [
            {
              relativePath: paths.markdown!,
              after: files.markdown!,
              expectedBefore: screenshotTransactionBaseline(null),
            },
          ];
    writes.push({
      relativePath: 'project.json',
      after: Buffer.from(JSON.stringify(next, null, 2)),
      expectedBefore: screenshotTransactionBaseline(baseline.source),
    });
    const warning = await this.commit(input.projectPath, 'content-duplicate', baseline, writes, async () => {
      if ((await this.readItemFiles(input.projectPath, source)).revision !== files.revision)
        throw new Error('Content changed while duplication was prepared. Reload it and try again.');
    });
    return withWarning(await this.dependencies.snapshot(input.projectPath), warning);
  }

  async delete(input: {
    projectPath: string;
    itemId: string;
  }): Promise<{ snapshot: ProjectSnapshot; undoToken: string }> {
    const baseline = await this.baseline(input.projectPath);
    const result = await deleteContentItemToTrash(
      input.projectPath,
      baseline.project,
      input.itemId,
      this.dependencies.trashItem,
      this.dependencies.trashOperations,
    );
    return {
      snapshot: withWarning(await this.dependencies.snapshot(input.projectPath), result.warning),
      undoToken: result.undoToken,
    };
  }

  async undoDelete(input: { projectPath: string; undoToken: string }): Promise<ProjectSnapshot> {
    const baseline = await this.baseline(input.projectPath);
    const confirmation = restoreConfirmation(
      input.projectPath,
      this.dependencies.trashOperations?.write ?? atomicWrite,
      this.dependencies.snapshot,
      this.dependencies.ownsRestoreRevision,
      this.dependencies.restoreVerificationReadHooks?.(input.projectPath),
    );
    const result = await undoContentItemDelete(
      input.projectPath,
      baseline.project,
      input.undoToken,
      {
        ...this.dependencies.trashOperations,
        write: confirmation.write,
        removeDirectory:
          this.dependencies.trashOperations?.removeDirectory ??
          ((target) => fs.rm(target, { recursive: true, force: true })),
      },
      confirmation.confirm,
    );
    return confirmation.snapshot(result.warning);
  }
}
