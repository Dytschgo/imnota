import * as promptBundles from '../../shared/prompt-bundles';
import { createElement } from 'react';
import { act, fireEvent, render, renderHook, within } from '@testing-library/react';
import { PromptBundleCard } from './PromptBundleCard';
import { PromptSharingDialog } from './PromptSharingDialog';
import { usePromptBundleController } from './usePromptBundleController';
import { describe, expect, test, vi } from 'vitest';
import type { Annotation, ProjectData, ProjectSnapshot, ScreenshotRecord } from '../../shared/types';
import type {
  PromptExportBundleContent,
  PromptExportBundleGrant,
  PromptExportFinalized,
  PromptExportSessionInfo,
  WorkflowResult,
} from '../../shared/workflow-bridge';
import type { PromptBundleComposition } from '../prompt-bundle-render';
import {
  PromptBundleControllerEngine,
  MAX_RETAINED_EXPORT_CHARACTERS,
  type PromptBundleComposeControllerOptions,
  type PromptBundleControllerBridge,
  type PromptBundleControllerRendering,
  type PromptExportBundleManifestInput,
  type SavedPromptExportContext,
} from './prompt-export-controller-core';

const PNG = 'data:image/png;base64,QUJD';
const THUMBNAIL = 'data:image/png;base64,VEhVTUI=';

function ok<T>(value: T): WorkflowResult<T> {
  return { ok: true, value };
}

function screenshot(index: number, includeInExport = true): ScreenshotRecord {
  const id = `shot-${index + 1}`;
  return {
    collectionId: 'collection',
    id,
    originalFilename: `${id}.png`,
    storedFilename: `${id}.png`,
    title: `Picture title ${index + 1}`,
    description: `Description ${index + 1}`,
    position: index,
    createdAt: '2026-09-07T10:00:00.000Z',
    updatedAt: '2026-09-07T10:00:00.000Z',
    priority: 'medium',
    annotationFile: `${id}.annotations.json`,
    descriptionFile: `${id}.md`,
    originalWidth: 100,
    originalHeight: 80,
    includeInExport,
  };
}

function savedContext(screenshots: ScreenshotRecord[]): SavedPromptExportContext {
  const snapshot: ProjectSnapshot = {
    projectPath: 'P:/opaque-project-grant',
    project: {
      schemaVersion: 3,
      collections: [
        {
          id: 'collection',
          name: 'Checkout review',
          archived: false,
          createdAt: '2026-09-07T10:00:00.000Z',
          updatedAt: '2026-09-07T10:00:00.000Z',
          overallContext: 'Keep the checkout accessible.',
        },
      ],
      id: 'project',
      name: 'Project',
      description: '',
      createdAt: '2026-09-07T10:00:00.000Z',
      updatedAt: '2026-09-07T10:00:00.000Z',
      status: 'active',
      favourite: false,
      screenshots,
      exportPreferences: {
        includeOriginalScreenshots: false,
        includeAnnotationMetadata: false,
        template: 'default',
      },
    },
    thumbnails: Object.fromEntries(screenshots.map((item) => [item.id, THUMBNAIL])),
    recoveryFound: false,
  };
  return { snapshot, collectionId: 'collection' };
}

interface FakeBridgeOptions {
  annotations?: Readonly<Record<string, Annotation[]>>;
  revisionForLoad?: (screenshotId: string, callNumber: number) => string;
  failContextCopy?: boolean;
  /** Clipboard read-back for combined copies; defaults to every format present. */
  placed?: { text: boolean; html: boolean; image: boolean; files: boolean };
  failFinish?: boolean;
  recognizeScreenshotText?: (input: {
    pngDataUrl: string;
    screenshotId: string;
    crop?: { x: number; y: number; width: number; height: number };
  }) => Promise<string>;
}

function fakeBridge(options: FakeBridgeOptions = {}) {
  const loadCounts = new Map<string, number>();
  const starts: Array<{
    projectPath: string;
    collectionId: string;
    bundles: readonly PromptExportBundleManifestInput[];
  }> = [];
  const writes: Array<{
    sessionId: string;
    bundleNumber: number;
    pngDataUrl?: string;
    markdown: string;
    sourceAssets?: readonly { filename: string; source: string }[];
  }> = [];
  const copies: Array<{ sessionId: string; bundleNumber: number; target: string }> = [];
  const opens: Array<{ sessionId: string; bundleNumber: number; target: string }> = [];
  const finishes: Array<{ sessionId: string; masterMarkdown?: string }> = [];
  const cancellations: string[] = [];
  let sessionCount = 0;

  const grants = (sessionId: string): PromptExportBundleGrant[] =>
    writes
      .filter((write) => write.sessionId === sessionId)
      .map((write) => ({
        bundleNumber: write.bundleNumber,
        pngFilename: write.pngDataUrl ? `Prompt-${write.bundleNumber}.png` : '',
        markdownFilename: `Prompt-${write.bundleNumber}.md`,
      }));

  const bridge: PromptBundleControllerBridge = {
    async loadScreenshotContent({ screenshot: item }) {
      const callNumber = (loadCounts.get(item.id) ?? 0) + 1;
      loadCounts.set(item.id, callNumber);
      return {
        image: {
          filename: item.originalFilename,
          dataUrl: PNG,
          width: item.originalWidth,
          height: item.originalHeight,
        },
        annotations: structuredClone(options.annotations?.[item.id] ?? []),
        description: item.description,
        contentRevision: options.revisionForLoad?.(item.id, callNumber) ?? `revision-${item.id}`,
      };
    },
    async loadContentItem({ itemId }) {
      if (itemId.startsWith('text'))
        return {
          item: {
            id: itemId,
            collectionId: 'collection',
            kind: 'text' as const,
            position: 0,
            includeInExport: true,
            createdAt: '2026-09-07T10:00:00.000Z',
            updatedAt: '2026-09-07T10:00:00.000Z',
            markdownFilename: `${itemId}.md`,
          },
          markdown: `Text body for ${itemId}.`,
          contentRevision: `revision-${itemId}`,
        };
      return {
        item: {
          id: itemId,
          collectionId: 'collection',
          kind: 'drawing' as const,
          position: 0,
          includeInExport: true,
          createdAt: '2026-09-07T10:00:00.000Z',
          updatedAt: '2026-09-07T10:00:00.000Z',
          title: 'Drawing',
          sourceFilename: `${itemId}.json`,
          imageFilename: `${itemId}.png`,
          originalWidth: 100,
          originalHeight: 80,
        },
        source: '{"type":"excalidraw"}',
        image: { filename: `${itemId}.png`, dataUrl: PNG, width: 100, height: 80 },
        contentRevision: `revision-${itemId}`,
      };
    },
    async startPromptExport(input) {
      starts.push(structuredClone(input));
      sessionCount += 1;
      return ok<PromptExportSessionInfo>({
        sessionId: `session-${sessionCount}`,
        collectionId: input.collectionId,
        timestamp: '260907-184205',
        setName: `Checkout review - 260907-184205-${sessionCount}`,
      });
    },
    async writePromptExportBundle(input) {
      writes.push(structuredClone(input));
      return ok({
        bundleNumber: input.bundleNumber,
        pngFilename: `Prompt-${input.bundleNumber}.png`,
        markdownFilename: `Prompt-${input.bundleNumber}.md`,
      });
    },
    async finishPromptExport(input) {
      finishes.push(structuredClone(input));
      if (options.failFinish)
        return {
          ok: false,
          error: { code: 'io-failure', message: 'Could not finalize export.', retryable: true },
        };
      return ok<PromptExportFinalized>({
        status: 'completed',
        published: true,
        bundles: grants(input.sessionId),
        hasMasterMarkdown: Boolean(input.masterMarkdown),
        warnings: [],
      });
    },
    async cancelPromptExport({ sessionId }) {
      cancellations.push(sessionId);
      return ok<PromptExportFinalized>({
        status: 'cancelled',
        published: grants(sessionId).length > 0,
        bundles: grants(sessionId),
        hasMasterMarkdown: false,
        warnings: [],
      });
    },
    async readPromptExportBundle({ sessionId, bundleNumber }) {
      const write = writes.find(
        (candidate) => candidate.sessionId === sessionId && candidate.bundleNumber === bundleNumber,
      );
      if (!write) throw new Error('Missing fake bundle');
      return ok<PromptExportBundleContent>({
        bundleNumber,
        pngFilename: `Prompt-${bundleNumber}.png`,
        markdownFilename: `Prompt-${bundleNumber}.md`,
        markdown: write.markdown,
        imageDataUrl: write.pngDataUrl,
      });
    },
    async copyPromptExportBundle(input) {
      copies.push(structuredClone(input));
      if (options.failContextCopy && (input.target === 'rich' || input.target === 'files'))
        return {
          ok: false,
          error: {
            code: 'clipboard-limit',
            message: 'Combined clipboard content exceeded the native limit.',
            retryable: true,
          },
        };
      return ok({
        target: input.target,
        placed:
          input.target === 'rich' || input.target === 'files' || input.target === 'files-rich'
            ? (options.placed ?? { text: true, html: true, image: true, files: false })
            : undefined,
      });
    },
    async openPromptExportBundle(input) {
      opens.push(structuredClone(input));
      return ok(undefined);
    },
    recognizeScreenshotText: options.recognizeScreenshotText,
  };
  return { bridge, starts, writes, copies, opens, finishes, cancellations, loadCounts };
}

interface FakeRenderingOptions {
  preflightSize?: { width: number; height: number };
  reflectSourceImage?: boolean;
  compose?: (
    bundleNumber: number,
    pictureIds: readonly string[],
    options: PromptBundleComposeControllerOptions,
    defaultCompose: () => Promise<PromptBundleComposition>,
  ) => Promise<PromptBundleComposition>;
}

function fakeRendering(options: FakeRenderingOptions = {}) {
  let activeRenders = 0;
  let maxActiveRenders = 0;
  let renderCount = 0;
  let composeCount = 0;
  const rendering: PromptBundleControllerRendering = {
    async preflight() {
      const size = options.preflightSize ?? { width: 100, height: 80 };
      return { screenshotId: '', ...size, estimatedPngCharacters: 16 };
    },
    async render(image, _annotations, renderOptions) {
      if (renderOptions.signal.aborted) throw new Error('aborted');
      activeRenders += 1;
      maxActiveRenders = Math.max(maxActiveRenders, activeRenders);
      renderCount += 1;
      await Promise.resolve();
      activeRenders -= 1;
      return {
        dataUrl: options.reflectSourceImage ? image.dataUrl : PNG,
        width: options.preflightSize?.width ?? image.width,
        height: options.preflightSize?.height ?? image.height,
        bounds: { x: 0, y: 0, width: image.width, height: image.height },
        sourceBounds: { x: 0, y: 0, width: image.width, height: image.height },
      };
    },
    async compose(bundle, composeOptions) {
      composeCount += 1;
      const defaultCompose = async (): Promise<PromptBundleComposition> => {
        let sourceImage = PNG;
        for (const picture of bundle.pictures) {
          const resolved = await composeOptions.resolvePicturePng(picture);
          if (options.reflectSourceImage) sourceImage = resolved.dataUrl;
          expect(resolved.contentRevision).toBe(picture.contentRevision);
          expect({ width: resolved.width, height: resolved.height }).toEqual({
            width: picture.width,
            height: picture.height,
          });
          resolved.release?.();
        }
        return {
          kind: 'composed',
          dataUrl: sourceImage,
          width: bundle.layout.width,
          height: bundle.layout.height,
          encodedCharacters: 120,
          delivery: bundle.delivery,
          warning: bundle.warning,
        };
      };
      return options.compose
        ? options.compose(
            bundle.number,
            bundle.pictures.map((picture) => picture.screenshotId),
            composeOptions,
            defaultCompose,
          )
        : defaultCompose();
    },
  };
  return {
    rendering,
    stats: {
      get maxActiveRenders() {
        return maxActiveRenders;
      },
      get renderCount() {
        return renderCount;
      },
      get composeCount() {
        return composeCount;
      },
    },
  };
}

function engine(
  getSavedContext: () => Promise<SavedPromptExportContext>,
  bridge: PromptBundleControllerBridge,
  rendering: PromptBundleControllerRendering,
  extra: { getIncludeRecognisedText?: () => boolean } = {},
) {
  return new PromptBundleControllerEngine({ getSavedContext, bridge, rendering, ...extra });
}

