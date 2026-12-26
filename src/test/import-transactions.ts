import fs from 'node:fs/promises';
import path from 'node:path';
import { projectRevisionForSource } from '../../electron/project-watch.js';
import { commitScreenshotFileTransaction } from '../../electron/screenshot-transaction-adapter.js';
import {
  discardScreenshotTransaction,
  type ScreenshotTransactionOperations,
} from '../../electron/screenshot-transactions.js';
import type { ScreenshotImportHost } from '../../electron/screenshot-import.js';
import { atomicWrite, writeNewFiles } from '../../electron/files.js';

/** The real journal and revision checks main.ts supplies to image import, without Electron. */
export function importTransactions(): Pick<
  ScreenshotImportHost,
  'assertProjectRevision' | 'commitFileTransaction' | 'discardFileTransaction' | 'readProjectMutationBaseline'
> {
  const operations: ScreenshotTransactionOperations = {
    write: atomicWrite,
    writeNewFiles,
    unlink: (target) => fs.unlink(target),
    removeDirectory: (target) => fs.rm(target, { recursive: true, force: true }),
  };
  const source = (projectPath: string) => fs.readFile(path.join(projectPath, 'project.json'));
  return {
    readProjectMutationBaseline: async (projectPath) => {
      const projectSource = await source(projectPath);
      return {
        project: JSON.parse(projectSource.toString('utf8')),
        projectRevision: projectRevisionForSource(projectSource),
        projectSource,
      };
    },
    assertProjectRevision: async (projectPath, expected) => {
      if (projectRevisionForSource(await source(projectPath)) !== expected)
        throw new Error('The project changed while the save was prepared.');
    },
    commitFileTransaction: async (projectPath, kind, writes, assertBaseline) => {
      const result = await commitScreenshotFileTransaction(projectPath, {
        kind,
        writes,
        assertBaseline,
        operations,
      });
      return result.warning ? [result.warning] : [];
    },
    discardFileTransaction: (projectPath, token) =>
      discardScreenshotTransaction(projectPath, token, operations),
  };
}
