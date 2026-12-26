import { describe, expect, it } from 'vitest';
import type { PromptCollectionInput } from '../../shared/prompt-bundles';
import { fingerprintPromptExportSnapshot, PROMPT_EXPORT_SNAPSHOT_VERSION } from './prompt-export-snapshot';

const textItem = {
  id: 'text-a',
  kind: 'text' as const,
  position: 1,
  includeInExport: true,
  markdown: 'Expected behavior',
  contentRevision: 'revision-1',
};

const snapshot: PromptCollectionInput = {
  collectionId: 'collection-a',
  collectionName: 'Feedback',
  overallContext: 'Review the updated screen.',
  screenshots: [],
  items: [textItem],
};

describe('prompt export snapshot identity', () => {
  it('invalidates a saved plan when comparison membership or roles change', async () => {
    const comparison = { kind: 'current-expected' as const, leftId: 'one', rightId: 'two' };
    const plain = await fingerprintPromptExportSnapshot(snapshot);
    const paired = await fingerprintPromptExportSnapshot({ ...snapshot, comparison });
    const reversed = await fingerprintPromptExportSnapshot({
      ...snapshot,
      comparison: { ...comparison, leftId: 'two', rightId: 'one' },
    });
    const reviewed = await fingerprintPromptExportSnapshot({
      ...snapshot,
      comparison: { ...comparison, kind: 'before-after' },
    });
    expect(new Set([plain, paired, reversed, reviewed]).size).toBe(4);
  });
  it('uses a versioned stable fingerprint for the same saved input', async () => {
    expect(PROMPT_EXPORT_SNAPSHOT_VERSION).toBe(4);
    await expect(fingerprintPromptExportSnapshot(snapshot)).resolves.toBe(
      await fingerprintPromptExportSnapshot(snapshot),
    );
  });

  it('still invalidates saved artifacts when the recognised-text preference changes', async () => {
    expect(await fingerprintPromptExportSnapshot(snapshot, [], true)).not.toBe(
      await fingerprintPromptExportSnapshot(snapshot, [], false),
    );
  });

  it('changes when content, order, or export metadata changes', async () => {
    const original = await fingerprintPromptExportSnapshot(snapshot);
    const changedText = await fingerprintPromptExportSnapshot({
      ...snapshot,
      items: [{ ...textItem, markdown: 'Different expected behavior' }],
    });
    const changedInclusion = await fingerprintPromptExportSnapshot({
      ...snapshot,
      items: [{ ...textItem, includeInExport: false }],
    });
    const changedCollection = await fingerprintPromptExportSnapshot({
      ...snapshot,
      collectionName: 'New name',
    });

    expect(new Set([original, changedText, changedInclusion, changedCollection]).size).toBe(4);
  });

  it('changes when a screenshot source is edited, so a stale export is not reused', async () => {
    const shot = {
      id: 'shot-a',
      position: 0,
      title: 'Shot',
      originalFilename: 'a.png',
      description: '',
      priority: 'medium' as const,
      includeInExport: true,
      nativeWidth: 10,
      nativeHeight: 10,
      contentRevision: 'r1',
      annotations: [],
      source: { via: 'capture' as const, capturedAt: '2026-10-10T10:00:00.000Z', windowTitle: 'Before' },
    };
    const before = await fingerprintPromptExportSnapshot({ ...snapshot, screenshots: [shot], items: [shot] });
    const edited = { ...shot, source: { ...shot.source, windowTitle: 'After' } };
    await expect(
      fingerprintPromptExportSnapshot({ ...snapshot, screenshots: [edited], items: [edited] }),
    ).resolves.not.toBe(before);
  });

  it('preserves ordered mixed content as part of the snapshot identity', async () => {
    const text = textItem;
    const drawing = {
      id: 'drawing-a',
      kind: 'drawing' as const,
      position: 2,
      title: 'Flow',
      originalFilename: 'flow.png',
      includeInExport: true,
      nativeWidth: 320,
      nativeHeight: 240,
      contentRevision: 'drawing-revision-1',
      sourceFilename: 'flow.json',
    };
    const first = await fingerprintPromptExportSnapshot({
      ...snapshot,
      items: [text, drawing],
    });
    const reordered = await fingerprintPromptExportSnapshot({
      ...snapshot,
      items: [
        { ...drawing, position: 1 },
        { ...text, position: 2 },
      ],
    });

    expect(first).not.toBe(reordered);
  });

  it('ignores optional OCR results but detects saved screenshot changes', async () => {
    const shot = {
      id: 'shot-a',
      kind: 'screenshot' as const,
      position: 0,
      title: 'Shot',
      originalFilename: 'a.png',
      description: 'Saved description',
      priority: 'medium' as const,
      includeInExport: true,
      nativeWidth: 10,
      nativeHeight: 10,
      contentRevision: 'r1',
      annotations: [],
    };
    const input = { ...snapshot, screenshots: [shot], items: [shot] };
    const original = await fingerprintPromptExportSnapshot(input);
    const recognized = { ...shot, visibleText: 'Optional label' };
    await expect(
      fingerprintPromptExportSnapshot({ ...input, screenshots: [recognized], items: [recognized] }),
    ).resolves.toBe(original);
    for (const changed of [
      { ...recognized, description: 'Edited description' },
      { ...recognized, contentRevision: 'r2' },
      {
        ...recognized,
        annotations: [{ id: 'note', kind: 'text' as const, x: 1, y: 1, zIndex: 0, text: 'Saved note' }],
      },
    ]) {
      await expect(
        fingerprintPromptExportSnapshot({ ...input, screenshots: [changed], items: [changed] }),
      ).resolves.not.toBe(original);
    }
  });

  it('changes when included image bytes change without a metadata revision', async () => {
    const original = await fingerprintPromptExportSnapshot(snapshot, [['shot-a', 'original-pixels']]);
    const changed = await fingerprintPromptExportSnapshot(snapshot, [['shot-a', 'edited-pixels']]);
    expect(changed).not.toBe(original);
  });
});