describe('prompt export controller orchestration', () => {
  test('reuses an unchanged saved artifact despite optional OCR result differences', async () => {
    let recognized = true;
    const native = fakeBridge({
      recognizeScreenshotText: async () => {
        if (!recognized) throw new Error('Optional OCR timeout');
        return 'Recognized label';
      },
    });
    const context = savedContext([screenshot(0)]);
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering, {
      getIncludeRecognisedText: () => true,
    });
    expect((await controller.copyFresh(1)).ok).toBe(true);
    recognized = false;
    expect((await controller.copyPaths(controller.getState().cards[0])).ok).toBe(true);
    expect((await controller.openFiles(controller.getState().cards[0])).ok).toBe(true);
    expect((await controller.copyFresh(controller.getState().cards[0])).ok).toBe(true);
    expect(native.starts).toHaveLength(1);
    context.snapshot.project.screenshots[0].description = 'A real saved edit';
    expect(await controller.copyPaths(controller.getState().cards[0])).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
  });

  test.each(['copyFresh', 'openFiles'] as const)(
    'does not celebrate a cancelled repeat %s',
    async (action) => {
      let pause = false;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const native = fakeBridge();
      const controller = engine(
        async () => {
          if (pause) await gate;
          return savedContext([screenshot(0)]);
        },
        native.bridge,
        fakeRendering().rendering,
      );
      expect((await controller.copyFresh(1)).ok).toBe(true);
      const props = { onCopyFresh: vi.fn(), onPrepareFreshFiles: vi.fn() };
      const view = render(
        createElement(PromptBundleCard, { bundle: controller.getState().cards[0], ...props }),
      );
      try {
        pause = true;
        const pending = controller[action](controller.getState().cards[0]);
        view.rerender(createElement(PromptBundleCard, { bundle: controller.getState().cards[0], ...props }));
        await act(async () => {
          await controller.cancel();
        });
        view.rerender(createElement(PromptBundleCard, { bundle: controller.getState().cards[0], ...props }));
        expect(view.container.querySelector('[data-celebrate]')).toBeNull();
        expect(view.getByText('Last copied: Text + image')).toBeInTheDocument();
        release();
        expect(await pending).toMatchObject({ ok: false, error: { code: 'cancelled' } });
      } finally {
        release();
        view.unmount();
      }
    },
  );

  test('keeps only the latest direct Markdown copy marked across planned bundles', async () => {
    const native = fakeBridge();
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    const controller = engine(
      async () => savedContext([screenshot(0), screenshot(1)]),
      native.bridge,
      fakeRendering({ preflightSize: { width: 7000, height: 5000 } }).rendering,
    );
    await controller.open();
    expect(controller.getState().cards).toHaveLength(2);
    expect((await controller.copyMarkdown(controller.getState().cards[0])).ok).toBe(true);
    expect((await controller.copyMarkdown(controller.getState().cards[1])).ok).toBe(true);
    expect(controller.getState().cards.map((card) => card.outcome)).toEqual([undefined, 'markdown']);
    expect(native.starts).toHaveLength(0);
  });

  test('restores the recovered plan identity after replanning before cleanup retry', async () => {
    const native = fakeBridge({ failFinish: true });
    const cancel = native.bridge.cancelPromptExport;
    let attempts = 0;
    native.bridge.cancelPromptExport = async (input) => {
      if (++attempts === 1) throw new Error('Unavailable');
      return cancel(input);
    };
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    expect(await controller.prepareFreshFiles()).toMatchObject({
      ok: false,
      error: { code: 'cleanup-pending' },
    });
    const oldPlan = controller.getState().cards[0].planId;
    controller.close();
    expect((await controller.open()).ok).toBe(true);
    expect(controller.getState().cards[0].planId).not.toBe(oldPlan);
    expect((await controller.retryCleanup()).ok).toBe(true);
    expect((await controller.copyFresh(controller.getState().cards[0])).ok).toBe(true);
    expect(native.starts).toHaveLength(1);
  });

  test('clears cleanup recovery feedback when cancellation races a failing finish', async () => {
    const native = fakeBridge();
    let finish!: (value: WorkflowResult<PromptExportFinalized>) => void;
    const finishing = new Promise<WorkflowResult<PromptExportFinalized>>((resolve) => {
      finish = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    native.bridge.finishPromptExport = () => {
      entered();
      return finishing;
    };
    const cancelNative = native.bridge.cancelPromptExport;
    let release!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      release = resolve;
    });
    native.bridge.cancelPromptExport = async (input) => {
      await cleanup;
      return cancelNative(input);
    };
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    const exporting = controller.prepareFreshFiles();
    await started;
    const cancelling = controller.cancel();
    finish({ ok: false, error: { code: 'io-failure', message: 'Finish failed', retryable: true } });
    expect(await cancelling).toMatchObject({ ok: false, error: { code: 'cleanup-pending' } });
    release();
    await exporting;
    expect(controller.getState().cleanupPending).toBe(false);
    expect(controller.getState().error).toBeUndefined();
    expect((await controller.retryCleanup()).ok).toBe(true);
    expect(controller.getState().error).toBeUndefined();
  });

  test('reviews the exact saved handoff after edits and opens its original files without regeneration', async () => {
    const context = savedContext([screenshot(0)]);
    const fake = fakeBridge();
    const rendering = fakeRendering();
    fake.bridge.getPromptExportAgentHandoff = vi.fn(async ({ sessionId, bundleNumber }) =>
      ok({
        bundleId: 'b_' + '1'.repeat(32),
        setName: 'Saved export',
        collectionName: 'Checkout review',
        bundleNumber,
        instruction: `Read saved ${sessionId}`,
        agentAccessEnabled: true,
      }),
    );
    const controller = engine(async () => context, fake.bridge, rendering.rendering);
    expect((await controller.prepareFreshFiles()).ok).toBe(true);
    const receipt = controller.getState().savedHandoff!;
    const originalMarkdown = fake.writes[0].markdown;
    const current = await controller.inspectAgentHandoff(receipt.selection);
    expect(current).toMatchObject({
      ok: true,
      value: { freshness: 'current', pictureNumbers: [1], textCount: 0 },
    });
    context.snapshot.project.screenshots[0].description = 'Changed after handoff';
    await controller.open();
    expect(controller.getState().savedHandoff).toEqual(receipt);
    const changed = await controller.inspectAgentHandoff(receipt.selection);
    expect(changed).toMatchObject({
      ok: true,
      value: { freshness: 'changed', instruction: 'Read saved session-1' },
    });
    expect((await controller.openSavedFiles(receipt.selection)).ok).toBe(true);
    expect(fake.opens).toEqual([
      { sessionId: 'session-1', bundleNumber: 1, target: 'png' },
      { sessionId: 'session-1', bundleNumber: 1, target: 'markdown' },
    ]);
    expect(fake.starts).toHaveLength(1);
    expect(fake.writes[0].markdown).toBe(originalMarkdown);
  });

  test('never substitutes a new export for a missing grant or an instruction-only request', async () => {
    const context = savedContext([screenshot(0)]);
    const fake = fakeBridge();
    const controller = engine(async () => context, fake.bridge, fakeRendering().rendering);
    await controller.open();
    const unsaved = controller.getState().cards[0];
    expect((await controller.inspectAgentHandoff({ planId: unsaved.planId, bundleNumber: 1 })).ok).toBe(
      false,
    );
    expect(fake.starts).toHaveLength(0);
    await controller.prepareFreshFiles();
    const selection = controller.getState().savedHandoff!.selection;
    fake.bridge.getPromptExportAgentHandoff = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'bundle-not-found' as const, message: 'Saved export was removed.', retryable: false },
    }));
    expect(await controller.inspectAgentHandoff(selection)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('no longer available') },
    });
    expect((await controller.openSavedFiles(selection)).ok).toBe(false);
    expect(fake.starts).toHaveLength(1);
    expect(fake.opens).toHaveLength(0);
  });
  test('numbers the full scope before exclusion and shares creation-order note references', async () => {
    const screenshots = [screenshot(0), screenshot(1, false), screenshot(2)];
    const annotations: Record<string, Annotation[]> = {
      'shot-1': [
        { id: 'first', kind: 'text', x: 0, y: 0, text: 'First note', zIndex: 99 },
        { id: 'shape', kind: 'rectangle', x: 10, y: 8, width: 20, height: 16, zIndex: 2 },
        { id: 'blank', kind: 'text', x: 0, y: 0, text: '   ', zIndex: 1 },
        { id: 'a1', kind: 'arrow', x: 12, y: 32, points: [0, 0, 38, 8], zIndex: 3 },
        { id: 's2', kind: 'step', x: 70, y: 40, stepNumber: 1, zIndex: 4 },
        { id: 'second', kind: 'callout', x: 0, y: 0, text: 'Second note', zIndex: 0 },
      ],
    };
    const native = fakeBridge({ annotations });
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext(screenshots), native.bridge, renderer.rendering);

    const result = await controller.prepareFreshFiles();

    expect(result.ok).toBe(true);
    expect(native.writes).toHaveLength(1);
    expect(native.writes[0].markdown).toContain('## Picture 1 — Picture title 1');
    expect(native.writes[0].markdown).toContain('## Picture 3 — Picture title 3');
    expect(native.writes[0].markdown.indexOf('Picture 1 / Note 1')).toBeLessThan(
      native.writes[0].markdown.indexOf('Picture 1 / Note 2'),
    );
    expect(native.writes[0].markdown).toContain(
      [
        '### Picture 1 / Marks',
        '',
        '- text `first` note 1 at 0.0%,0.0% 0.0%×0.0%',
        '- rectangle `shape` at 10.0%,10.0% 20.0%×20.0%',
        '- arrow `a1` from 12.0%,40.0% to 50.0%,50.0%',
        '- step `s2` number 1 at 70.0%,50.0%',
        '- callout `second` note 2 at 0.0%,0.0% 0.0%×0.0%',
      ].join('\n'),
    );
    expect(native.writes[0].markdown).not.toContain('Note 3');
    expect(native.writes[0].markdown).not.toContain('opaque-project-grant');
    for (const markdown of [native.writes[0].markdown, native.finishes[0].masterMarkdown]) {
      expect(markdown).toContain('Excluded: Picture 2');
      expect(markdown).not.toMatch(/Picture title 2|Description 2/);
      expect(markdown).toContain('Picture 1 / Note 1');
      expect(markdown).toContain('Picture 3 — Picture title 3');
    }
    expect(native.finishes[0].masterMarkdown).toContain('Keep the checkout accessible.');
    expect(native.finishes[0].masterMarkdown).not.toContain('opaque-project-grant');
  });

  test('appends on-device Visible text from an injected recognizer', async () => {
    const recognizer = vi.fn(async () => 'Submit order');
    const native = fakeBridge({ recognizeScreenshotText: recognizer });
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );

    const result = await controller.prepareFreshFiles();

    expect(result.ok).toBe(true);
    expect(recognizer).toHaveBeenCalledWith({ pngDataUrl: PNG, screenshotId: 'shot-1' });
    expect(native.writes[0].markdown).toContain('### Visible text\n\nSubmit order\n');
    expect(native.writes[0].markdown).toContain('Description 1');
    expect(native.writes[0].markdown.indexOf('Description 1')).toBeLessThan(
      native.writes[0].markdown.indexOf('### Visible text'),
    );
  });

  test('OCRs cropped source pixels when a crop mark exists', async () => {
    const recognizer = vi.fn(async () => 'Cropped label');
    const native = fakeBridge({
      annotations: {
        'shot-1': [{ id: 'crop', kind: 'crop', x: 10, y: 8, width: 40, height: 24, zIndex: 0 }],
      },
      recognizeScreenshotText: recognizer,
    });
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );

    expect((await controller.prepareFreshFiles()).ok).toBe(true);
    expect(recognizer).toHaveBeenCalledWith({
      pngDataUrl: PNG,
      screenshotId: 'shot-1',
      crop: { x: 10, y: 8, width: 40, height: 24 },
    });
    expect(native.writes[0].markdown).toContain('### Visible text\n\nCropped label\n');
  });

  test('omits Visible text for redacted screenshots and when the recognizer throws', async () => {
    const redacted = fakeBridge({
      annotations: {
        'shot-1': [{ id: 'secret', kind: 'blur', x: 4, y: 4, width: 12, height: 8, zIndex: 0 }],
      },
      recognizeScreenshotText: vi.fn(async () => 'secret token'),
    });
    const redactedController = engine(
      async () => savedContext([screenshot(0)]),
      redacted.bridge,
      fakeRendering().rendering,
    );
    expect((await redactedController.prepareFreshFiles()).ok).toBe(true);
    expect(redacted.bridge.recognizeScreenshotText).not.toHaveBeenCalled();
    expect(redacted.writes[0].markdown).not.toContain('### Visible text');
    expect(redacted.writes[0].markdown).not.toContain('secret token');

    const throwing = fakeBridge({
      recognizeScreenshotText: vi.fn(async () => {
        throw new Error('OCR engine failed');
      }),
    });
    const throwingController = engine(
      async () => savedContext([screenshot(0)]),
      throwing.bridge,
      fakeRendering().rendering,
    );
    const thrown = await throwingController.prepareFreshFiles();
    expect(thrown.ok).toBe(true);
    expect(throwing.writes[0].markdown).not.toContain('### Visible text');
    expect(throwing.writes[0].markdown).toContain('## Picture 1 — Picture title 1');

    const disabled = fakeBridge({
      recognizeScreenshotText: vi.fn(async () => 'should not appear'),
    });
    const disabledController = engine(
      async () => savedContext([screenshot(0)]),
      disabled.bridge,
      fakeRendering().rendering,
      { getIncludeRecognisedText: () => false },
    );
    expect((await disabledController.prepareFreshFiles()).ok).toBe(true);
    expect(disabled.bridge.recognizeScreenshotText).not.toHaveBeenCalled();
    expect(disabled.writes[0].markdown).not.toContain('### Visible text');
  });

  test('uses one bounded OCR wait for the whole export and still writes Markdown when OCR never returns', async () => {
    vi.useFakeTimers();
    try {
      let recognitionStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        recognitionStarted = resolve;
      });
      const recognizer = vi.fn(() => {
        recognitionStarted();
        return new Promise<string>(() => undefined);
      });
      const native = fakeBridge({ recognizeScreenshotText: recognizer });
      const controller = engine(
        async () => savedContext([screenshot(0), screenshot(1)]),
        native.bridge,
        fakeRendering().rendering,
      );

      const result = controller.prepareFreshFiles();
      await started;
      await vi.advanceTimersByTimeAsync(10_000);

      expect(await result).toEqual({ ok: true, sessionId: 'session-1', bundleNumber: 1 });
      expect(recognizer).toHaveBeenCalledTimes(1);
      expect(native.writes).toHaveLength(1);
      expect(native.writes[0].markdown).not.toContain('### Visible text');
    } finally {
      vi.useRealTimers();
    }
  });

  test('preserves indented Markdown in master context and descriptions while normalizing line endings', async () => {
    const context = savedContext([screenshot(0)]);
    context.snapshot.project.collections[0].overallContext =
      '    const enabled = true;\r\n        return enabled;\r\n';
    context.snapshot.project.screenshots[0].description =
      'Run this command:\r\n\r\n    corepack pnpm test\r\n';
    const native = fakeBridge();
    const renderer = fakeRendering();
    const controller = engine(async () => context, native.bridge, renderer.rendering);

    await controller.prepareFreshFiles();

    const overview = native.finishes[0].masterMarkdown;
    expect(overview).toContain('## Context\n\n    const enabled = true;\n        return enabled;\n');
    expect(overview).toContain('Run this command:\n\n    corepack pnpm test\n');
    expect(overview).not.toContain('\r');
  });

  test('copy fresh ignores an open-time plan and exports the latest saved state with reserved identity', async () => {
    const older = savedContext([screenshot(0)]);
    const newerShot = { ...screenshot(0), title: 'Latest saved title' };
    const newer = savedContext([newerShot]);
    let saveCall = 0;
    const native = fakeBridge();
    const renderer = fakeRendering();
    const controller = engine(
      async () => structuredClone(saveCall++ === 0 ? older : newer),
      native.bridge,
      renderer.rendering,
    );

    await controller.open();
    const result = await controller.copyFresh(controller.getState().cards[0]);

    expect(result.ok).toBe(true);
    expect(native.writes[0].markdown).toContain('Latest saved title');
    expect(native.writes[0].markdown).not.toContain('Picture title 1');
    expect(native.writes[0].markdown).toContain('Bundle reference: Checkout review - 260907-184205-1 - 01');
    expect(native.copies).toEqual([{ sessionId: 'session-1', bundleNumber: 1, target: 'rich' }]);
  });

  test('rejects a changed content revision before reserving a native session', async () => {
    const native = fakeBridge({
      revisionForLoad: (_id, call) => (call === 1 ? 'planned-revision' : 'changed-revision'),
    });
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);

    const result = await controller.prepareFreshFiles();

    expect(result).toMatchObject({ ok: false, error: { code: 'content-changed' } });
    expect(native.starts).toHaveLength(0);
    expect(native.writes).toHaveLength(0);
  });

  test('settles actual encoded overflow before manifest reservation or Markdown commit', async () => {
    const events: string[] = [];
    let overflowReturned = false;
    const native = fakeBridge();
    const originalStart = native.bridge.startPromptExport;
    native.bridge.startPromptExport = async (input) => {
      events.push('start');
      return originalStart(input);
    };
    const renderer = fakeRendering({
      compose: async (_number, pictureIds, _options, defaultCompose) => {
        if (!overflowReturned && pictureIds.length === 4) {
          overflowReturned = true;
          events.push('overflow');
          return {
            kind: 'encoded-overflow',
            encodedCharacters: 40_000_000,
            breakBeforeScreenshotId: pictureIds[2],
            message: 'split',
          };
        }
        return defaultCompose();
      },
    });
    const controller = engine(
      async () => savedContext(Array.from({ length: 4 }, (_, index) => screenshot(index))),
      native.bridge,
      renderer.rendering,
    );

    const result = await controller.prepareFreshFiles();

    expect(result.ok).toBe(true);
    expect(events).toEqual(['overflow', 'start']);
    expect(native.starts[0].bundles).toHaveLength(2);
    expect(native.starts[0].bundles).toEqual([
      { bundleNumber: 1, width: 164, height: 352 },
      { bundleNumber: 2, width: 164, height: 352 },
    ]);
    expect(native.writes).toHaveLength(2);
    expect(native.writes[0].markdown).toContain('Bundle 1 of 2');
    expect(native.writes[1].markdown).toContain('See Bundle 1 for context.');
    expect(native.writes[1].markdown).not.toContain('## Context');
  });

  test('does not copy a changed bundle after an encoded split and reuses finalized files on retry', async () => {
    let overflowReturned = false;
    const native = fakeBridge();
    const renderer = fakeRendering({
      compose: async (_number, pictureIds, _options, defaultCompose) => {
        if (!overflowReturned && pictureIds.length === 4) {
          overflowReturned = true;
          return {
            kind: 'encoded-overflow',
            encodedCharacters: 40_000_000,
            breakBeforeScreenshotId: pictureIds[2],
            message: 'split',
          };
        }
        return defaultCompose();
      },
    });
    const controller = engine(
      async () => savedContext(Array.from({ length: 4 }, (_, index) => screenshot(index))),
      native.bridge,
      renderer.rendering,
    );

    expect((await controller.open()).ok).toBe(true);
    const selected = controller.getState().cards[0];
    expect(selected.pictureNumbers).toEqual([1, 2, 3, 4]);

    const firstCopy = await controller.copyFresh(selected);
    expect(firstCopy).toMatchObject({ ok: false, error: { code: 'content-changed' } });
    expect(native.copies).toEqual([]);
    expect(native.starts).toHaveLength(1);
    expect(native.finishes).toHaveLength(1);
    expect(controller.getState().cards.map((card) => card.pictureNumbers)).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(controller.getState().cards[0].artifactSessionId).toBe('session-1');

    const retry = await controller.copyFresh(controller.getState().cards[0]);
    expect(retry).toMatchObject({ ok: true, sessionId: 'session-1', bundleNumber: 1 });
    expect(native.copies).toEqual([{ sessionId: 'session-1', bundleNumber: 1, target: 'rich' }]);
    expect(native.starts).toHaveLength(1);
  });

  test('does not copy a same-number bundle from a different project after preparation', async () => {
    let context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering);

    expect((await controller.open()).ok).toBe(true);
    const selected = controller.getState().cards[0];
    context = savedContext([screenshot(0)]);
    context.snapshot.projectPath = 'P:/another-project';
    context.snapshot.project.id = 'another-project';

    expect(await controller.copyFresh(selected)).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
    expect(native.copies).toEqual([]);
    expect(native.finishes).toHaveLength(1);
    expect(controller.getState().cards[0].artifactSessionId).toBe('session-1');

    expect((await controller.copyFresh(controller.getState().cards[0])).ok).toBe(true);
    expect(native.copies).toEqual([{ sessionId: 'session-1', bundleNumber: 1, target: 'rich' }]);
  });

  test('cancellation stops rendering and keeps only complete native pairs', async () => {
    let composeCall = 0;
    let releaseGate!: () => void;
    const gateEntered = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const native = fakeBridge();
    const renderer = fakeRendering({
      preflightSize: { width: 7000, height: 5000 },
      compose: async (_number, _ids, options, defaultCompose) => {
        composeCall += 1;
        if (composeCall === 4) {
          releaseGate();
          await new Promise<void>((resolve) =>
            options.signal.addEventListener('abort', () => resolve(), { once: true }),
          );
        }
        const composition = await defaultCompose();
        return composition.kind === 'composed'
          ? { ...composition, dataUrl: 'x'.repeat(MAX_RETAINED_EXPORT_CHARACTERS + 1) }
          : composition;
      },
    });
    const controller = engine(
      async () => savedContext([screenshot(0), screenshot(1)]),
      native.bridge,
      renderer.rendering,
    );

    const exportPromise = controller.prepareFreshFiles();
    await gateEntered;
    const cancelResult = await controller.cancel();
    const exportResult = await exportPromise;

    expect(cancelResult.ok).toBe(true);
    expect(exportResult).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(native.writes).toHaveLength(1);
    expect(native.cancellations).toEqual(['session-1']);
    expect(native.finishes).toHaveLength(0);
    expect(controller.getState().progress?.phase).toBe('cancelled');
    expect(controller.getState().cards[0].artifactSessionId).toBe('session-1');
    expect(controller.getState().cards[1].artifactSessionId).toBeUndefined();
  });

  test('discards earlier retained PNGs when a later bundle forces replanning', async () => {
    const native = fakeBridge();
    let overflow = false;
    let encoding = 0;
    const renderer = fakeRendering({
      preflightSize: { width: 1000, height: 3000 },
      compose: async (number, ids, _options, defaultCompose) => {
        if (number === 2 && ids.length === 2 && !overflow) {
          overflow = true;
          return {
            kind: 'encoded-overflow',
            encodedCharacters: 40_000_000,
            breakBeforeScreenshotId: ids[1],
            message: 'split',
          };
        }
        const composed = await defaultCompose();
        return composed.kind === 'composed' ? { ...composed, dataUrl: `${PNG}-${++encoding}` } : composed;
      },
    });
    const controller = engine(
      async () => savedContext(Array.from({ length: 4 }, (_, i) => screenshot(i))),
      native.bridge,
      renderer.rendering,
    );
    expect((await controller.prepareFreshFiles()).ok).toBe(true);
    expect(overflow).toBe(true);
    expect(native.writes.map((write) => write.pngDataUrl)).toEqual([`${PNG}-2`, `${PNG}-3`, `${PNG}-4`]);
  });

  test('cancels a session that resolves after cancellation during startPromptExport', async () => {
    let releaseStart!: () => void;
    let reportStartEntered!: () => void;
    const startEntered = new Promise<void>((resolve) => {
      reportStartEntered = resolve;
    });
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const native = fakeBridge();
    const originalStart = native.bridge.startPromptExport;
    native.bridge.startPromptExport = async (input) => {
      const result = await originalStart(input);
      reportStartEntered();
      await startGate;
      return result;
    };
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);

    const exportPromise = controller.prepareFreshFiles();
    await startEntered;
    const cancelResult = await controller.cancel();
    releaseStart();
    const exportResult = await exportPromise;

    expect(cancelResult.ok).toBe(true);
    expect(exportResult).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(native.cancellations).toEqual(['session-1']);
    expect(native.finishes).toHaveLength(0);
  });

  test.each([1, 10, 20, 50, 100])(
    'keeps %i-screenshot planning metadata-only and rendering sequential',
    async (count) => {
      const screenshots = Array.from({ length: count }, (_, index) => screenshot(index));
      const native = fakeBridge();
      const renderer = fakeRendering();
      const controller = engine(async () => savedContext(screenshots), native.bridge, renderer.rendering);

      const result = await controller.prepareFreshFiles();

      expect(result.ok).toBe(true);
      expect(controller.getState().cards.reduce((total, card) => total + card.screenshotCount, 0)).toBe(
        count,
      );
      expect(controller.getState().cards.every((card) => card.previewDataUrl === THUMBNAIL)).toBe(true);
      expect(controller.getState().cards.every((card) => !card.previewDataUrl?.includes('QUJD'))).toBe(true);
      expect(renderer.stats.maxActiveRenders).toBe(1);
      expect(renderer.stats.renderCount).toBe(count);
      expect(native.loadCounts.size).toBe(count);
    },
  );

  test.each(['first render', 'uncached write', 'Markdown', 'preview'] as const)(
    'rejects same-size screenshot replacement before %s even when metadata stays unchanged',
    async (stage) => {
      const native = fakeBridge();
      const load = native.bridge.loadScreenshotContent;
      let reads = 0;
      native.bridge.loadScreenshotContent = async (input) => {
        const result = await load(input);
        if (++reads >= (stage === 'uncached write' ? 3 : 2))
          result.image = { ...result.image, dataUrl: 'data:image/png;base64,REVG' };
        return result;
      };
      const copy = vi.fn(async () => ok(undefined));
      native.bridge.copyPromptExportMarkdown = copy;
      const renderer = fakeRendering({
        async compose(_number, _ids, _options, compose) {
          const result = await compose();
          return stage === 'uncached write' && result.kind === 'composed'
            ? { ...result, dataUrl: 'x'.repeat(MAX_RETAINED_EXPORT_CHARACTERS + 1) }
            : result;
        },
      });
      const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
      if (stage === 'preview') await controller.open();
      const result = await (stage === 'preview'
        ? controller.loadPreview(controller.getState().cards[0])
        : stage === 'Markdown'
          ? controller.copyMarkdown(1)
          : controller.prepareFreshFiles());
      expect(reads).toBe(stage === 'uncached write' ? 3 : 2);
      expect(controller.getState().preview).toBeUndefined();
      expect(result).toMatchObject({ ok: false, error: { code: 'content-changed' } });
      expect(native.cancellations).toEqual(stage === 'uncached write' ? ['session-1'] : []);
      expect(native.writes).toHaveLength(0);
      expect(native.finishes).toHaveLength(0);
      expect(copy).not.toHaveBeenCalled();
    },
  );

  test('revalidates cached screenshot revisions before writing and cancels stale exports', async () => {
    const native = fakeBridge({ revisionForLoad: (_id, call) => (call < 3 ? 'planned' : 'edited') });
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    expect(await controller.prepareFreshFiles()).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
    expect(native.starts).toHaveLength(1);
    expect(native.writes).toHaveLength(0);
    expect(native.cancellations).toEqual(['session-1']);
    expect(renderer.stats.renderCount).toBe(1);
  });

  test('bounds retained encodings across bundles and discards them between exports', async () => {
    const native = fakeBridge();
    const renderer = fakeRendering({
      preflightSize: { width: 7000, height: 5000 },
      compose: async (_number, _ids, _options, defaultCompose) => {
        const composition = await defaultCompose();
        return composition.kind === 'composed'
          ? { ...composition, dataUrl: 'x'.repeat(MAX_RETAINED_EXPORT_CHARACTERS / 2 + 1) }
          : composition;
      },
    });
    const controller = engine(
      async () => savedContext([screenshot(0), screenshot(1)]),
      native.bridge,
      renderer.rendering,
    );
    expect((await controller.prepareFreshFiles()).ok).toBe(true);
    expect(native.writes).toHaveLength(2);
    expect(renderer.stats.renderCount).toBe(3);
    expect((await controller.prepareFreshFiles()).ok).toBe(true);
    expect(renderer.stats.renderCount).toBe(6);
  });

  test.each(['pixels', 'dimensions'])(
    'rejects changed original %s even when annotation revision is unchanged',
    async (change) => {
      const native = fakeBridge();
      const load = native.bridge.loadScreenshotContent;
      let calls = 0;
      native.bridge.loadScreenshotContent = async (input) => {
        const result = await load(input);
        if (++calls === 3)
          result.image =
            change === 'pixels'
              ? { ...result.image, dataUrl: `${PNG}changed` }
              : { ...result.image, width: result.image.width + 1 };
        return result;
      };
      const controller = engine(
        async () => savedContext([screenshot(0)]),
        native.bridge,
        fakeRendering().rendering,
      );
      expect(await controller.prepareFreshFiles()).toMatchObject({
        ok: false,
        error: { code: 'content-changed' },
      });
      expect(native.writes).toHaveLength(0);
      expect(native.cancellations).toEqual(['session-1']);
    },
  );

  test('does not write a retained encoding when cancellation arrives during revision verification', async () => {
    const native = fakeBridge();
    const load = native.bridge.loadScreenshotContent;
    let loaded = 0;
    let entered!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    native.bridge.loadScreenshotContent = async (input) => {
      const result = await load(input);
      if (++loaded === 3) {
        entered();
        await gate;
      }
      return result;
    };
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    const pending = controller.prepareFreshFiles();
    await started;
    await controller.cancel();
    resume();
    expect(await pending).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(native.writes).toHaveLength(0);
  });

  test('copies Markdown directly without image rendering or a combined-copy attempt', async () => {
    const native = fakeBridge();
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    const renderer = fakeRendering();
    renderer.rendering.compose = vi.fn(async () => {
      throw new Error('No bitmap memory');
    });
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    await controller.open();
    const result = await controller.copyMarkdown(controller.getState().cards[0]);
    expect(result.ok).toBe(true);
    expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledWith(
      expect.stringContaining('Description 1'),
    );
    expect(renderer.rendering.compose).not.toHaveBeenCalled();
    expect(native.copies).toEqual([]);
    expect(controller.getState().cards[0].outcome).toBe('markdown');
  });

  test('direct Markdown omits the unpublished reference after a failed bundle write', async () => {
    const native = fakeBridge();
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    native.bridge.writePromptExportBundle = async () => ({
      ok: false,
      error: { code: 'io-failure', message: 'Could not write bundle.', retryable: true },
    });
    const context = savedContext([screenshot(0)]);
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering);
    await controller.open();
    expect((await controller.copyFresh(controller.getState().cards[0])).ok).toBe(false);
    expect((await controller.copyMarkdown(controller.getState().cards[0])).ok).toBe(true);
    expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledWith(
      expect.stringContaining('Description 1'),
    );
    expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalledWith(
      expect.stringContaining('Bundle reference:'),
    );
  });

  test.each(['context', 'collection', 'project', 'revision'] as const)(
    'direct Markdown copy refuses a saved %s change during verification and can retry',
    async (change) => {
      let context = savedContext([screenshot(0)]);
      context.snapshot.projectRevision = 'saved-one';
      const native = fakeBridge();
      const load = native.bridge.loadScreenshotContent.bind(native.bridge);
      let loads = 0;
      let verificationStarted!: () => void;
      let resume!: () => void;
      const started = new Promise<void>((resolve) => {
        verificationStarted = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        resume = resolve;
      });
      native.bridge.loadScreenshotContent = vi.fn(async (input) => {
        if (++loads === 2) {
          verificationStarted();
          await pending;
        }
        return load(input);
      });
      native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
      const renderer = fakeRendering();
      const controller = engine(async () => context, native.bridge, renderer.rendering);
      const copying = controller.copyMarkdown(1);
      await started;
      context = structuredClone(context);
      if (change === 'context')
        context.snapshot.project.collections[0].overallContext = 'Use the latest saved context.';
      if (change === 'collection') {
        context.collectionId = 'other';
        context.snapshot.project.collections.push({
          ...context.snapshot.project.collections[0],
          id: 'other',
          overallContext: 'Other context.',
        });
        context.snapshot.project.screenshots[0].collectionId = 'other';
      }
      if (change === 'project') context.snapshot.projectPath = 'P:/another-project';
      if (change === 'revision') context.snapshot.projectRevision = 'saved-two';
      resume();
      expect(await copying).toMatchObject({ ok: false, error: { code: 'content-changed' } });
      expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalled();
      expect((await controller.copyMarkdown(1)).ok).toBe(true);
      expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledWith(
        expect.stringContaining(
          context.snapshot.project.collections.find((c) => c.id === context.collectionId)!.overallContext,
        ),
      );
      expect(native.starts).toEqual([]);
      expect(renderer.stats.renderCount).toBe(0);
    },
  );

  test('direct Markdown copy rechecks saved context for an all-text collection', async () => {
    let context = savedContext([]);
    context.snapshot.project.contentItems = [
      {
        id: 'text-1',
        collectionId: 'collection',
        kind: 'text',
        position: 0,
        includeInExport: true,
        createdAt: '2026-09-07T10:00:00.000Z',
        updatedAt: '2026-09-07T10:00:00.000Z',
        markdownFilename: 'text-1.md',
      },
    ];
    const native = fakeBridge();
    const load = native.bridge.loadContentItem!;
    let loads = 0;
    native.bridge.loadContentItem = vi.fn(async (input) => {
      if (++loads === 2) {
        context = structuredClone(context);
        context.snapshot.project.collections[0].overallContext = 'New saved text-only context.';
      }
      return load(input);
    });
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    const renderer = fakeRendering();
    const controller = engine(async () => context, native.bridge, renderer.rendering);
    expect(await controller.copyMarkdown(1)).toMatchObject({ ok: false, error: { code: 'content-changed' } });
    expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalled();
    expect((await controller.copyMarkdown(1)).ok).toBe(true);
    expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledWith(
      expect.stringContaining('New saved text-only context.'),
    );
    expect(renderer.stats.renderCount).toBe(0);
    expect(native.starts).toEqual([]);
  });

  test('direct Markdown copy keeps the clipboard unchanged when the final save check fails', async () => {
    const context = savedContext([screenshot(0)]);
    const getSavedContext = vi.fn().mockResolvedValue(context);
    getSavedContext
      .mockResolvedValueOnce(context)
      .mockRejectedValueOnce(
        new Error('Project details could not be saved. Prompt preparation was cancelled.'),
      );
    const native = fakeBridge();
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    const controller = engine(getSavedContext, native.bridge, fakeRendering().rendering);
    expect(await controller.copyMarkdown(1)).toMatchObject({
      ok: false,
      error: { code: 'save-failed' },
    });
    expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalled();
    expect((await controller.copyMarkdown(1)).ok).toBe(true);
    expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledOnce();
  });

  test('direct Markdown copy can be cancelled during the final saved-context check', async () => {
    const context = savedContext([screenshot(0)]);
    let entered!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const getSavedContext = vi
      .fn()
      .mockResolvedValueOnce(context)
      .mockImplementationOnce(async () => {
        entered();
        await pending;
        return context;
      });
    const native = fakeBridge();
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    const controller = engine(getSavedContext, native.bridge, fakeRendering().rendering);
    const copying = controller.copyMarkdown(1);
    await started;
    await controller.cancel();
    resume();
    expect(await copying).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalled();
  });

  test('direct Markdown fallback refreshes a changed card without copying or rendering', async () => {
    let context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    const renderer = fakeRendering();
    renderer.rendering.compose = vi.fn(async () => {
      throw new Error('Markdown fallback must not render an image');
    });
    const controller = engine(async () => context, native.bridge, renderer.rendering);

    expect((await controller.open()).ok).toBe(true);
    const selected = controller.getState().cards[0];
    context = savedContext([screenshot(1)]);
    expect(await controller.copyMarkdown(selected)).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
    expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalled();
    expect(native.starts).toEqual([]);
    expect(controller.getState().cards[0].pictureNumbers).toEqual([1]);
    expect(controller.getState().cards[0].planId).not.toBe(selected.planId);

    expect((await controller.copyMarkdown(controller.getState().cards[0])).ok).toBe(true);
    expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledWith(
      expect.stringContaining('Description 2'),
    );
    expect(renderer.rendering.compose).not.toHaveBeenCalled();
    expect(native.starts).toEqual([]);
  });

  test('direct Markdown fallback replaces a selected card that disappeared during replanning', async () => {
    let context = savedContext([screenshot(0), screenshot(1)]);
    const native = fakeBridge();
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    const controller = engine(
      async () => context,
      native.bridge,
      fakeRendering({ preflightSize: { width: 7000, height: 5000 } }).rendering,
    );

    expect((await controller.open()).ok).toBe(true);
    expect(controller.getState().cards).toHaveLength(2);
    const selected = controller.getState().cards[1];
    context = savedContext([screenshot(0)]);

    expect(await controller.copyMarkdown(selected)).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
    expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalled();
    expect(controller.getState().cards).toHaveLength(1);
    expect((await controller.copyMarkdown(controller.getState().cards[0])).ok).toBe(true);
    expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledTimes(1);
    expect(native.starts).toEqual([]);
  });

  test('saved grants do not imply copied state, and only the latest successful copy keeps that state', async () => {
    const native = fakeBridge();
    const controller = engine(
      async () => savedContext([screenshot(0), screenshot(1)]),
      native.bridge,
      fakeRendering({ preflightSize: { width: 7000, height: 5000 } }).rendering,
    );
    await controller.prepareFreshFiles();
    expect(controller.getState().cards).toHaveLength(2);
    expect(controller.getState().cards.map((card) => card.outcome)).toEqual([undefined, undefined]);
    expect(controller.getState().cards.every((card) => Boolean(card.artifactSessionId))).toBe(true);

    await controller.copyMarkdown(controller.getState().cards[0]);
    expect(controller.getState().cards[0]).toMatchObject({ state: 'copied', outcome: 'markdown' });
    expect(controller.getState().cards[0].estimatedBytes).toBeGreaterThan(0);
    await controller.copyMarkdown(controller.getState().cards[1]);
    expect(controller.getState().cards[0].outcome).toBeUndefined();
    expect(controller.getState().cards[1]).toMatchObject({ state: 'copied', outcome: 'markdown' });
    await controller.openFiles(controller.getState().cards[0]);
    expect(controller.getState().cards[0]).toMatchObject({ state: 'idle', opened: 'files' });
    expect(controller.getState().cards[1].outcome).toBe('markdown');
  });

  test('a confirmed file copy needs no recovery actions on first copy or reuse', async () => {
    const native = fakeBridge({ placed: { files: true, text: false, html: false, image: false } });
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    await controller.open();
    for (let i = 0; i < 2; i++) {
      expect((await controller.copyVariant(controller.getState().cards[0], 'files')).ok).toBe(true);
      expect(controller.getState().cards[0]).toMatchObject({ outcome: 'files', warning: undefined });
    }
    expect(native.starts).toHaveLength(1);
  });

  test('opening files and the folder preserves the current Last copied result', async () => {
    const native = fakeBridge();
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    expect((await controller.copyFresh(1)).ok).toBe(true);
    const copyResult = { state: 'copied', outcome: 'combined' };
    expect(controller.getState().cards[0]).toMatchObject(copyResult);

    const originalOpen = native.bridge.openPromptExportBundle;
    let failNextOpen = true;
    native.bridge.openPromptExportBundle = async (input) => {
      if (failNextOpen) {
        failNextOpen = false;
        return { ok: false, error: { code: 'io-failure', message: 'Open failed', retryable: true } };
      }
      return originalOpen(input);
    };
    expect(await controller.openFiles(controller.getState().cards[0])).toMatchObject({
      ok: false,
      error: { code: 'native-failure' },
    });
    expect(controller.getState().cards[0]).toMatchObject({
      state: 'error',
      outcome: 'combined',
    });

    expect((await controller.openFiles(controller.getState().cards[0])).ok).toBe(true);
    expect(controller.getState().cards[0]).toMatchObject({ ...copyResult, opened: 'files' });
    expect((await controller.openFolder()).ok).toBe(true);
    expect(controller.getState().cards[0]).toMatchObject({ ...copyResult, opened: 'folder' });

    expect((await controller.copyFresh(controller.getState().cards[0])).ok).toBe(true);
    expect(controller.getState().cards[0]).toMatchObject({ ...copyResult, opened: undefined });
    expect(native.copies).toHaveLength(2);
  });

  test('leaves image size unknown until a PNG estimate or encoded output is available', async () => {
    const native = fakeBridge();
    const renderer = fakeRendering();
    renderer.rendering.preflight = async () => ({ screenshotId: '', width: 100, height: 80 });
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);

    expect((await controller.open()).ok).toBe(true);
    expect(controller.getState().cards[0].estimatedBytes).toBeUndefined();
    expect((await controller.prepareFreshFiles()).ok).toBe(true);
    expect(controller.getState().cards[0].estimatedBytes).toBeGreaterThan(0);
  });

  test('a failed retry clears the old copied result while retaining saved files', async () => {
    const native = fakeBridge();
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    expect((await controller.copyFresh(1)).ok).toBe(true);
    native.bridge.copyPromptExportBundle = async () => ({
      ok: false,
      error: { code: 'io-failure', message: 'EACCES P:/private/export', retryable: true },
    });
    expect(await controller.copyFresh(controller.getState().cards[0])).toMatchObject({
      ok: false,
      error: {
        code: 'native-failure',
        message: expect.not.stringContaining('P:/private'),
        technicalDetails: 'EACCES P:/private/export',
      },
    });
    expect(controller.getState().cards[0]).toMatchObject({
      state: 'error',
      outcome: undefined,
      artifactSessionId: 'session-1',
    });
  });

  test.each(['copyMarkdown', 'copyImage', 'copyPaths', 'openFiles'] as const)(
    '%s fallback waits for a new choice when preparation changes bundle membership',
    async (action) => {
      let context = savedContext([screenshot(0)]);
      const native = fakeBridge();
      const controller = engine(async () => context, native.bridge, fakeRendering().rendering);

      expect((await controller.open()).ok).toBe(true);
      const selected = controller.getState().cards[0];
      context = savedContext([screenshot(1)]);
      expect(await controller[action](selected)).toMatchObject({
        ok: false,
        error: { code: 'content-changed' },
      });
      expect(native.finishes).toHaveLength(1);
      expect(native.copies).toEqual([]);
      expect(native.opens).toEqual([]);
      expect(controller.getState().cards[0].artifactSessionId).toBe('session-1');

      expect((await controller[action](controller.getState().cards[0])).ok).toBe(true);
      expect(native.starts).toHaveLength(1);
      if (action === 'openFiles') expect(native.opens).toHaveLength(2);
      else expect(native.copies).toHaveLength(1);
    },
  );

  test('prepares files on demand for path copying and serializes fallback clipboard actions', async () => {
    const native = fakeBridge();
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    await controller.open();
    const pending = controller.copyPaths(controller.getState().cards[0]);
    expect((await controller.copyImage(1)).ok).toBe(false);
    expect((await pending).ok).toBe(true);
    expect(native.copies).toEqual([{ sessionId: 'session-1', bundleNumber: 1, target: 'paths' }]);
    expect(controller.getState().cards[0]).toMatchObject({
      outcome: 'paths',
      filenames: ['Prompt-1.md', 'Prompt-1.png'],
    });
  });

  test('copies the terminal hand-off and its WSL variant through the main-owned grant', async () => {
    const native = fakeBridge();
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    await controller.open();
    expect((await controller.copyForTerminal(controller.getState().cards[0])).ok).toBe(true);
    expect((await controller.copyForTerminal(1, true)).ok).toBe(true);
    expect(native.copies).toEqual([
      { sessionId: 'session-1', bundleNumber: 1, target: 'terminal' },
      { sessionId: 'session-1', bundleNumber: 1, target: 'terminal-wsl' },
    ]);
    expect(controller.getState().cards[0]).toMatchObject({ outcome: 'terminal' });
  });

  test('reports a partial Windows clipboard write and points at the separate fallback', async () => {
    const native = fakeBridge({ placed: { text: true, html: true, image: false, files: false } });
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    const copy = await controller.copyFresh(1);
    expect(copy.ok).toBe(true);
    expect(controller.getState().cards[0]).toMatchObject({
      state: 'copied',
      outcome: 'markdown',
      warning: expect.stringMatching(/Image was not confirmed.*Copy image only or Open files/),
    });
    const image = await controller.copyImage(controller.getState().cards[0]);
    expect(image.ok).toBe(true);
    expect(controller.getState().cards[0]).toMatchObject({ outcome: 'image', warning: undefined });
  });

  test('repeated rich and Windows variant copies reuse the finalized bundle without rendering or writing again', async () => {
    const native = fakeBridge();
    const renderer = fakeRendering();
    const compose = vi.spyOn(renderer.rendering, 'compose');
    const preflight = vi.spyOn(renderer.rendering, 'preflight');
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    await controller.open();
    const first = await controller.copyFresh(controller.getState().cards[0]);
    const renderCount = compose.mock.calls.length;
    const preflightCount = preflight.mock.calls.length;
    const card = controller.getState().cards[0];
    const repeatPhases: string[] = [];
    const unsubscribe = controller.subscribe(() => {
      const phase = controller.getState().progress?.phase;
      if (phase) repeatPhases.push(phase);
    });
    const second = await controller.copyFresh(card);
    const variant = await controller.copyVariant(controller.getState().cards[0], 'files-rich');
    const shortcut = await controller.copyFresh(1);
    unsubscribe();

    expect(first).toMatchObject({ ok: true, sessionId: 'session-1' });
    expect(second).toMatchObject({ ok: true, sessionId: 'session-1' });
    expect(variant).toMatchObject({ ok: true, sessionId: 'session-1' });
    expect(shortcut).toMatchObject({ ok: true, sessionId: 'session-1' });
    expect(native.starts).toHaveLength(1);
    expect(native.writes).toHaveLength(1);
    expect(compose).toHaveBeenCalledTimes(renderCount);
    expect(preflight).toHaveBeenCalledTimes(preflightCount);
    expect(repeatPhases).toContain('copying');
    expect(repeatPhases).not.toContain('planning');
    expect(repeatPhases).not.toContain('rendering');
    expect(repeatPhases).not.toContain('writing');
    expect(repeatPhases).not.toContain('complete');
    expect(native.copies.map((copy) => copy.target)).toEqual(['rich', 'rich', 'files-rich', 'rich']);
    expect(controller.getState().cards[0]).toMatchObject({ state: 'copied', outcome: 'combined' });
    expect(controller.getState().progress).toBeUndefined();
  });

  test.each([
    { contentChanges: false, expectedSessions: 1 },
    { contentChanges: true, expectedSessions: 2 },
  ])(
    'Markdown-only copy before any export does not orphan the bundle cache (content changes: $contentChanges)',
    async ({ contentChanges, expectedSessions }) => {
      const native = fakeBridge();
      native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
      const load = native.bridge.loadScreenshotContent;
      let pixels = PNG;
      native.bridge.loadScreenshotContent = async (input) => {
        const result = await load(input);
        return { ...result, image: { ...result.image, dataUrl: pixels } };
      };
      const start = vi.spyOn(native.bridge, 'startPromptExport');
      const write = vi.spyOn(native.bridge, 'writePromptExportBundle');
      const controller = engine(
        async () => savedContext([screenshot(0)]),
        native.bridge,
        fakeRendering({ reflectSourceImage: true }).rendering,
      );
      await controller.open();
      // Dialog actions identify a card by plan and bundle; they need not carry the
      // artifact session id that was attached to the card after an export.
      const request = () => ({ ...controller.getState().cards[0], artifactSessionId: undefined });

      expect((await controller.copyMarkdown(request())).ok).toBe(true);
      expect(start).not.toHaveBeenCalled();
      expect(await controller.copyVariant(request(), 'files')).toMatchObject({
        ok: true,
        sessionId: 'session-1',
      });
      if (contentChanges) {
        pixels = 'data:image/png;base64,REVG';
        // Stale files are refused rather than silently reused...
        expect(await controller.copyImage(request())).toMatchObject({
          ok: false,
          error: { code: 'content-changed' },
        });
        // ...and the next Copy files rebuilds the bundle from the new content.
        expect(await controller.copyVariant(request(), 'files')).toMatchObject({
          ok: true,
          sessionId: 'session-2',
        });
      }
      expect((await controller.copyImage(request())).ok).toBe(true);
      expect((await controller.openFolder()).ok).toBe(true);

      if (contentChanges) {
        expect(start).toHaveBeenCalledTimes(2);
        expect(write).toHaveBeenCalledTimes(2);
        expect(native.writes.map((entry) => entry.pngDataUrl)).toEqual([PNG, pixels]);
      } else {
        expect(start.mock.calls.length).toBeLessThanOrEqual(1);
        expect(write.mock.calls.length).toBeLessThanOrEqual(1);
      }
      expect(native.starts).toHaveLength(expectedSessions);
      expect(native.copies.at(-1)).toMatchObject({
        sessionId: `session-${expectedSessions}`,
        target: 'image',
      });
      expect(native.opens.at(-1)?.sessionId).toBe(`session-${expectedSessions}`);
    },
  );

  test('rebuilds copied files when external screenshot pixels change at the same dimensions', async () => {
    const native = fakeBridge();
    const load = native.bridge.loadScreenshotContent;
    let pixels = PNG;
    native.bridge.loadScreenshotContent = async (input) => {
      const result = await load(input);
      return { ...result, image: { ...result.image, dataUrl: pixels } };
    };
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering({ reflectSourceImage: true }).rendering,
    );

    expect(await controller.copyFresh(1)).toMatchObject({ ok: true, sessionId: 'session-1' });
    expect(await controller.copyFresh(1)).toMatchObject({ ok: true, sessionId: 'session-1' });
    pixels = 'data:image/png;base64,REVG';
    expect(await controller.copyFresh(1)).toMatchObject({ ok: true, sessionId: 'session-2' });
    expect(native.writes.map((write) => write.pngDataUrl)).toEqual([PNG, pixels]);
    expect(native.copies.map((copy) => copy.sessionId)).toEqual(['session-1', 'session-1', 'session-2']);
  });

  test('reopening unchanged sharing cards reuses the finalized files after a clipboard failure', async () => {
    const native = fakeBridge({ failContextCopy: true });
    const renderer = fakeRendering();
    const preflight = vi.spyOn(renderer.rendering, 'preflight');
    const compose = vi.spyOn(renderer.rendering, 'compose');
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    await controller.open();
    expect(await controller.copyVariant(controller.getState().cards[0], 'files')).toMatchObject({
      ok: false,
    });
    expect(controller.getState().error).toBeDefined();
    expect(native.starts).toHaveLength(1);
    const preflightCount = preflight.mock.calls.length;
    const composeCount = compose.mock.calls.length;
    controller.close();
    const observed: Array<{ isOpen: boolean; phase: string | undefined }> = [];
    const unsubscribe = controller.subscribe(() => {
      const state = controller.getState();
      observed.push({ isOpen: state.isOpen, phase: state.progress?.phase });
    });
    await controller.open();
    unsubscribe();
    const reopened = controller.getState().cards[0];
    expect(reopened.artifactSessionId).toBe('session-1');
    expect(controller.getState().error).toBeUndefined();
    expect(observed.find((state) => state.isOpen)?.phase).toBe('checking');
    expect(observed.filter((state) => state.isOpen).map((state) => state.phase)).not.toContain('planning');
    expect(preflight).toHaveBeenCalledTimes(preflightCount);
    expect(compose).toHaveBeenCalledTimes(composeCount);
    expect(controller.getState().progress).toBeUndefined();
    expect(await controller.copyVariant(reopened, 'files')).toMatchObject({
      ok: false,
    });
    expect(native.starts).toHaveLength(1);
    expect(native.writes).toHaveLength(1);
    expect(native.copies).toHaveLength(2);
  });

  test('a successful copy reopens directly in checking without flashing its previous progress', async () => {
    const native = fakeBridge();
    const renderer = fakeRendering();
    const preflight = vi.spyOn(renderer.rendering, 'preflight');
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    expect((await controller.copyFresh(1)).ok).toBe(true);
    const preflightCount = preflight.mock.calls.length;
    controller.close();
    const phases: Array<string | undefined> = [];
    const unsubscribe = controller.subscribe(() => phases.push(controller.getState().progress?.phase));

    expect((await controller.open()).ok).toBe(true);
    unsubscribe();
    expect(phases[0]).toBe('checking');
    expect(phases).not.toContain('complete');
    expect(phases).not.toContain('planning');
    expect(preflight).toHaveBeenCalledTimes(preflightCount);
    expect(controller.getState().cards[0].artifactSessionId).toBe('session-1');
    expect(native.starts).toHaveLength(1);
  });

  test('reopening after source changes fully replans and clears the old grants', async () => {
    let revision = 'first';
    const native = fakeBridge({ revisionForLoad: () => revision });
    const renderer = fakeRendering();
    const preflight = vi.spyOn(renderer.rendering, 'preflight');
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    expect((await controller.copyFresh(1)).ok).toBe(true);
    const preflightCount = preflight.mock.calls.length;
    revision = 'changed';
    controller.close();

    expect((await controller.open()).ok).toBe(true);
    expect(preflight).toHaveBeenCalledTimes(preflightCount + 1);
    expect(controller.getState().cards[0].artifactSessionId).toBeUndefined();
    expect(native.starts).toHaveLength(1);
  });

  test('reopening another project with identical screenshot input does not reuse old grants', async () => {
    let context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const renderer = fakeRendering();
    const preflight = vi.spyOn(renderer.rendering, 'preflight');
    const controller = engine(async () => context, native.bridge, renderer.rendering);
    expect((await controller.copyFresh(1)).ok).toBe(true);
    const preflightCount = preflight.mock.calls.length;
    context = structuredClone(context);
    context.snapshot.projectPath = 'P:/different-project';
    context.snapshot.project.id = 'different-project';
    controller.close();

    expect((await controller.open()).ok).toBe(true);
    expect(preflight).toHaveBeenCalledTimes(preflightCount + 1);
    expect(controller.getState().cards[0].artifactSessionId).toBeUndefined();
    expect(native.starts).toHaveLength(1);
  });

  test('failed reopening hides saved cards until the new project can be validated', async () => {
    let context = savedContext([screenshot(0)]);
    let saveFails = false;
    const native = fakeBridge();
    const controller = engine(
      async () => {
        if (saveFails) throw new Error('Project save failed');
        return context;
      },
      native.bridge,
      fakeRendering().rendering,
    );
    expect((await controller.copyFresh(1)).ok).toBe(true);
    controller.close();

    context = savedContext([screenshot(1)]);
    context.snapshot.projectPath = 'P:/another-project';
    context.snapshot.project.id = 'another-project';
    saveFails = true;
    expect(await controller.open()).toMatchObject({ ok: false, error: { code: 'save-failed' } });
    expect(controller.getState().cards).toEqual([]);
    expect(native.copies).toHaveLength(1);

    saveFails = false;
    expect((await controller.open()).ok).toBe(true);
    expect(controller.getState().cards).toHaveLength(1);
    expect(controller.getState().cards[0].artifactSessionId).toBeUndefined();
    expect((await controller.copyFresh(controller.getState().cards[0])).ok).toBe(true);
    expect(native.copies.at(-1)).toEqual({ sessionId: 'session-2', bundleNumber: 1, target: 'rich' });
  });

  test('cancelling saved-bundle validation keeps the finalized cards', async () => {
    let release!: () => void;
    let pause = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const native = fakeBridge();
    const controller = engine(
      async () => {
        if (pause) await gate;
        return savedContext([screenshot(0)]);
      },
      native.bridge,
      fakeRendering().rendering,
    );
    expect((await controller.copyFresh(1)).ok).toBe(true);
    const card = controller.getState().cards[0];
    controller.close();
    pause = true;
    const opening = controller.open();
    expect(controller.getState().progress?.phase).toBe('checking');
    expect((await controller.cancel()).ok).toBe(true);
    release();

    expect(await opening).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(controller.getState().cards[0]).toEqual(card);
    expect(native.starts).toHaveLength(1);
  });

  test('a changed source creates a new bundle before another primary copy', async () => {
    let revision = 'first';
    const native = fakeBridge({ revisionForLoad: () => revision });
    const renderer = fakeRendering();
    const preflight = vi.spyOn(renderer.rendering, 'preflight');
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    expect((await controller.copyFresh(1)).ok).toBe(true);
    const preflightCount = preflight.mock.calls.length;
    revision = 'second';

    expect(await controller.copyFresh(controller.getState().cards[0])).toMatchObject({
      ok: true,
      sessionId: 'session-2',
    });
    expect(native.starts).toHaveLength(2);
    expect(native.writes).toHaveLength(2);
    expect(preflight).toHaveBeenCalledTimes(preflightCount + 1);
    expect(native.copies.map((copy) => copy.sessionId)).toEqual(['session-1', 'session-2']);
  });

  test('a second click during a reused copy reports busy without changing the active card', async () => {
    const native = fakeBridge();
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    expect((await controller.copyFresh(1)).ok).toBe(true);
    const copy = native.bridge.copyPromptExportBundle;
    let entered!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    native.bridge.copyPromptExportBundle = async (input) => {
      entered();
      await gate;
      return copy(input);
    };

    const pending = controller.copyFresh(controller.getState().cards[0]);
    await started;
    const busy = await controller.copyFresh(controller.getState().cards[0]);
    expect(busy).toMatchObject({ ok: false, error: { code: 'busy' } });
    expect(controller.getState().cards[0].state).toBe('copying');
    expect(controller.getState().progress).toMatchObject({ phase: 'copying' });
    resume();
    expect(await pending).toMatchObject({ ok: true, sessionId: 'session-1' });
    expect(controller.getState().cards[0].state).toBe('copied');
  });

  test('an older card cannot copy a retained bundle after a newer session is finalized', async () => {
    const native = fakeBridge();
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    expect((await controller.copyFresh(1)).ok).toBe(true);
    const oldCard = controller.getState().cards[0];
    expect((await controller.prepareFreshFiles()).ok).toBe(true);

    expect(await controller.copyFresh(oldCard)).toMatchObject({
      ok: false,
      error: { code: 'invalid-bundle' },
    });
    expect(native.copies).toHaveLength(1);
    expect(native.starts).toHaveLength(2);
  });

  test.each([
    {
      name: 'image-only Windows retention',
      placed: { text: false, html: false, image: true, files: false },
      state: 'copied',
      outcome: 'image',
      warning: /Markdown was not confirmed.*Copy Markdown only or Open files/,
    },
    {
      name: 'an unverified clipboard read-back',
      placed: { text: false, html: false, image: false, files: false },
      state: 'idle',
      outcome: undefined,
      warning: /Markdown and image were not confirmed.*Copy Markdown only, Copy image only, or Open files/,
    },
  ])('reports $name without claiming Markdown + image', async ({ placed, state, outcome, warning }) => {
    const native = fakeBridge({ placed });
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    const copy = await controller.copyFresh(1);
    expect(copy.ok).toBe(true);
    expect(controller.getState().cards[0].outcome).toBe(outcome);
    expect(controller.getState().cards[0]).toMatchObject({
      state,
      warning: expect.stringMatching(warning),
    });
  });

  test('exposes same-session fallbacks when combined clipboard copy fails', async () => {
    const native = fakeBridge({ failContextCopy: true });
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);

    const copy = await controller.copyFresh(1);
    const card = controller.getState().cards[0];
    const markdown = await controller.copyMarkdown(card);

    expect(copy).toMatchObject({
      ok: false,
      error: { nativeCode: 'clipboard-limit', fallbackAvailable: true },
    });
    expect(markdown).toEqual({ ok: true, sessionId: 'session-1', bundleNumber: 1 });
    expect(native.copies).toEqual([
      { sessionId: 'session-1', bundleNumber: 1, target: 'rich' },
      { sessionId: 'session-1', bundleNumber: 1, target: 'markdown' },
    ]);
    expect(card.state).toBe('error');
    expect(card.artifactSessionId).toBe('session-1');
    expect(controller.getState().error).toBeUndefined();
    expect(controller.getState().cards[0]).toMatchObject({ outcome: 'markdown', error: undefined });
  });

  test('requires fresh files before copying a fallback after source revisions change', async () => {
    let revision = 'first';
    const native = fakeBridge({ revisionForLoad: () => revision });
    const renderer = fakeRendering();
    const preflight = vi.spyOn(renderer.rendering, 'preflight');
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    await controller.prepareFreshFiles();
    const card = controller.getState().cards[0];
    const preflightCount = preflight.mock.calls.length;
    const repeatProgress: string[] = [];
    const unsubscribe = controller.subscribe(() => {
      const progress = controller.getState().progress;
      if (progress) repeatProgress.push(`${progress.phase}:${progress.message ?? ''}`);
    });
    revision = 'external-edit';
    const result = await controller.copyMarkdown(card);
    unsubscribe();
    expect(result).toMatchObject({ ok: false, error: { code: 'content-changed' } });
    expect(native.copies).toEqual([]);
    expect(preflight).toHaveBeenCalledTimes(preflightCount);
    expect(repeatProgress).toContain('copying:Copying markdown');
    expect(repeatProgress).not.toContain('planning:');
  });

  describe.each([
    { name: 'project path', path: 'P:/different-project', id: 'project' },
    { name: 'project ID', path: 'P:/opaque-project-grant', id: 'different-project' },
    { name: 'project path and ID', path: 'P:/different-project', id: 'different-project' },
  ])('retained artifact ownership: changed $name', ({ path, id }) => {
    test.each(['openFolder', 'copyMarkdown', 'copyImage', 'copyPaths', 'openFiles', 'loadPreview'] as const)(
      'rejects %s for an identical collection in another project without generating replacement files',
      async (action) => {
        let context = savedContext([screenshot(0)]);
        const native = fakeBridge();
        const read = vi.spyOn(native.bridge, 'readPromptExportBundle');
        native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
        const controller = engine(async () => context, native.bridge, fakeRendering().rendering);
        expect((await controller.prepareFreshFiles()).ok).toBe(true);
        const card = controller.getState().cards[0];
        context = structuredClone(context);
        context.snapshot.projectPath = path;
        context.snapshot.project.id = id;
        // Opening another collection rebuilds cards, but retains the previous export folder.
        if (action === 'openFolder') await controller.open();

        const result =
          action === 'openFolder' ? await controller.openFolder() : await controller[action](card);

        expect(result).toMatchObject({
          ok: false,
          error: { code: 'content-changed', fallbackAvailable: false },
        });
        expect(native.copies).toEqual([]);
        expect(native.opens).toEqual([]);
        expect(read).not.toHaveBeenCalled();
        expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalled();
        expect(native.starts).toHaveLength(1);
        expect(controller.getState().preview).toBeUndefined();
      },
    );
  });

  test('rejects numeric fallback selections after switching to an identical project', async () => {
    let context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering);
    await controller.prepareFreshFiles();
    context = structuredClone(context);
    context.snapshot.projectPath = 'P:/different-project';
    context.snapshot.project.id = 'different-project';

    expect(await controller.copyMarkdown(1)).toMatchObject({ ok: false, error: { code: 'content-changed' } });
    expect(native.copies).toEqual([]);
    expect(native.starts).toHaveLength(1);
  });

  test('does not open the Markdown file if the project switches while its PNG is opening', async () => {
    let context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering);
    await controller.prepareFreshFiles();
    const open = native.bridge.openPromptExportBundle;
    native.bridge.openPromptExportBundle = async (input) => {
      const result = await open(input);
      context = structuredClone(context);
      context.snapshot.projectPath = 'P:/different-project';
      return result;
    };

    expect(await controller.openFiles(controller.getState().cards[0])).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
    expect(native.opens).toEqual([{ sessionId: 'session-1', bundleNumber: 1, target: 'png' }]);
    expect(native.starts).toHaveLength(1);
  });

  test('rechecks project ownership after asynchronous metadata validation', async () => {
    let context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering);
    await controller.prepareFreshFiles();
    const load = native.bridge.loadScreenshotContent;
    native.bridge.loadScreenshotContent = async (input) => {
      const result = await load(input);
      context = structuredClone(context);
      context.snapshot.projectPath = 'P:/different-project';
      return result;
    };

    expect(await controller.copyImage(controller.getState().cards[0])).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
    expect(native.copies).toEqual([]);
    expect(native.starts).toHaveLength(1);
  });

  test('rejects an old preview grant after the dialog plans an identical collection in another project', async () => {
    let context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const read = vi.spyOn(native.bridge, 'readPromptExportBundle');
    const renderer = fakeRendering();
    const controller = engine(async () => context, native.bridge, renderer.rendering);
    await controller.prepareFreshFiles();
    const card = controller.getState().cards[0];
    context = structuredClone(context);
    context.snapshot.projectPath = 'P:/different-project';
    await controller.open();
    const composeCount = renderer.stats.composeCount;

    expect(await controller.loadPreview(card)).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
    expect(read).not.toHaveBeenCalled();
    expect(renderer.stats.composeCount).toBe(composeCount);
    expect(controller.getState().preview).toBeUndefined();
  });

  test('does not publish a preview if the project switches while the artifact is read', async () => {
    let context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering);
    await controller.prepareFreshFiles();
    const read = native.bridge.readPromptExportBundle;
    native.bridge.readPromptExportBundle = async (input) => {
      const result = await read(input);
      context = structuredClone(context);
      context.snapshot.project.id = 'different-project';
      return result;
    };

    expect(await controller.loadPreview(controller.getState().cards[0])).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
    expect(controller.getState().preview).toBeUndefined();
  });

  test('keeps the latest preview when an older ownership check resolves later', async () => {
    const context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const getSavedContext = vi.fn(async () => context);
    const controller = engine(getSavedContext, native.bridge, fakeRendering().rendering);
    await controller.prepareFreshFiles();
    const card = controller.getState().cards[0];
    let release!: (context: SavedPromptExportContext) => void;
    getSavedContext.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = controller.loadPreview(card);
    expect((await controller.loadPreview(card)).ok).toBe(true);
    const preview = controller.getState().preview;
    release(context);

    expect(await first).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(controller.getState().preview).toBe(preview);
    expect(controller.getState().error).toBeUndefined();
  });

  test('does not open a second file after cancellation during the first native open', async () => {
    const native = fakeBridge();
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
    await controller.prepareFreshFiles();
    let finishOpen!: () => void;
    let firstOpened!: () => void;
    const opened = new Promise<void>((resolve) => {
      firstOpened = resolve;
    });
    const pendingOpen = new Promise<void>((resolve) => {
      finishOpen = resolve;
    });
    native.bridge.openPromptExportBundle = vi.fn(async () => {
      firstOpened();
      await pendingOpen;
      return ok(undefined);
    });
    const result = controller.openFiles(controller.getState().cards[0]);
    await opened;
    await controller.cancel();
    finishOpen();
    expect((await result).ok).toBe(false);
    expect(native.bridge.openPromptExportBundle).toHaveBeenCalledTimes(1);
  });

  test.each(['open', 'prepareFreshFiles', 'copyMarkdown'] as const)(
    'plans a fresh collection only once without encoded overflow for %s',
    async (action) => {
      const screenshots = Array.from({ length: 100 }, (_, i) => screenshot(i));
      const native = fakeBridge();
      native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
      const controller = engine(
        async () => savedContext(screenshots),
        native.bridge,
        fakeRendering().rendering,
      );
      const planner = vi.spyOn(promptBundles, 'planPromptBundles');
      try {
        const result = await (action === 'copyMarkdown' ? controller.copyMarkdown(1) : controller[action]());
        expect(result.ok).toBe(true);
        if (action === 'copyMarkdown') {
          expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledOnce();
          expect(native.starts).toHaveLength(0);
        }
        expect(planner).toHaveBeenCalledTimes(1);
      } finally {
        planner.mockRestore();
      }
    },
  );

  test('does not copy freshly planned Markdown if a screenshot changes before validation', async () => {
    const native = fakeBridge({ revisionForLoad: (_id, count) => (count === 1 ? 'one' : 'two') });
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    const result = await controller.copyMarkdown(1);
    expect(result).toMatchObject({ ok: false, error: { code: 'content-changed' } });
    expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalled();
  });

  test.each(['markdown', 'image'] as const)(
    'prepares the selected format from the first dropdown copy: %s',
    async (target) => {
      const native = fakeBridge();
      const renderer = fakeRendering();
      const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);
      await controller.open();
      const card = controller.getState().cards[0];
      const result = await (target === 'markdown'
        ? controller.copyMarkdown(card)
        : controller.copyImage(card));
      expect(result.ok).toBe(true);
      expect(native.copies).toEqual([{ sessionId: 'session-1', bundleNumber: 1, target }]);
      expect(controller.getState().cards[0].state).toBe('copied');
    },
  );

  test('loads one committed full preview and clears it without closing the dialog', async () => {
    const native = fakeBridge();
    const read = vi.spyOn(native.bridge, 'readPromptExportBundle');
    const renderer = fakeRendering();
    const controller = engine(
      async () => savedContext([screenshot(0), screenshot(1)]),
      native.bridge,
      renderer.rendering,
    );
    await controller.open();
    await controller.prepareFreshFiles();
    const card = controller.getState().cards[0];

    await controller.loadPreview(card);

    expect(read).toHaveBeenCalledOnce();
    expect(controller.getState().preview).toMatchObject({ bundleNumber: 1, dataUrl: PNG });
    controller.clearPreview();
    expect(controller.getState().preview).toBeUndefined();
    expect(controller.getState().isOpen).toBe(true);
  });

  test('does not reuse an older committed preview after the dialog creates a new plan', async () => {
    const native = fakeBridge();
    const read = vi.spyOn(native.bridge, 'readPromptExportBundle');
    const renderer = fakeRendering();
    let context = savedContext([screenshot(0)]);
    const controller = engine(async () => context, native.bridge, renderer.rendering);
    await controller.prepareFreshFiles();
    context = savedContext([screenshot(0), screenshot(1)]);
    await controller.open();
    const freshPlanCard = controller.getState().cards[0];

    await controller.loadPreview(freshPlanCard);

    expect(freshPlanCard.artifactSessionId).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(controller.getState().preview).toMatchObject({ bundleNumber: 1, dataUrl: PNG });
  });

  test.each([
    { name: 'empty', screenshots: [] },
    { name: 'fully excluded', screenshots: [screenshot(0, false), screenshot(1, false)] },
  ])('does not start a native export for an $name collection', async ({ screenshots }) => {
    const native = fakeBridge();
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext(screenshots), native.bridge, renderer.rendering);

    const result = await controller.prepareFreshFiles();

    expect(result).toMatchObject({ ok: false, error: { code: 'no-content' } });
    expect(native.starts).toHaveLength(0);
    expect(native.writes).toHaveLength(0);
    expect(renderer.stats.renderCount).toBe(0);
  });

  test('stops after a save failure instead of exporting stale state', async () => {
    const native = fakeBridge();
    const renderer = fakeRendering();
    const controller = engine(
      async () => {
        throw new Error('CAS conflict');
      },
      native.bridge,
      renderer.rendering,
    );

    const result = await controller.copyFresh(1);

    expect(result).toMatchObject({ ok: false, error: { code: 'save-failed' } });
    expect(native.starts).toHaveLength(0);
    expect(native.copies).toHaveLength(0);
  });

  test.each([
    'Save the current drawing or text before preparing the prompt.',
    'Reload and review the pending workspace change before preparing prompt bundles.',
    'Current screenshot edits could not be saved.',
    'Project details could not be saved. Prompt preparation was cancelled.',
    'The workspace changed while prompt bundles were being prepared. Reload and review it, then try again.',
    'Open a project before preparing prompt bundles.',
    'The selected collection is no longer available.',
  ])('preserves saved-context recovery guidance: %s', async (message) => {
    const native = fakeBridge();
    const controller = engine(
      async () => {
        throw new Error(message);
      },
      native.bridge,
      fakeRendering().rendering,
    );
    expect(await controller.prepareFreshFiles()).toMatchObject({
      ok: false,
      error: { code: 'save-failed', message },
    });
    expect(native.starts).toHaveLength(0);
  });

  test('hides an unknown saved-context path while retaining it in technical details', async () => {
    const native = fakeBridge();
    const controller = engine(
      async () => {
        throw new Error('EACCES P:/private/project.json');
      },
      native.bridge,
      fakeRendering().rendering,
    );
    expect(await controller.prepareFreshFiles()).toMatchObject({
      ok: false,
      error: {
        code: 'save-failed',
        message: 'Latest changes could not be saved. Check the project folder and try again.',
        technicalDetails: 'EACCES P:/private/project.json',
      },
    });
    expect(native.starts).toHaveLength(0);
  });

  test('exports an all-text collection as Markdown only without a fake image', async () => {
    const context = savedContext([]);
    (context.snapshot.project as ProjectData & { contentItems: unknown[] }).contentItems = [
      {
        id: 'text-1',
        collectionId: 'collection',
        kind: 'text',
        position: 0,
        includeInExport: true,
        createdAt: '2026-09-07T10:00:00.000Z',
        updatedAt: '2026-09-07T10:00:00.000Z',
        markdownFilename: 'text-1.md',
      },
    ];
    const native = fakeBridge();
    const renderer = fakeRendering();
    const controller = engine(async () => context, native.bridge, renderer.rendering);

    const result = await controller.copyFresh(1);

    expect(result.ok).toBe(true);
    expect(native.starts[0].bundles).toEqual([{ bundleNumber: 1, hasImage: false, width: 0, height: 0 }]);
    expect(native.writes[0]).toMatchObject({
      pngDataUrl: undefined,
      markdown: expect.stringContaining('Text body for text-1.'),
    });
    expect(renderer.stats.renderCount).toBe(0);
    expect(native.copies).toEqual([{ sessionId: 'session-1', bundleNumber: 1, target: 'rich' }]);
    expect(controller.getState().cards[0]).toMatchObject({ state: 'copied', outcome: 'markdown' });
    expect(controller.getState().cards[0].estimatedBytes).toBeGreaterThan(0);
    expect((await controller.openFiles(1)).ok).toBe(true);
    expect(native.opens).toEqual([{ sessionId: 'session-1', bundleNumber: 1, target: 'markdown' }]);
    expect((await controller.loadPreview(1)).ok).toBe(false);
  });

  test('prepares and opens files on the first request without changing the clipboard', async () => {
    const native = fakeBridge();
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );

    const result = await controller.openFiles({
      planId: 'planned-card',
      bundleNumber: 1,
    });

    expect(result).toMatchObject({ ok: true, sessionId: 'session-1', bundleNumber: 1 });
    expect(native.starts).toHaveLength(1);
    expect(native.copies).toEqual([]);
    expect(native.opens).toEqual([
      { sessionId: 'session-1', bundleNumber: 1, target: 'png' },
      { sessionId: 'session-1', bundleNumber: 1, target: 'markdown' },
    ]);
  });

  test('prepares and opens the export folder on the first request without copying', async () => {
    const native = fakeBridge();
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );

    const result = await controller.openFolder();

    expect(result).toMatchObject({ ok: true, sessionId: 'session-1', bundleNumber: 1 });
    expect(native.starts).toHaveLength(1);
    expect(native.copies).toEqual([]);
    expect(native.opens).toEqual([{ sessionId: 'session-1', bundleNumber: 1, target: 'folder' }]);
  });

  test('reports the exact finalized bundles that contain PNG artifacts for hosted review', async () => {
    const visualNative = fakeBridge();
    const visualController = engine(
      async () => savedContext([screenshot(0)]),
      visualNative.bridge,
      fakeRendering().rendering,
    );
    await expect(visualController.prepareHostedShare()).resolves.toMatchObject({
      ok: true,
      value: { bundleNumbers: [1], imageBundleNumbers: [1] },
    });

    const textContext = savedContext([]);
    (textContext.snapshot.project as ProjectData & { contentItems: unknown[] }).contentItems = [
      {
        id: 'text-1',
        collectionId: 'collection',
        kind: 'text',
        position: 0,
        includeInExport: true,
        createdAt: '2026-09-07T10:00:00.000Z',
        updatedAt: '2026-09-07T10:00:00.000Z',
        markdownFilename: 'text-1.md',
      },
    ];
    const textNative = fakeBridge();
    const textController = engine(async () => textContext, textNative.bridge, fakeRendering().rendering);
    await expect(textController.prepareHostedShare()).resolves.toMatchObject({
      ok: true,
      value: { bundleNumbers: [1], imageBundleNumbers: [] },
    });
  });

  test('reuses a complete current export for hosted review after checking saved content and every file', async () => {
    const native = fakeBridge();
    const read = vi.spyOn(native.bridge, 'readPromptExportBundle');
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    expect((await controller.prepareFreshFiles()).ok).toBe(true);

    expect(await controller.prepareHostedShare()).toMatchObject({
      ok: true,
      value: { sessionId: 'session-1', bundleNumbers: [1], imageBundleNumbers: [1] },
    });
    expect(native.starts).toHaveLength(1);
    expect(read).toHaveBeenCalledWith({ sessionId: 'session-1', bundleNumber: 1 });
    expect(native.copies).toEqual([]);
  });

  test('rebuilds hosted files when external screenshot pixels change at the same dimensions', async () => {
    const native = fakeBridge();
    const load = native.bridge.loadScreenshotContent;
    let pixels = PNG;
    native.bridge.loadScreenshotContent = async (input) => {
      const result = await load(input);
      return { ...result, image: { ...result.image, dataUrl: pixels } };
    };
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering({ reflectSourceImage: true }).rendering,
    );

    expect(await controller.prepareHostedShare()).toMatchObject({
      ok: true,
      value: { sessionId: 'session-1' },
    });
    expect(await controller.prepareHostedShare()).toMatchObject({
      ok: true,
      value: { sessionId: 'session-1' },
    });
    pixels = 'data:image/png;base64,REVG';
    expect(await controller.prepareHostedShare()).toMatchObject({
      ok: true,
      value: { sessionId: 'session-2' },
    });
    expect(native.writes.map((write) => write.pngDataUrl)).toEqual([PNG, pixels]);
  });

  test('refreshes hosted files after source content or project changes', async () => {
    let context = savedContext([screenshot(0)]);
    let revision = 'original';
    const native = fakeBridge({ revisionForLoad: () => revision });
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering);
    await controller.prepareFreshFiles();
    revision = 'edited';
    expect(await controller.prepareHostedShare()).toMatchObject({
      ok: true,
      value: { sessionId: 'session-2' },
    });
    context = structuredClone(context);
    context.snapshot.project.id = 'new-project';
    expect(await controller.prepareHostedShare()).toMatchObject({
      ok: true,
      value: { sessionId: 'session-3' },
    });
    expect(native.starts).toHaveLength(3);
  });

  test('refreshes hosted files when a saved artifact is unreadable', async () => {
    const native = fakeBridge();
    const originalRead = native.bridge.readPromptExportBundle;
    native.bridge.readPromptExportBundle = vi.fn<typeof originalRead>(async (input) =>
      input.sessionId === 'session-1'
        ? { ok: false, error: { code: 'bundle-not-found', message: 'Missing', retryable: true } }
        : originalRead(input),
    );
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    await controller.prepareFreshFiles();
    expect(await controller.prepareHostedShare()).toMatchObject({
      ok: true,
      value: { sessionId: 'session-2' },
    });
    expect(native.starts).toHaveLength(2);
  });

  test('does not reuse hosted files if the project switches while a grant is read', async () => {
    let context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const originalRead = native.bridge.readPromptExportBundle;
    native.bridge.readPromptExportBundle = async (input) => {
      const result = await originalRead(input);
      context = structuredClone(context);
      context.snapshot.projectPath = 'P:/new-project';
      return result;
    };
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering);
    await controller.prepareFreshFiles();
    expect(await controller.prepareHostedShare()).toMatchObject({
      ok: true,
      value: { sessionId: 'session-2' },
    });
    expect(native.starts[1].projectPath).toBe('P:/new-project');
  });

  test('refreshes an incomplete hosted artifact instead of sharing its partial grants', async () => {
    const native = fakeBridge();
    const originalFinish = native.bridge.finishPromptExport;
    native.bridge.finishPromptExport = async (input) => {
      const result = await originalFinish(input);
      return result.ok && input.sessionId === 'session-1'
        ? { ok: true, value: { ...result.value, bundles: result.value.bundles.slice(0, 1) } }
        : result;
    };
    const controller = engine(
      async () => savedContext([screenshot(0), screenshot(1)]),
      native.bridge,
      fakeRendering({ preflightSize: { width: 7000, height: 5000 } }).rendering,
    );
    await controller.prepareFreshFiles();
    expect(controller.getState().cards).toHaveLength(2);
    expect(await controller.prepareHostedShare()).toMatchObject({
      ok: true,
      value: { sessionId: 'session-2', bundleNumbers: [1, 2] },
    });
    expect(native.starts).toHaveLength(2);
  });

  test('a cancelled hosted reuse check does not create another export', async () => {
    const native = fakeBridge();
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    await controller.prepareFreshFiles();
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (entered = resolve));
    const originalRead = native.bridge.readPromptExportBundle;
    native.bridge.readPromptExportBundle = async (input) => {
      entered();
      await waiting;
      return originalRead(input);
    };
    const pending = controller.prepareHostedShare();
    await started;
    await controller.cancel();
    release();
    expect(await pending).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(native.starts).toHaveLength(1);
  });

  test('counts excluded text and pictures together in the collection total', async () => {
    const context = savedContext([screenshot(0), screenshot(1, false)]);
    const native = fakeBridge();
    const { item } = await native.bridge.loadContentItem!({
      projectPath: context.snapshot.projectPath,
      itemId: 'text-1',
    });
    if (item.kind !== 'text') throw new Error('Expected a text fixture.');
    context.snapshot.project.schemaVersion = 4;
    context.snapshot.project.contentItems = [{ ...item, position: 2, includeInExport: false }];
    const controller = engine(async () => context, native.bridge, fakeRendering().rendering);
    expect((await controller.open()).ok).toBe(true);
    expect(controller.getState().cards).toMatchObject([
      { pictureNumbers: [1], textCount: 0, excludedCount: 2 },
    ]);
  });

  test('uses final drawing PNG dimensions without screenshot annotation padding', async () => {
    const context = savedContext([]);
    const native = fakeBridge();
    const loaded = await native.bridge.loadContentItem!({
      projectPath: context.snapshot.projectPath,
      itemId: 'drawing-1',
    });
    context.snapshot.project.schemaVersion = 4;
    if (loaded.item.kind !== 'drawing') throw new Error('Expected a drawing fixture.');
    context.snapshot.project.contentItems = [
      { ...loaded.item, description: '    Queue before workers.\r\n\r\nKeep ordering.' },
    ];
    const renderer = fakeRendering({ preflightSize: { width: 180, height: 160 } });
    const preflight = vi.spyOn(renderer.rendering, 'preflight');
    const controller = engine(async () => context, native.bridge, renderer.rendering);
    expect((await controller.copyFresh(1)).ok).toBe(true);
    expect(preflight).not.toHaveBeenCalled();
    expect(native.writes[0].markdown).toContain('Drawing 1');
    expect(native.writes[0].markdown).toContain('    Queue before workers.\n\nKeep ordering.');
    expect(native.finishes[0].masterMarkdown).toContain('    Queue before workers.\n\nKeep ordering.');
    expect(native.writes[0].sourceAssets).toEqual([{ filename: 'drawing-1.json', source: loaded.source }]);
  });

  test('cancels the native session when finalization fails', async () => {
    const native = fakeBridge({ failFinish: true });
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);

    const result = await controller.prepareFreshFiles();

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'native-failure', nativeCode: 'io-failure' },
    });
    expect(native.finishes).toHaveLength(1);
    expect(native.cancellations).toEqual(['session-1']);
  });

  test('keeps failed finish cleanup retryable when native cancellation transport rejects', async () => {
    const native = fakeBridge({ failFinish: true });
    const originalCancel = native.bridge.cancelPromptExport;
    let cancelAttempts = 0;
    native.bridge.cancelPromptExport = async (input) => {
      cancelAttempts += 1;
      if (cancelAttempts === 1) throw new Error('IPC transport disconnected');
      return originalCancel(input);
    };
    const renderer = fakeRendering();
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);

    const exportResult = await controller.prepareFreshFiles();

    expect(exportResult).toMatchObject({ ok: false, error: { code: 'cleanup-pending' } });
    expect(controller.getState().cleanupPending).toBe(true);
    expect(cancelAttempts).toBe(1);

    const retryResult = await controller.retryCleanup();

    expect(retryResult).toEqual({ ok: true, sessionId: 'session-1' });
    expect(cancelAttempts).toBe(2);
    expect(controller.getState().cleanupPending).toBe(false);
    expect(controller.getState().cards[0].artifactSessionId).toBe('session-1');
  });

  test('reports the hard 16384px/64MP render cap without suggesting an unavailable file escape', async () => {
    const native = fakeBridge();
    const renderer = fakeRendering({ preflightSize: { width: 16_384, height: 100 } });
    const controller = engine(async () => savedContext([screenshot(0)]), native.bridge, renderer.rendering);

    const result = await controller.prepareFreshFiles();

    expect(result).toMatchObject({ ok: false, error: { code: 'render-limit' } });
    if (!result.ok) {
      expect(result.error.message).toContain('16384px per side and 64 MP');
      expect(result.error.message).toContain('Move distant annotations closer');
      expect(result.error.message).not.toMatch(/use (the )?saved files|save separately/i);
    }
    expect(native.starts).toHaveLength(0);
  });
});

