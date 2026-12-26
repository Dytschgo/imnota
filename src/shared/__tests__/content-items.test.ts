// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { orderedCollectionItems, type DrawingRecord, type TextBlockRecord } from '../content-items.js';
import { validateProject } from '../schema.js';
import { emptyProject } from '../utils.js';

function text(id: string, position: number): TextBlockRecord {
  return {
    id,
    collectionId: '001-collection',
    kind: 'text',
    position,
    includeInExport: true,
    createdAt: '2026-09-07T00:00:00.000Z',
    updatedAt: '2026-09-07T00:00:00.000Z',
    markdownFilename: `${id}.md`,
  };
}

function drawing(id: string, position: number): DrawingRecord {
  return {
    id,
    collectionId: '001-collection',
    kind: 'drawing',
    position,
    includeInExport: true,
    createdAt: '2026-09-07T00:00:00.000Z',
    updatedAt: '2026-09-07T00:00:00.000Z',
    title: 'Architecture',
    sourceFilename: `${id}.json`,
    imageFilename: `${id}.png`,
    originalWidth: 160,
    originalHeight: 120,
  };
}

describe('mixed content contract', () => {
  it('keeps version 3 data free of contentItems', () => {
    const version3 = emptyProject('Existing', '');
    expect(validateProject(version3)).not.toHaveProperty('contentItems');
  });

  it('orders collation-equal legacy screenshot IDs independently of storage order', () => {
    const project = emptyProject('Legacy', '');
    project.screenshots = ['a\u0000', 'a'].map((id, index) => ({
      collectionId: project.collections[0].id,
      id,
      originalFilename: `${index}.png`,
      storedFilename: `${index}.png`,
      title: 'Screen',
      description: '',
      position: 0,
      createdAt: '2026-09-07T00:00:00.000Z',
      updatedAt: '2026-09-07T00:00:00.000Z',
      priority: 'medium',
      annotationFile: `collections/${project.collections[0].id}/annotations/${index}.png.json`,
      descriptionFile: `collections/${project.collections[0].id}/descriptions/${index}.png.md`,
      originalWidth: 1,
      originalHeight: 1,
      includeInExport: true,
    }));
    expect('a'.localeCompare('a\u0000')).toBe(0);
    for (const screenshots of [project.screenshots, [...project.screenshots].reverse()]) {
      const validated = validateProject({ ...project, screenshots });
      expect(orderedCollectionItems(validated, project.collections[0].id).map((item) => item.id)).toEqual([
        'a',
        'a\u0000',
      ]);
    }
  });

  it('rejects IDs, paths, and positions that alias across mixed records', () => {
    const project = {
      ...emptyProject('Invalid', ''),
      schemaVersion: 4 as const,
      contentItems: [text('same', 0), drawing('drawing_a', 0)],
    };
    expect(() => validateProject(project)).toThrow(/duplicate mixed-content positions/);
    project.contentItems = [text('same', 0), { ...text('other', 1), markdownFilename: 'same.md' }];
    expect(() => validateProject(project)).toThrow(/aliased storage paths/);
    project.screenshots = [
      {
        collectionId: '001-collection',
        id: 'same',
        originalFilename: 'screen.png',
        storedFilename: 'screen.png',
        title: 'Screen',
        description: '',
        position: 1,
        createdAt: '',
        updatedAt: '',
        priority: 'medium',
        annotationFile: 'collections/001-collection/annotations/screen.png.json',
        descriptionFile: 'collections/001-collection/descriptions/screen.png.md',
        originalWidth: 1,
        originalHeight: 1,
        includeInExport: true,
      },
    ];
    project.contentItems = [text('same', 0)];
    expect(() => validateProject(project)).toThrow(/duplicate content IDs/);
  });
});
