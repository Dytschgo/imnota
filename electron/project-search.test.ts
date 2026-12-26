// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectData } from '../src/shared/types.js';
import { assertNoLinks, isWithin } from './files.js';
import { ProjectSearchService, SEARCH_LIMITS } from './project-search.js';

const temporaryDirectories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryDirectories.splice(0).map((folder) => fs.rm(folder, { recursive: true })));
});

async function fixture(status: ProjectData['status'] = 'active') {
  const workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-search-')));
  temporaryDirectories.push(workspace);
  const projectPath = path.join(workspace, status === 'active' ? 'alpha' : 'archive');
  const collectionId = '001-feedback';
  const base = path.join(projectPath, 'collections', collectionId);
  await Promise.all(
    ['descriptions', 'annotations', 'text', 'drawings'].map((folder) =>
      fs.mkdir(path.join(base, folder), { recursive: true }),
    ),
  );
  const now = '2026-09-08T10:00:00.000Z';
  const project: ProjectData = {
    schemaVersion: 4,
    id: `project-${status}`,
    name: status === 'active' ? 'Checkout review' : 'Retired checkout',
    description: 'Project metadata about payments',
    createdAt: now,
    updatedAt: now,
    status,
    favourite: false,
    collections: [
      {
        id: collectionId,
        name: 'Mobile checkout',
        archived: false,
        createdAt: now,
        updatedAt: now,
        overallContext: 'Collection context for the compact breakpoint',
      },
    ],
    screenshots: [
      {
        collectionId,
        id: 'shot-one',
        originalFilename: 'checkout.png',
        storedFilename: 'checkout.png',
        title: 'Payment screen',
        description: 'stale preview only',
        position: 0,
        createdAt: now,
        updatedAt: now,
        priority: 'high',
        annotationFile: `collections/${collectionId}/annotations/checkout.png.json`,
        descriptionFile: `collections/${collectionId}/descriptions/checkout.png.md`,
        originalWidth: 800,
        originalHeight: 600,
        includeInExport: true,
      },
    ],
    contentItems: [
      {
        kind: 'text',
        id: 'text-one',
        collectionId,
        position: 1,
        includeInExport: true,
        createdAt: now,
        updatedAt: now,
        markdownFilename: 'notes.md',
        preview: 'Short preview',
      },
      {
        kind: 'drawing',
        id: 'drawing-one',
        collectionId,
        position: 2,
        includeInExport: true,
        createdAt: now,
        updatedAt: now,
        title: 'User flow',
        description: 'Delivery path for returning customers',
        sourceFilename: 'flow.json',
        imageFilename: 'flow.png',
        originalWidth: 800,
        originalHeight: 600,
      },
    ],
    exportPreferences: {
      includeOriginalScreenshots: true,
      includeAnnotationMetadata: true,
      template: 'default',
    },
  };
  await Promise.all([
    fs.writeFile(path.join(projectPath, 'project.json'), JSON.stringify(project)),
    fs.writeFile(
      path.join(base, 'descriptions', 'checkout.png.md'),
      'The confirm button overlaps the total on a narrow screen.',
    ),
    fs.writeFile(
      path.join(base, 'annotations', 'checkout.png.json'),
      JSON.stringify([
        { id: 'annotation-one', kind: 'callout', text: 'Copy says Pay naw', x: 0, y: 0, zIndex: 1 },
      ]),
    ),
    fs.writeFile(
      path.join(base, 'text', 'notes.md'),
      '# Research\nThe preview omits this full markdown retention detail.',
    ),
    fs.writeFile(
      path.join(base, 'drawings', 'flow.json'),
      JSON.stringify({ elements: [{ type: 'text', text: 'Review basket before checkout' }] }),
    ),
  ]);
  return { workspace, projectPath, collectionId };
}

function service(
  workspace: string,
  hooks: Pick<ConstructorParameters<typeof ProjectSearchService>[0], 'beforeFileOpen' | 'afterFileOpen'> = {},
) {
  return new ProjectSearchService({
    workspace: () => workspace,
    authorizeProject: async (projectPath) => {
      if (!isWithin(workspace, projectPath)) throw new Error('outside workspace');
      await assertNoLinks(projectPath);
      return projectPath;
    },
    assertNoLinks,
    ...hooks,
  });
}