test('reports incomplete export rather than cancellation when native finish stops without a user cancel', async () => {
  const native = fakeBridge();
  const finish = native.bridge.finishPromptExport;
  native.bridge.finishPromptExport = async (input) => {
    const result = await finish(input);
    if (!result.ok) return result;
    return ok({ ...result.value, status: 'cancelled' as const });
  };
  const controller = new PromptBundleControllerEngine({
    getSavedContext: async () => savedContext([screenshot(0)]),
    bridge: native.bridge,
    rendering: fakeRendering().rendering,
  });
  const result = await controller.prepareFreshFiles();
  expect(result).toMatchObject({ ok: false, error: { code: 'export-incomplete', recovery: 'rebuild' } });
  if (!result.ok) {
    expect(result.error.message).toContain('did not complete');
    expect(result.error.message).not.toMatch(/cancelled/i);
  }
  expect(controller.getState().progress?.phase).toBe('error');
  expect(native.cancellations).toEqual([]);
});

describe('bundle failure recovery targeting', () => {
  test.each([
    { failedBundle: 1, errno: 'ENOSPC', message: 'The disk is full. Free some space, then rebuild bundles.' },
    {
      failedBundle: 1,
      errno: 'EACCES',
      message: 'The export folder is not writable. Choose a writable workspace folder, then rebuild bundles.',
    },
    { failedBundle: 2, errno: 'ENOSPC', message: 'The disk is full. Free some space, then rebuild bundles.' },
  ])(
    'write failure on bundle $failedBundle ($errno) leaves no busy card and keeps recovery targeting',
    async ({ failedBundle, errno, message }) => {
      const native = fakeBridge();
      const write = native.bridge.writePromptExportBundle;
      native.bridge.writePromptExportBundle = async (input) =>
        input.bundleNumber === failedBundle
          ? {
              ok: false,
              error: {
                code: 'io-failure',
                message: 'Private disk failure',
                retryable: true,
                details: { errno },
              },
            }
          : write(input);
      const controller = engine(
        async () => savedContext([screenshot(0), screenshot(1)]),
        native.bridge,
        fakeRendering({ preflightSize: { width: 100, height: 5000 } }).rendering,
      );
      await controller.open();
      expect(await controller.prepareFreshFiles(controller.getState().cards[failedBundle - 1])).toMatchObject(
        {
          ok: false,
          error: { nativeCode: 'io-failure', recovery: 'rebuild' },
        },
      );
      const state = controller.getState();
      const selected = state.cards[failedBundle - 1];
      expect(state.error?.bundle).toEqual({
        planId: selected.planId,
        artifactSessionId: selected.artifactSessionId,
        bundleNumber: failedBundle,
      });
      expect(native.writes).toHaveLength(failedBundle - 1);
      expect(native.cancellations).toEqual(['session-1']);
      expect(state.cleanupPending).toBe(false);
      if (failedBundle === 2) {
        expect(state.cards[0]).toMatchObject({ state: 'idle', artifactSessionId: 'session-1' });
      }
      expect(selected.artifactSessionId).toBeUndefined();
      const onPrepareFreshFiles = vi.fn();
      const dialog = render(
        createElement(PromptSharingDialog, {
          bundles: state.cards,
          progress: state.progress,
          error: state.error,
          onClose: vi.fn(),
          onCopyFresh: vi.fn(),
          onPrepareFreshFiles,
        }),
      );
      try {
        for (const card of dialog.getAllByTestId('prompt-bundle-card')) {
          expect(card).toHaveAttribute('aria-busy', 'false');
          expect(card.querySelector('.spin')).toBeNull();
          expect(within(card).getByRole('button', { name: 'Rich copy' })).toBeEnabled();
          expect(within(card).getByRole('button', { name: 'Copy options' })).toBeEnabled();
        }
        expect(dialog.getByRole('alert')).toHaveTextContent(message);
        expect(dialog.queryByRole('status')).not.toBeInTheDocument();
        fireEvent.click(dialog.getByRole('button', { name: 'Rebuild bundles' }));
        expect(onPrepareFreshFiles).toHaveBeenCalledWith(state.error?.bundle);
      } finally {
        dialog.unmount();
      }
      if (failedBundle === 1) expect(selected.state).toBe('error');
    },
  );

  test('cancellation during the first write restores ready cards before the write settles', async () => {
    const native = fakeBridge();
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    native.bridge.writePromptExportBundle = async () => {
      entered();
      await gate;
      return { ok: false, error: { code: 'io-failure', message: 'Write cancelled', retryable: true } };
    };
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    const pending = controller.prepareFreshFiles();
    await started;
    expect(controller.getState().cards[0].state).toBe('writing');
    const renderDialog = () =>
      createElement(PromptSharingDialog, {
        bundles: controller.getState().cards,
        progress: controller.getState().progress,
        onClose: vi.fn(),
        onCopyFresh: vi.fn(),
        onPrepareFreshFiles: vi.fn(),
      });
    const dialog = render(renderDialog());
    let state = controller.getState();
    try {
      expect(dialog.getByTestId('prompt-bundle-card')).toHaveAttribute('aria-busy', 'true');
      expect(dialog.getByTestId('prompt-bundle-card').querySelector('.spin')).not.toBeNull();
      expect(dialog.getByRole('status')).toHaveClass(
        'prompt-sharing-progress',
        'prompt-sharing-progress-writing',
      );
      expect(dialog.getByRole('progressbar')).not.toHaveAttribute('value');
      expect(await controller.cancel()).toMatchObject({ ok: true });
      state = controller.getState();
      dialog.rerender(renderDialog());
      expect(dialog.getByTestId('prompt-bundle-card')).toHaveAttribute('aria-busy', 'false');
      expect(dialog.getByTestId('prompt-bundle-card').querySelector('.spin')).toBeNull();
      expect(dialog.getByTestId('copy-bundle-1')).toBeEnabled();
      expect(state.cards[0].state).toBe('idle');
      expect(state.progress?.phase).toBe('cancelled');
      expect(dialog.getByRole('status')).toHaveClass(
        'prompt-sharing-progress',
        'prompt-sharing-progress-cancelled',
      );
      expect(dialog.queryByRole('progressbar')).not.toBeInTheDocument();
      expect(state.error).toBeUndefined();
    } finally {
      release();
      await pending;
      dialog.unmount();
    }
    expect(controller.getState().cards).toBe(state.cards);
  });

  test('a stale first-write failure cannot reset a newer run busy card', async () => {
    const native = fakeBridge();
    let enteredFirst!: () => void;
    let enteredSecond!: () => void;
    let failFirst!: () => void;
    let releaseSecond!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      enteredFirst = resolve;
    });
    const secondStarted = new Promise<void>((resolve) => {
      enteredSecond = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      failFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const write = native.bridge.writePromptExportBundle;
    native.bridge.writePromptExportBundle = async (input) => {
      if (input.sessionId === 'session-1') {
        enteredFirst();
        await firstGate;
        return { ok: false, error: { code: 'io-failure', message: 'Old write failed', retryable: true } };
      }
      enteredSecond();
      await secondGate;
      return write(input);
    };
    const controller = engine(
      async () => savedContext([screenshot(0)]),
      native.bridge,
      fakeRendering().rendering,
    );
    const first = controller.prepareFreshFiles();
    await firstStarted;
    await controller.cancel();
    const second = controller.prepareFreshFiles();
    await secondStarted;
    const newerState = controller.getState();
    try {
      expect(newerState.cards[0].state).toBe('writing');
      failFirst();
      expect(await first).toMatchObject({ ok: false });
      expect(controller.getState()).toBe(newerState);
      expect(controller.getState().cards[0].state).toBe('writing');
    } finally {
      failFirst();
      releaseSecond();
      await Promise.all([first, second]);
    }
    expect(controller.getState().cards[0]).toMatchObject({ state: 'idle', artifactSessionId: 'session-2' });
  });

  test.each([
    { action: 'copyFresh', prepare: 'open' },
    { action: 'copyFresh', prepare: 'prepareFreshFiles' },
    { action: 'copyImage', prepare: 'prepareFreshFiles' },
  ] as const)(
    'a stale $action failure after $prepare cannot reset a newer run busy card',
    async ({ action, prepare }) => {
      const native = fakeBridge();
      let enteredFirst!: () => void;
      let enteredSecond!: () => void;
      let failFirst!: () => void;
      let releaseSecond!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        enteredFirst = resolve;
      });
      const secondStarted = new Promise<void>((resolve) => {
        enteredSecond = resolve;
      });
      const firstGate = new Promise<void>((resolve) => {
        failFirst = resolve;
      });
      const secondGate = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      const copy = native.bridge.copyPromptExportBundle;
      vi.spyOn(native.bridge, 'copyPromptExportBundle')
        .mockImplementationOnce(async () => {
          enteredFirst();
          await firstGate;
          return {
            ok: false,
            error: { code: 'clipboard-limit', message: 'Old copy failed', retryable: true },
          };
        })
        .mockImplementationOnce(async (input) => {
          enteredSecond();
          await secondGate;
          return copy(input);
        });
      const controller = engine(
        async () => savedContext([screenshot(0)]),
        native.bridge,
        fakeRendering().rendering,
      );
      await controller[prepare]();
      const first = controller[action](controller.getState().cards[0]);
      await firstStarted;
      await controller.cancel();
      const second = controller.copyFresh(controller.getState().cards[0]);
      await secondStarted;
      const newerState = controller.getState();
      try {
        expect(newerState.cards[0].state).toBe('copying');
        failFirst();
        expect(await first).toMatchObject({ ok: false });
        expect(controller.getState()).toBe(newerState);
      } finally {
        failFirst();
        releaseSecond();
        await Promise.all([first, second]);
      }
      expect(controller.getState().cards[0].state).toBe('copied');
    },
  );

  test.each([
    'copyFresh',
    'copyVariant',
    'copyMarkdown',
    'copyImage',
    'copyPaths',
    'openFiles',
    'loadPreview',
  ] as const)('%s rebuilds the latest failed selection when an earlier card also failed', async (action) => {
    const native = fakeBridge();
    const missingFile = async (): Promise<WorkflowResult<never>> => ({
      ok: false,
      error: {
        code: 'io-failure',
        message: 'Missing export file',
        retryable: true,
        details: { errno: 'ENOENT' },
      },
    });
    native.bridge.copyPromptExportBundle = missingFile;
    native.bridge.openPromptExportBundle = missingFile;
    native.bridge.readPromptExportBundle = missingFile;
    const controller = engine(
      async () => savedContext([screenshot(0), screenshot(1)]),
      native.bridge,
      fakeRendering({ preflightSize: { width: 100, height: 5000 } }).rendering,
    );
    await controller.open();
    expect(controller.getState().cards).toHaveLength(2);
    if (action === 'loadPreview') await controller.prepareFreshFiles();
    for (const index of [0, 1]) {
      const card = controller.getState().cards[index];
      const result =
        action === 'copyVariant'
          ? await controller.copyVariant(card, 'files-rich')
          : await controller[action](card);
      expect(result).toMatchObject({ ok: false, error: { recovery: 'rebuild' } });
    }
    const selected = controller.getState().cards[1];
    const onPrepareFreshFiles = vi.fn();
    const dialog = render(
      createElement(PromptSharingDialog, {
        bundles: controller.getState().cards,
        error: controller.getState().error,
        onClose: vi.fn(),
        onCopyFresh: vi.fn(),
        onPrepareFreshFiles,
      }),
    );
    try {
      fireEvent.click(dialog.getByRole('button', { name: 'Rebuild bundles' }));
      expect(onPrepareFreshFiles).toHaveBeenCalledWith({
        planId: selected.planId,
        artifactSessionId: selected.artifactSessionId,
        bundleNumber: 2,
      });
    } finally {
      dialog.unmount();
    }
  });
});

