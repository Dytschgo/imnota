import type { BackupRestoreResult } from '../src/shared/backups.js';
import type { ProjectSnapshot } from '../src/shared/types.js';

type CommittedRestore = Omit<BackupRestoreResult, 'snapshot' | 'openError'>;

export async function openCommittedBackupRestore(
  committed: CommittedRestore,
  openProject: (projectPath: string) => Promise<ProjectSnapshot>,
): Promise<BackupRestoreResult> {
  try {
    return {
      ...committed,
      snapshot: await openProject(committed.projectPath),
    };
  } catch (error) {
    return {
      ...committed,
      openError: error instanceof Error ? error.message : String(error),
      warnings: committed.warnings ?? [],
    };
  }
}