describe('ProjectSearchService', () => {
  it('keeps project and sibling results when one sidecar cannot be read, counting it once', async () => {
    const { workspace } = await fixture();
    const search = service(workspace, {
      beforeFileOpen: async (target) => {
        if (target.endsWith('notes.md'))
          throw Object.assign(new Error('unreadable sidecar'), { code: 'EACCES' });
      },
    });
    const result = await search.search({ query: 'checkout' });
    expect(result.results.some((row) => row.kind === 'project')).toBe(true);
    expect(result.results.some((row) => row.kind === 'drawing')).toBe(true);
    expect(result.warnings).toEqual([
      '1 local file was skipped because they were unavailable or exceeded the search limits.',
    ]);
  });

  it('positions excerpts in original Korean text after normalization expands it', async () => {
    const { workspace, projectPath, collectionId } = await fixture();
    await fs.writeFile(
      path.join(projectPath, 'collections', collectionId, 'text/notes.md'),
      '한글'.repeat(120) + ' 바나나',
    );
    const result = await service(workspace).search({ query: '바나나' });
    expect(result.results[0]?.excerpt).toContain('바나나');
    expect(result.results[0]?.excerpt.length).toBeGreaterThan(10);
  });

  it.each([1, 2])('finds legacy v%s metadata without modifying its files', async (schemaVersion) => {
    const { workspace, projectPath } = await fixture();
    const target = path.join(projectPath, 'project.json');
    const source = JSON.stringify({
      schemaVersion,
      id: 'legacy',
      name: 'Legacy searchable',
      description: 'Legacy description',
      createdAt: '2020-01-01',
      updatedAt: '2020-01-02',
      status: 'active',
      favourite: false,
      tags: [],
      screenshots: [],
    });
    await fs.writeFile(target, source);
    const response = await service(workspace).search({ query: 'Legacy searchable' });
    expect(response.results).toMatchObject([{ kind: 'project', title: 'Legacy searchable' }]);
    expect(response.warnings).toBeUndefined();
    expect(await fs.readFile(target, 'utf8')).toBe(source);
  });

  it('searches full Markdown, descriptions, annotations, drawing text, and navigation targets', async () => {
    const { workspace } = await fixture();
    const search = service(workspace);
    expect((await search.search({ query: 'full markdown retention' })).results[0]).toMatchObject({
      kind: 'text',
      target: { itemId: 'text-one', collectionId: '001-feedback' },
    });
    expect((await search.search({ query: 'overlaps the total' })).results[0]).toMatchObject({
      kind: 'screenshot',
      target: { itemId: 'shot-one' },
    });
    expect((await search.search({ query: 'Pay naw' })).results[0]).toMatchObject({
      kind: 'annotation',
      target: { itemId: 'shot-one', annotationId: 'annotation-one' },
    });
    expect((await search.search({ query: 'Review basket' })).results[0]).toMatchObject({
      kind: 'drawing',
      target: { itemId: 'drawing-one' },
    });
  });

  it('filters before ranking and limiting, including drawing descriptions on a warm index', async () => {
    const { workspace } = await fixture();
    const search = service(workspace);
    expect((await search.search({ query: 'checkout', limit: 1 })).results[0].kind).toBe('project');
    const filtered = await search.search({ query: 'checkout', kind: 'drawing', limit: 1 });
    expect(filtered.results.map((row) => row.target.itemId)).toEqual(['drawing-one']);
    expect(filtered.truncated).toBe(false);
    expect((await search.search({ query: 'returning customers' })).results[0]).toMatchObject({
      kind: 'drawing',
      target: { itemId: 'drawing-one' },
    });
  });

  it('keeps recovery folders out of the project budget while including ordinary hidden projects', async () => {
    const { workspace, projectPath } = await fixture();
    await fs.rename(projectPath, path.join(workspace, '.review'));
    await fs.mkdir(path.join(workspace, '.imnota-backups'));
    await fs.writeFile(path.join(workspace, '.imnota-backups', 'project.json'), 'unrelated data');
    const result = await service(workspace).search({ query: 'payments' });
    expect(result.results[0].target.projectId).toBe('project-active');
    expect(result.truncated).toBe(false);
    expect(result.warnings).toBeUndefined();
  });

  it('excludes archived projects by default and supports archive-only search', async () => {
    const { workspace } = await fixture('archived');
    const search = service(workspace);
    expect((await search.search({ query: 'Retired checkout' })).results).toEqual([]);
    expect((await search.search({ query: 'Retired checkout', scope: 'archived' })).results[0]).toMatchObject({
      kind: 'project',
      projectName: 'Retired checkout',
    });
  });

  it('invalidates cached content after an external edit', async () => {
    const { workspace, projectPath, collectionId } = await fixture();
    const search = service(workspace);
    expect((await search.search({ query: 'full markdown retention' })).results).toHaveLength(1);
    await fs.writeFile(
      path.join(projectPath, 'collections', collectionId, 'text', 'notes.md'),
      '# Research\nExternal editor added the accessibility acceptance criterion.',
    );
    expect((await search.search({ query: 'accessibility acceptance' })).results[0]).toMatchObject({
      kind: 'text',
      target: { itemId: 'text-one' },
    });
  });

  it('skips oversized content and reports an incomplete search', async () => {
    const { workspace, projectPath, collectionId } = await fixture();
    await fs.writeFile(
      path.join(projectPath, 'collections', collectionId, 'text', 'notes.md'),
      `hidden-token-${'x'.repeat(SEARCH_LIMITS.fileBytes + 1)}`,
    );
    const result = await service(workspace).search({ query: 'hidden-token' });
    expect(result.results).toEqual([]);
    expect(result.truncated).toBe(true);
    expect(result.warnings?.[0]).toMatch(/file was skipped/i);
  });

  it('rejects a file replaced between validation and handle identity verification', async () => {
    const { workspace, projectPath, collectionId } = await fixture();
    const target = path.join(projectPath, 'collections', collectionId, 'text', 'notes.md');
    const original = `${target}.original`;
    const replacement = `${target}.replacement`;
    const openedReplacement = `${target}.opened`;
    await fs.writeFile(replacement, 'secret replacement content');
    let swapped = false;
    const search = service(workspace, {
      beforeFileOpen: async (filePath) => {
        if (filePath !== target || swapped) return;
        swapped = true;
        await fs.rename(target, original);
        await fs.rename(replacement, target);
      },
      afterFileOpen: async (filePath) => {
        if (filePath !== target || !swapped) return;
        await fs.rename(target, openedReplacement);
        await fs.rename(original, target);
      },
    });
    const result = await search.search({ query: 'secret replacement' });
    expect(result.results).toEqual([]);
    expect(result.truncated).toBe(true);
    expect(result.warnings?.[0]).toMatch(/skipped/i);
  });
});

