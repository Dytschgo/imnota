import type { ProjectListItem, ProjectSnapshot } from '../../shared/types';
import { resolveRecentCollections, type RecentCollection } from '../navigation-history';

export interface CaptureDestination {
  projectPath: string;
  collectionId: string;
}

export interface CaptureDestinationChoice extends CaptureDestination {
  projectName: string;
  collectionName: string;
}

export function currentCaptureDestination(
  snapshot: ProjectSnapshot | null,
  activeCollectionId: string,
): CaptureDestination | null {
  const collection = snapshot?.project.collections.find((item) => item.id === activeCollectionId);
  if (!snapshot || !collection) return null;
  return { projectPath: snapshot.projectPath, collectionId: collection.id };
}

export function lastUsedCurrentDestination(
  projects: readonly ProjectListItem[],
  recentCollections: readonly RecentCollection[],
): CaptureDestination | null {
  const recent = resolveRecentCollections([...projects], [...recentCollections])[0];
  if (!recent) return null;
  return { projectPath: recent.projectPath, collectionId: recent.id };
}

export function captureDestinationChoices(snapshot: ProjectSnapshot | null): CaptureDestinationChoice[] {
  if (!snapshot || snapshot.project.status === 'archived') return [];
  return snapshot.project.collections.map((collection) => ({
    projectPath: snapshot.projectPath,
    collectionId: collection.id,
    projectName: snapshot.project.name,
    collectionName: collection.name,
  }));
}