describe('Try again with the real export engine', () => {
  test.each(['too-large', 'rejected'] as const)(
    'direct Markdown-only copy reports the catalog clipboard %s failure before files exist',
    async (reason) => {
      const native = fakeBridge();
      // The legacy channel loses the native code across Electron's rejected invoke.
      const legacyCopy = vi.fn(async () => {
        throw new Error('Private Markdown clipboard failure');
      });
      Object.assign(native.bridge, { copyText: legacyCopy });
      const copyMarkdown = vi.fn(async (): Promise<WorkflowResult<void>> => ({
        ok: false,
        error: {
          code: 'clipboard-limit',
          message: 'Private Markdown clipboard failure',
          retryable: false,
          details: { reason },
        },
      }));
      Object.assign(native.bridge, { copyPromptExportMarkdown: copyMarkdown });
      const controller = engine(
        async () => savedContext([screenshot(0), screenshot(1)]),
        native.bridge,
        fakeRendering({ preflightSize: { width: 100, height: 5000 } }).rendering,
      );
      await controller.open();
      expect(controller.getState().cards).toHaveLength(2);
      const selected = controller.getState().cards[1];
      const outcome = await controller.copyMarkdown(selected);
      expect(outcome).toMatchObject({
        ok: false,
        error: {
          code: 'native-failure',
          nativeCode: 'clipboard-limit',
          recovery: 'use-files',
          message:
            reason === 'too-large'
              ? 'This prompt is too large for the clipboard. Use the saved PNG and Markdown files.'
              : 'The clipboard did not accept this prompt. Use Copy Markdown only or Open files.',
        },
      });
      expect(copyMarkdown).toHaveBeenCalledOnce();
      expect(legacyCopy).not.toHaveBeenCalled();
      expect(native.starts).toEqual([]);
      if (!outcome.ok) expect(outcome.error.message).not.toContain('Private Markdown');
      const onOpenFiles = vi.fn();
      const dialog = render(
        createElement(PromptSharingDialog, {
          bundles: controller.getState().cards,
          error: controller.getState().error,
          onClose: vi.fn(),
          onCopyFresh: vi.fn(),
          onPrepareFreshFiles: vi.fn(),
          onOpenFiles,
        }),
      );
      try {
        const cards = dialog.getAllByTestId('prompt-bundle-card');
        expect(cards[0].querySelector('.prompt-bundle-fallbacks')).toBeNull();
        fireEvent.click(within(cards[1]).getByRole('button', { name: 'Open files' }));
        expect(onOpenFiles).toHaveBeenCalledWith({
          planId: selected.planId,
          artifactSessionId: selected.artifactSessionId,
          bundleNumber: 2,
        });
      } finally {
        dialog.unmount();
      }
    },
  );
  const failures = [
    { code: 'clipboard-limit', message: 'Clipboard busy', retryable: true, details: { reason: 'busy' } },
    { code: 'io-failure', message: 'Export locked', retryable: false, details: { errno: 'EBUSY' } },
  ] as const;

  test('cancelled Rich completion cannot replace the newer Copy image failure retry', async () => {
    const native = fakeBridge();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const copy = vi
      .spyOn(native.bridge, 'copyPromptExportBundle')
      .mockImplementationOnce(async () => {
        entered();
        await gate;
        return ok({ target: 'rich' });
      })
      .mockResolvedValueOnce({ ok: false, error: failures[0] });
    const { result, unmount } = renderHook(() =>
      usePromptBundleController({
        getSavedContext: async () => savedContext([screenshot(0)]),
        bridge: native.bridge,
        rendering: fakeRendering().rendering,
      }),
    );
    try {
      await act(async () => {
        await result.current.open();
      });
      let pending!: ReturnType<typeof result.current.copyFresh>;
      await act(async () => {
        pending = result.current.copyFresh(result.current.cards[0]);
        await started;
        expect((await result.current.cancel()).ok).toBe(true);
        expect(await result.current.copyImage(result.current.cards[0])).toMatchObject({
          ok: false,
          error: { recovery: 'retry', message: 'Another app is using the clipboard. Try again.' },
        });
      });
      const displayed = result.current.error;
      await act(async () => {
        release();
        expect(await pending).toMatchObject({ ok: false, error: { code: 'cancelled' } });
      });
      expect(result.current.error).toBe(displayed);
      await act(async () => {
        expect((await result.current.retry()).ok).toBe(true);
      });
      expect(copy.mock.calls.map(([input]) => input.target)).toEqual(['rich', 'image', 'image']);
    } finally {
      release();
      unmount();
    }
  });

  test('Try again reloads a failed EBUSY preview after a successful copy without writing the clipboard', async () => {
    const native = fakeBridge();
    const copy = vi.spyOn(native.bridge, 'copyPromptExportBundle');
    const read = vi.spyOn(native.bridge, 'readPromptExportBundle');
    const { result, unmount } = renderHook(() =>
      usePromptBundleController({
        getSavedContext: async () => savedContext([screenshot(0)]),
        bridge: native.bridge,
        rendering: fakeRendering().rendering,
      }),
    );
    try {
      await act(async () => {
        await result.current.open();
        expect((await result.current.copyFresh(result.current.cards[0])).ok).toBe(true);
      });
      read.mockResolvedValueOnce({ ok: false, error: failures[1] });
      await act(async () => {
        expect(await result.current.loadPreview(result.current.cards[0])).toMatchObject({
          ok: false,
          error: { recovery: 'retry' },
        });
      });
      const readsBeforeRetry = read.mock.calls.length;
      await act(async () => {
        expect((await result.current.retry()).ok).toBe(true);
      });
      expect(result.current.preview).toMatchObject({ bundleNumber: 1, dataUrl: PNG });
      expect(result.current.error).toBeUndefined();
      expect(read).toHaveBeenCalledTimes(readsBeforeRetry + 1);
      expect(copy).toHaveBeenCalledOnce();
    } finally {
      unmount();
    }
  });

  test('a second failed preview retry stays associated with its newly displayed error', async () => {
    const native = fakeBridge();
    const copy = vi.spyOn(native.bridge, 'copyPromptExportBundle');
    const read = vi.spyOn(native.bridge, 'readPromptExportBundle');
    const { result, unmount } = renderHook(() =>
      usePromptBundleController({
        getSavedContext: async () => savedContext([screenshot(0)]),
        bridge: native.bridge,
        rendering: fakeRendering().rendering,
      }),
    );
    try {
      await act(async () => {
        await result.current.open();
        await result.current.copyFresh(result.current.cards[0]);
      });
      read
        .mockResolvedValueOnce({ ok: false, error: failures[1] })
        .mockResolvedValueOnce({ ok: false, error: failures[1] });
      await act(async () => {
        await result.current.loadPreview(result.current.cards[0]);
      });
      const firstError = result.current.error;
      expect(result.current.canRetry).toBe(true);
      await act(async () => {
        expect((await result.current.retry()).ok).toBe(false);
      });
      expect(result.current.error).not.toBe(firstError);
      expect(result.current.canRetry).toBe(true);
      await act(async () => {
        expect((await result.current.retry()).ok).toBe(true);
      });
      expect(result.current.preview).toMatchObject({ bundleNumber: 1, dataUrl: PNG });
      expect(result.current.error).toBeUndefined();
      expect(result.current.canRetry).toBe(false);
      expect(copy).toHaveBeenCalledOnce();
    } finally {
      unmount();
    }
  });

  test.each(['copyFresh', 'copyVariant', 'copyMarkdown', 'copyImage', 'copyPaths', 'openFiles'] as const)(
    '%s retries the same bundle using its current card after preparation replaces the plan',
    async (action) => {
      const native = fakeBridge();
      const copy = native.bridge.copyPromptExportBundle;
      const open = native.bridge.openPromptExportBundle;
      let failed = false;
      native.bridge.copyPromptExportBundle = async (input) => {
        const success = await copy(input);
        if (failed) return success;
        failed = true;
        return { ok: false, error: failures[0] };
      };
      native.bridge.openPromptExportBundle = async (input) => {
        const success = await open(input);
        if (failed) return success;
        failed = true;
        return { ok: false, error: failures[1] };
      };
      const { result, unmount } = renderHook(() =>
        usePromptBundleController({
          getSavedContext: async () => savedContext([screenshot(0), screenshot(1)]),
          bridge: native.bridge,
          rendering: fakeRendering({ preflightSize: { width: 100, height: 5000 } }).rendering,
        }),
      );
      try {
        await act(async () => {
          expect((await result.current.open()).ok).toBe(true);
        });
        expect(result.current.cards).toHaveLength(2);
        const selected = result.current.cards[1];
        expect(selected.artifactSessionId).toBeUndefined();
        await act(async () => {
          const outcome =
            action === 'copyVariant'
              ? await result.current.copyVariant(selected, 'files-rich')
              : await result.current[action](selected);
          expect(outcome).toMatchObject({ ok: false, error: { recovery: 'retry' } });
        });
        expect(result.current.cards[1].planId).not.toBe(selected.planId);
        await act(async () => {
          expect(await result.current.retry()).toMatchObject({ ok: true, bundleNumber: 2 });
        });
        expect(result.current.error).toBeUndefined();
        expect(native.starts).toHaveLength(1);
        const deliveries = action === 'openFiles' ? native.opens : native.copies;
        expect(deliveries.length).toBeGreaterThanOrEqual(2);
        expect(
          deliveries.every((delivery) => delivery.bundleNumber === 2 && delivery.sessionId === 'session-1'),
        ).toBe(true);
        if (action === 'copyVariant')
          expect(native.copies.map((input) => input.target)).toEqual(['files-rich', 'files-rich']);
      } finally {
        unmount();
      }
    },
  );

  test.each(failures)('preview does not replace the failed copy retry target ($code)', async (error) => {
    const native = fakeBridge();
    const copy = vi
      .spyOn(native.bridge, 'copyPromptExportBundle')
      .mockResolvedValueOnce({ ok: false, error });
    const { result, unmount } = renderHook(() =>
      usePromptBundleController({
        getSavedContext: async () => savedContext([screenshot(0)]),
        bridge: native.bridge,
        rendering: fakeRendering().rendering,
      }),
    );
    try {
      await act(async () => {
        await result.current.open();
      });
      await act(async () => {
        await result.current.copyFresh(result.current.cards[0]);
      });
      const failure = result.current.error;
      await act(async () => {
        expect((await result.current.loadPreview(result.current.cards[0])).ok).toBe(true);
      });
      expect(result.current.error).toBe(failure);
      act(() => result.current.clearPreview());
      await act(async () => {
        expect((await result.current.retry()).ok).toBe(true);
      });
      expect(copy).toHaveBeenCalledTimes(2);
      expect(result.current.error).toBeUndefined();
    } finally {
      unmount();
    }
  });

  test('a busy action does not replace the accepted copy retry target', async () => {
    const native = fakeBridge();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const copy = vi.spyOn(native.bridge, 'copyPromptExportBundle').mockImplementationOnce(async () => {
      entered();
      await gate;
      return { ok: false, error: failures[0] };
    });
    const { result, unmount } = renderHook(() =>
      usePromptBundleController({
        getSavedContext: async () => savedContext([screenshot(0)]),
        bridge: native.bridge,
        rendering: fakeRendering().rendering,
      }),
    );
    try {
      await act(async () => {
        await result.current.open();
      });
      await act(async () => {
        const pending = result.current.copyFresh(result.current.cards[0]);
        await started;
        expect(await result.current.copyImage(result.current.cards[0])).toMatchObject({
          ok: false,
          error: { code: 'busy' },
        });
        release();
        expect(await pending).toMatchObject({ ok: false, error: { recovery: 'retry' } });
      });
      await act(async () => {
        expect((await result.current.retry()).ok).toBe(true);
      });
      expect(copy).toHaveBeenLastCalledWith({ sessionId: 'session-1', bundleNumber: 1, target: 'rich' });
    } finally {
      release();
      unmount();
    }
  });

  test('retry rebuilds without copying when the selected bundle no longer exists', async () => {
    let context = savedContext([screenshot(0), screenshot(1)]);
    const native = fakeBridge();
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    const { result, unmount } = renderHook(() =>
      usePromptBundleController({
        getSavedContext: async () => context,
        bridge: native.bridge,
        rendering: fakeRendering({ preflightSize: { width: 100, height: 5000 } }).rendering,
      }),
    );
    try {
      await act(async () => {
        await result.current.open();
      });
      const selected = result.current.cards[1];
      context = savedContext([screenshot(0)]);
      await act(async () => {
        expect(await result.current.copyMarkdown(selected)).toMatchObject({
          ok: false,
          error: { recovery: 'rebuild' },
        });
      });
      expect(result.current.cards).toHaveLength(1);
      await act(async () => {
        expect((await result.current.retry()).ok).toBe(true);
      });
      expect(result.current.error).toBeUndefined();
      expect(native.starts).toHaveLength(1);
      expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalled();
      expect(native.copies).toEqual([]);
    } finally {
      unmount();
    }
  });
});
describe('background bundle preparation', () => {
  function fixture() {
    const context = savedContext([screenshot(0)]);
    const native = fakeBridge();
    const renderer = fakeRendering({ reflectSourceImage: true });
    const saved = vi.fn(async () => context);
    const controller = engine(saved, native.bridge, renderer.rendering, {
      getIncludeRecognisedText: () => false,
    });
    return { context, native, renderer, saved, controller };
  }

  test('prepares once in memory, then publishes once for Files and Rich copy', async () => {
    const { context, native, renderer, saved, controller } = fixture();
    const planner = vi.spyOn(promptBundles, 'planPromptBundles');
    try {
      await controller.preload(context);
      expect(saved).not.toHaveBeenCalled();
      expect(controller.getState()).toEqual({ cards: [], isOpen: false, cleanupPending: false });
      expect(renderer.stats.renderCount).toBe(1);
      expect((await controller.open()).ok).toBe(true);
      expect(native.starts).toHaveLength(0);
      expect(native.writes).toHaveLength(0);
      expect(native.copies).toHaveLength(0);
      expect((await controller.copyVariant(controller.getState().cards[0], 'files')).ok).toBe(true);
      expect(native.loadCounts.get('shot-1')).toBeLessThanOrEqual(5);
      expect((await controller.copyFresh(controller.getState().cards[0])).ok).toBe(true);
      expect(renderer.stats.renderCount).toBe(1);
      expect(planner).toHaveBeenCalledTimes(1);
      expect(native.starts).toHaveLength(1);
      expect(native.writes).toHaveLength(1);
      expect(native.finishes).toHaveLength(1);
      expect(native.copies.map((copy) => copy.sessionId)).toEqual(['session-1', 'session-1']);
    } finally {
      planner.mockRestore();
    }
  });

  test.each([false, true])('does no idle reads after unchanged close (copied: %s)', async (copied) => {
    const { context, native, renderer, saved } = fixture();
    const preload = vi.spyOn(PromptBundleControllerEngine.prototype, 'preload');
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
      callback({ didTimeout: false, timeRemaining: () => 30 });
      return 1;
    });
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    const hook = renderHook(() =>
      usePromptBundleController({
        getSavedContext: saved,
        bridge: native.bridge,
        rendering: renderer.rendering,
        getIncludeRecognisedText: () => false,
        preload: { ...context, revision: 'one', includeSourceContext: false, includeRecognisedText: false },
      }),
    );
    try {
      await act(async () => {
        await hook.result.current.open();
      });
      expect(preload).toHaveBeenCalled();
      await act(async () => {
        await preload.mock.results[0].value;
      });
      if (copied)
        await act(async () => {
          expect((await hook.result.current.copyFresh(hook.result.current.cards[0])).ok).toBe(true);
        });
      const reads = native.loadCounts.get('shot-1');
      const saves = saved.mock.calls.length;
      const starts = native.starts.length;
      act(() => hook.result.current.close());
      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      expect(native.loadCounts.get('shot-1')).toBe(reads);
      expect(saved).toHaveBeenCalledTimes(saves);
      expect(native.starts).toHaveLength(starts);
      expect(renderer.stats.renderCount).toBe(1);
      await act(async () => {
        expect((await hook.result.current.open()).ok).toBe(true);
        expect((await hook.result.current.copyFresh(hook.result.current.cards[0])).ok).toBe(true);
      });
      expect(native.loadCounts.get('shot-1')).toBeGreaterThan(reads!);
      expect(renderer.stats.renderCount).toBe(1);
      expect(native.starts).toHaveLength(1);
    } finally {
      hook.unmount();
      preload.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  test('retains completed preparation across close without speculative reads or publication', async () => {
    const { context, native, renderer, controller } = fixture();
    await controller.preload(context);
    await controller.open();
    const reads = native.loadCounts.get('shot-1');
    controller.close();
    expect(native.loadCounts.get('shot-1')).toBe(reads);
    expect(native.starts).toHaveLength(0);
    await controller.open();
    expect((await controller.copyFresh(controller.getState().cards[0])).ok).toBe(true);
    expect(renderer.stats.renderCount).toBe(1);
    expect(native.starts).toHaveLength(1);
  });

  test('still detects a same-size external replacement after retaining preparation on close', async () => {
    const { context, native, renderer, controller } = fixture();
    await controller.preload(context);
    await controller.open();
    controller.close();
    const read = native.bridge.loadScreenshotContent;
    native.bridge.loadScreenshotContent = async (input) => ({
      ...(await read(input)),
      image: { filename: 'shot-1.png', dataUrl: 'data:image/png;base64,REVG', width: 100, height: 80 },
    });
    await controller.open();
    expect((await controller.copyFresh(controller.getState().cards[0])).ok).toBe(true);
    expect(renderer.stats.renderCount).toBe(2);
    expect(native.writes[0].pngDataUrl).toBe('data:image/png;base64,REVG');
  });

  test.each(['pixel', 'annotation', 'description', 'project'] as const)(
    'rebuilds on a changed %s between opening and copying',
    async (change) => {
      const { context, native, renderer, controller } = fixture();
      await controller.preload(context);
      await controller.open();
      const read = native.bridge.loadScreenshotContent;
      native.bridge.loadScreenshotContent = async (input) => {
        const result = await read(input);
        if (change === 'pixel') result.image.dataUrl = 'data:image/png;base64,REVG';
        if (change === 'annotation')
          result.annotations = [{ id: 'a', kind: 'text', x: 1, y: 1, text: 'Updated', zIndex: 0 }];
        if (change === 'description') result.description = 'Updated description';
        return result;
      };
      if (change === 'project') context.snapshot.projectPath = '/other';
      const result = await controller.copyFresh(controller.getState().cards[0]);
      expect(renderer.stats.renderCount).toBe(2);
      if (change === 'project') {
        expect(result).toMatchObject({ ok: false, error: { code: 'content-changed' } });
        expect(native.copies).toHaveLength(0);
      } else {
        expect(result.ok).toBe(true);
        expect(native.copies).toHaveLength(1);
        if (change === 'pixel') expect(native.writes[0].pngDataUrl).toBe('data:image/png;base64,REVG');
        else expect(native.writes[0].markdown).toContain('Updated');
      }
    },
  );

  test('rechecks the image after opening the session even on a warm hit', async () => {
    const { context, native, controller } = fixture();
    await controller.preload(context);
    const read = native.bridge.loadScreenshotContent;
    native.bridge.loadScreenshotContent = async (input) => {
      const result = await read(input);
      if (native.starts.length) result.image.dataUrl = 'data:image/png;base64,REVG';
      return result;
    };
    expect(await controller.copyFresh(1)).toMatchObject({ ok: false, error: { code: 'content-changed' } });
    expect(native.cancellations).toEqual(['session-1']);
    expect(native.writes).toHaveLength(0);
    expect(native.copies).toHaveLength(0);
  });

  test('joins an in-flight preload and keeps Copy cancellable', async () => {
    const { context, native } = fixture();
    let signal!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = fakeRendering({
      compose: async (_number, _ids, _options, complete) => {
        signal();
        await resume;
        return complete();
      },
    });
    const pending = engine(async () => context, native.bridge, slow.rendering, {
      getIncludeRecognisedText: () => false,
    });
    const preload = pending.preload(context);
    await entered;
    const copying = pending.copyFresh(1);
    expect(pending.getState().progress?.phase).toBe('checking');
    expect(native.starts).toHaveLength(0);
    release();
    await preload;
    expect((await copying).ok).toBe(true);
    expect(slow.stats.composeCount).toBe(1);
    expect(native.starts).toHaveLength(1);
  });

  test.each(['edit', 'cancel', 'close', 'dispose'] as const)('drops held work on %s', async (action) => {
    const { context, native, renderer, controller } = fixture();
    const read = native.bridge.loadScreenshotContent;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    native.bridge.loadScreenshotContent = async (input) => {
      const loaded = await read(input);
      await waiting;
      return loaded;
    };
    const pending = controller.preload(context);
    expect(native.loadCounts.get('shot-1')).toBe(1);
    const copying = action === 'cancel' ? controller.copyFresh(1) : undefined;
    if (action === 'edit') {
      controller.cancelPreload();
      context.snapshot.project.screenshots[0].description = 'Changed';
    } else if (action === 'cancel') await controller.cancel();
    else if (action === 'close') controller.close();
    else controller.dispose();
    release();
    await pending;
    if (copying) expect(await copying).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(renderer.stats.renderCount).toBe(0);
    expect(native.starts).toHaveLength(0);
    if (action === 'edit') {
      await controller.preload(context);
      expect((await controller.copyFresh(1)).ok).toBe(true);
      expect(native.writes[0].markdown).toContain('Changed');
      expect(renderer.stats.renderCount).toBe(1);
    }
  });

  test('reuses a verified warm preview without losing the prepared copy', async () => {
    const { context, controller, renderer, native } = fixture();
    await controller.preload(context);
    await controller.open();
    const card = controller.getState().cards[0];
    expect((await controller.loadPreview(card)).ok).toBe(true);
    expect(controller.getState().preview?.dataUrl).toBe(PNG);
    expect(native.starts).toHaveLength(0);
    controller.clearPreview();
    expect((await controller.copyFresh(card)).ok).toBe(true);
    expect(renderer.stats.renderCount).toBe(1);
  });

  test('skips expensive collections and never runs OCR before an explicit action', async () => {
    const { context, native, renderer, controller } = fixture();
    const ocr = vi.fn(async () => 'text');
    native.bridge.recognizeScreenshotText = ocr;
    await engine(async () => context, native.bridge, renderer.rendering).preload(context);
    await controller.preload(savedContext(Array.from({ length: 101 }, (_, i) => screenshot(i))));
    await controller.preload(savedContext([{ ...screenshot(0), originalWidth: 5000, originalHeight: 5000 }]));
    expect(ocr).not.toHaveBeenCalled();
    expect(native.loadCounts.size).toBe(0);
  });

  test('quietly drops failed speculation and lets Copy prepare normally', async () => {
    const { context, native, renderer, controller } = fixture();
    vi.spyOn(native.bridge, 'loadScreenshotContent').mockRejectedValueOnce(new Error('read failed'));
    await controller.preload(context);
    expect(controller.getState().error).toBeUndefined();
    expect(native.starts).toHaveLength(0);
    expect((await controller.copyFresh(1)).ok).toBe(true);
    expect(renderer.stats.renderCount).toBe(1);
  });

  test('uses one retention budget and recomposes only the uncached bundle', async () => {
    const { native } = fixture();
    const context = savedContext([screenshot(0), screenshot(1)]);
    const renderer = fakeRendering({
      preflightSize: { width: 600, height: 5000 },
      compose: async (_number, _ids, _options, complete) => {
        const result = await complete();
        if (result.kind === 'composed') result.dataUrl = 'x'.repeat(MAX_RETAINED_EXPORT_CHARACTERS / 2 + 1);
        return result;
      },
    });
    const controller = engine(async () => context, native.bridge, renderer.rendering, {
      getIncludeRecognisedText: () => false,
    });
    await controller.preload(context);
    expect(renderer.stats.renderCount).toBe(2);
    expect((await controller.copyFresh(1)).ok).toBe(true);
    expect(native.writes).toHaveLength(2);
    expect(renderer.stats.renderCount).toBe(3);
    expect(renderer.stats.maxActiveRenders).toBe(1);
  });

  test('drains a cancelled composition before fresh files acquire another canvas', async () => {
    const { context, native } = fixture();
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let active = 0;
    let peak = 0;
    const renderer = fakeRendering({
      compose: async (_number, _ids, options, complete) => {
        active++;
        peak = Math.max(peak, active);
        entered();
        try {
          await blocked;
          if (options.signal.aborted) throw new Error('aborted');
          return await complete();
        } finally {
          active--;
        }
      },
    });
    const controller = engine(async () => context, native.bridge, renderer.rendering, {
      getIncludeRecognisedText: () => false,
    });
    const preloading = controller.preload(context);
    await started;
    let rendering!: () => void;
    const next = new Promise<void>((resolve) => {
      rendering = resolve;
    });
    controller.subscribe(() => {
      if (controller.getState().progress?.phase === 'rendering') rendering();
    });
    const fresh = controller.prepareFreshFiles();
    await next;
    release();
    await preloading;
    expect((await fresh).ok).toBe(true);
    expect(peak).toBe(1);
    expect(renderer.stats.composeCount).toBe(2);
    expect(native.starts).toHaveLength(1);
  });

  function splitFixture() {
    const context = savedContext([screenshot(0), screenshot(1)]);
    const native = fakeBridge();
    const renderer = fakeRendering({
      compose: async (_number, ids, _options, complete) =>
        ids.length === 2
          ? {
              kind: 'encoded-overflow',
              encodedCharacters: 40_000_000,
              breakBeforeScreenshotId: ids[1],
              message: 'split',
            }
          : complete(),
    });
    return { context, native, renderer };
  }

  test('Copy Markdown keeps the selected split after background preparation', async () => {
    const { context, native, renderer } = splitFixture();
    let saved = context;
    const controller = engine(async () => saved, native.bridge, renderer.rendering, {
      getIncludeRecognisedText: () => false,
    });
    native.bridge.copyPromptExportMarkdown = vi.fn(async () => ok(undefined));
    await controller.preload(context);
    await controller.open();
    const cards = controller.getState().cards;
    expect(cards.map((card) => card.pictureNumbers)).toEqual([[1], [2]]);
    const renders = renderer.stats.composeCount;

    expect((await controller.copyMarkdown(cards[1])).ok).toBe(true);
    expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledWith(
      expect.stringContaining('Description 2'),
    );
    expect(native.bridge.copyPromptExportMarkdown).not.toHaveBeenCalledWith(
      expect.stringContaining('Description 1'),
    );
    expect(controller.getState().cards.map((card) => card.pictureNumbers)).toEqual([[1], [2]]);
    expect(renderer.stats.composeCount).toBe(renders);
    expect(native.starts).toHaveLength(0);

    saved = savedContext([screenshot(0)]);
    expect(await controller.copyMarkdown(cards[1])).toMatchObject({
      ok: false,
      error: { code: 'content-changed' },
    });
    expect(native.bridge.copyPromptExportMarkdown).toHaveBeenCalledTimes(1);
    expect(controller.getState().cards).toHaveLength(1);
  });

  test('a split during dialog preparation requires a new choice before copying', async () => {
    const { context, native, renderer } = splitFixture();
    const controller = engine(async () => context, native.bridge, renderer.rendering);
    await controller.open();
    const card = controller.getState().cards[0];
    await controller.preload();
    expect(native.starts).toHaveLength(0);
    expect(card.pictureNumbers).toEqual([1, 2]);
    expect(await controller.copyFresh(card)).toMatchObject({ ok: false, error: { code: 'content-changed' } });
    expect(native.copies).toHaveLength(0);
    const cards = controller.getState().cards;
    expect(cards.map((item) => item.pictureNumbers)).toEqual([[1], [2]]);
    expect((await controller.copyFresh(cards[1])).ok).toBe(true);
    expect(native.copies[0].bundleNumber).toBe(2);
    expect(native.starts).toHaveLength(1);
    expect(renderer.stats.composeCount).toBe(3);
  });
});