// Real rename/open/read flow: vary one identity field and hold its counterpart equal.
// Only identity fields are projected; no native filesystem collision is assumed.
it.each(
  (['ino', 'dev'] as const).flatMap((field) => [100n, 9851624189743415n].map((own) => ({ field, own }))),
)('rejects opened replacement with exact $field identity $own', async ({ field, own }) => {
  const foreign = own + 1n;
  const { workspace, projectPath, collectionId } = await fixture();
  const target = path.join(projectPath, 'collections', collectionId, 'text', 'notes.md');
  const original = `${target}.original`;
  const moved = `${target}.opened`;
  const replacement = `${target}.replacement`;
  const bytes = await fs.readFile(target);
  await fs.writeFile(replacement, 'secret replacement content');
  const open = fs.open.bind(fs);
  const lstat = fs.lstat.bind(fs);
  const closed = vi.fn();
  let openedStats = 0;
  let pathStats = 0;
  const openSpy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]) === target) {
      const stat = handle.stat.bind(handle);
      const close = handle.close.bind(handle);
      handle.stat = (async (options?: { bigint?: boolean }) => {
        const value = options?.bigint ? await stat({ bigint: true }) : await stat();
        openedStats++;
        Object.assign(
          value,
          typeof value.ino === 'bigint'
            ? { [field]: foreign, [field === 'ino' ? 'dev' : 'ino']: 7n }
            : { [field]: Number(foreign), [field === 'ino' ? 'dev' : 'ino']: 7 },
        );
        return value;
      }) as typeof handle.stat;
      handle.close = async () => {
        await close();
        closed();
      };
    }
    return handle;
  });
  const pathSpy = vi.spyOn(fs, 'lstat').mockImplementation((async (file, options?: { bigint?: boolean }) => {
    const value = options?.bigint ? await lstat(file, { bigint: true }) : await lstat(file);
    if (String(file) === target) {
      pathStats++;
      Object.assign(
        value,
        typeof value.ino === 'bigint'
          ? { [field]: own, [field === 'ino' ? 'dev' : 'ino']: 7n }
          : { [field]: Number(own), [field === 'ino' ? 'dev' : 'ino']: 7 },
      );
    }
    return value;
  }) as typeof fs.lstat);
  const search = service(workspace, {
    beforeFileOpen: async (file) => {
      if (file !== target) return;
      await fs.rename(target, original);
      await fs.rename(replacement, target);
    },
    afterFileOpen: async (file) => {
      if (file !== target) return;
      await fs.rename(target, moved);
      await fs.rename(original, target);
    },
  });
  const result = await search.search({ query: 'secret replacement' });
  expect(await fs.readFile(target)).toEqual(bytes);
  expect(await fs.readFile(moved, 'utf8')).toBe('secret replacement content');
  expect(openedStats).toBeGreaterThan(0);
  expect(pathStats).toBeGreaterThan(0);
  expect(closed).toHaveBeenCalledOnce();
  expect(result.results).toEqual([]);
  expect(result.truncated).toBe(true);
  expect(result.warnings?.[0]).toMatch(/skipped/i);
  openSpy.mockRestore();
  pathSpy.mockRestore();
});
