import { nativeImage } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nowIso } from '../src/shared/utils.js';
import { ensureCollection } from './collections.js';
import { assertDecodableImageFile } from './image-dimensions.js';
import type { IpcHost } from './main.js';
import { screenshotTransactionBaseline, ScreenshotTransactionError } from './screenshot-transactions.js';
import type { ScreenshotSource } from '../src/shared/source-context.js';

export type ScreenshotImportHost = Pick<
  IpcHost,
  | 'assertProjectRevision'
  | 'commitFileTransaction'
  | 'nextScreenshotPosition'
  | 'readProjectMutationBaseline'
  | 'uniqueStoredName'
> & { discardFileTransaction(projectPath: string, token: string): Promise<unknown> };

/**
 * Add one image through the save journal that screen capture uses. An interrupted import is
 * therefore either complete, rolled back, or offered for recovery when the project opens; it
 * never leaves files that the project does not list. Returns durability warnings, if any.
 */
export async function importScreenshot(
  host: ScreenshotImportHost,
  projectPath: string,
  sourcePath: string,
  originalFilename = path.basename(sourcePath),
  collectionId?: string,
  source?: ScreenshotSource,
): Promise<string[]> {
  const ext = path.extname(originalFilename).toLowerCase();
  if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext))
    throw new Error(`Unsupported screenshot format: ${originalFilename}. Use PNG, JPEG or WebP.`);
  await assertDecodableImageFile(sourcePath, originalFilename);
  const image = nativeImage.createFromPath(sourcePath);
  if (image.isEmpty()) throw new Error(`Imnota could not read ${originalFilename}. The file may be damaged.`);
  const { project, projectRevision, projectSource } = await host.readProjectMutationBaseline(projectPath);
  const collection = project.collections.find(
    (item) => item.id === (collectionId ?? project.collections.find((candidate) => !candidate.archived)?.id),
  );
  if (!collection) throw new Error('Choose a collection before importing.');
  await ensureCollection(projectPath, collection.id);
  const storedFilename = await host.uniqueStoredName(projectPath, originalFilename);
  const imageSource = await fs.readFile(sourcePath);
  const timestamp = nowIso();
  const annotationFile = `collections/${collection.id}/annotations/${storedFilename}.json`;
  const descriptionFile = `collections/${collection.id}/descriptions/${storedFilename}.md`;
  project.screenshots.push({
    collectionId: collection.id,
    id: `shot_${crypto.randomUUID()}`,
    originalFilename,
    storedFilename,
    title: originalFilename,
    description: '',
    position: host.nextScreenshotPosition(project, collection.id),
    createdAt: timestamp,
    updatedAt: timestamp,
    priority: 'medium',
    annotationFile,
    descriptionFile,
    originalWidth: image.getSize().width,
    originalHeight: image.getSize().height,
    includeInExport: true,
    ...(source ? { source } : {}),
  });
  project.updatedAt = timestamp;
  collection.archived = false;
  const absent = screenshotTransactionBaseline(null);
  try {
    return await host.commitFileTransaction(
      projectPath,
      'capture',
      [
        {
          relativePath: `collections/${collection.id}/screenshots/${storedFilename}`,
          after: imageSource,
          expectedBefore: absent,
        },
        { relativePath: annotationFile, after: Buffer.from('[]'), expectedBefore: absent },
        { relativePath: descriptionFile, after: Buffer.from(''), expectedBefore: absent },
        {
          relativePath: 'project.json',
          after: Buffer.from(JSON.stringify(project, null, 2)),
          expectedBefore: screenshotTransactionBaseline(projectSource),
        },
      ],
      () => host.assertProjectRevision(projectPath, projectRevision),
    );
  } catch (error) {
    // The save already restored the project. The source image still exists, so a failed import
    // is simply repeated; do not leave a candidate that would interrupt the next open.
    if (!(error instanceof ScreenshotTransactionError) || error.code !== 'commit-failed' || !error.token)
      throw error;
    await host.discardFileTransaction(projectPath, error.token).catch(() => undefined);
    throw error.cause ?? error;
  }
}
