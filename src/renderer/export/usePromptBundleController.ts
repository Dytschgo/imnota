import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  PromptBundleControllerEngine,
  type PromptBundleControllerActionResult,
  type PromptBundleRetryResult,
  type PromptBundleControllerBridge,
  type PromptBundleControllerRendering,
  type PromptBundleSelection,
  type HostedShareArtifacts,
  type PromptBundleControllerError,
  type SavedPromptExportContext,
  type AgentHandoffReviewResult,
} from './prompt-export-controller-core';
import type { WindowsCopyVariantId } from '../../shared/workflow-bridge';
import type { PromptBundleActionRequest } from './PromptBundleCard';

export interface UsePromptBundleControllerOptions {
  /** Must flush UI edits and return the CAS-confirmed latest saved snapshot. */
  getSavedContext(): Promise<SavedPromptExportContext>;
  /** Read-only input, present only while the active workspace has no pending edits or conflicts. */
  preload?: SavedPromptExportContext & {
    revision: string;
    includeSourceContext: boolean;
    includeRecognisedText: boolean;
  };
  /** Test/integration seam; production uses the workflow methods exposed on window.imnota. */
  bridge?: PromptBundleControllerBridge;
  /** Test seam for deterministic browser-free orchestration tests. */
  rendering?: Partial<PromptBundleControllerRendering>;
  includeMasterOverview?: boolean;
  getIncludeRecognisedText?(): boolean;
  getIncludeSourceContext?(): boolean;
}

export interface PromptBundleController {
  savedHandoff?: ReturnType<PromptBundleControllerEngine['getState']>['savedHandoff'];
  inspectAgentHandoff(selection: PromptBundleActionRequest): Promise<AgentHandoffReviewResult>;
  openSavedFiles(selection: PromptBundleActionRequest): Promise<PromptBundleControllerActionResult>;
  cards: ReturnType<PromptBundleControllerEngine['getState']>['cards'];
  progress?: ReturnType<PromptBundleControllerEngine['getState']>['progress'];
  error?: ReturnType<PromptBundleControllerEngine['getState']>['error'];
  isOpen: boolean;
  isErrorShowing(error: PromptBundleControllerError): boolean;
  canRetry: boolean;
  retry(): Promise<PromptBundleRetryResult>;
  cleanupPending: boolean;
  noContentMessage?: ReturnType<PromptBundleControllerEngine['getState']>['noContentMessage'];
  preview?: ReturnType<PromptBundleControllerEngine['getState']>['preview'];
  open(): Promise<PromptBundleControllerActionResult>;
  close(): void;
  clearPreview(): void;
  copyFresh(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult>;
  copyVariant(
    selection: PromptBundleSelection,
    variant: WindowsCopyVariantId,
  ): Promise<PromptBundleControllerActionResult>;
  prepareFreshFiles(selection?: PromptBundleSelection): Promise<PromptBundleControllerActionResult>;
  copyMarkdown(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult>;
  copyImage(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult>;
  openFiles(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult>;
  copyPaths(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult>;
  copyForTerminal(
    selection: PromptBundleSelection,
    wsl?: boolean,
  ): Promise<PromptBundleControllerActionResult>;
  openFolder(): Promise<PromptBundleControllerActionResult>;
  cancel(): Promise<PromptBundleControllerActionResult>;
  retryCleanup(): Promise<PromptBundleControllerActionResult>;
  loadPreview(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult>;
  prepareHostedShare(): Promise<
    { ok: true; value: HostedShareArtifacts } | { ok: false; error: PromptBundleControllerError }
  >;
}

function browserBridge(): PromptBundleControllerBridge {
  const imnota = window.imnota;
  return {
    ...(imnota as unknown as PromptBundleControllerBridge),
    async recognizeScreenshotText(input) {
      if (imnota.onDeviceOcrAvailable !== true) return '';
      if (typeof imnota.recognizeOnDeviceText !== 'function') return '';
      try {
        const result = await imnota.recognizeOnDeviceText({
          pngDataUrl: input.pngDataUrl,
          crop: input.crop,
        });
        if (!result.ok) return '';
        return result.value.text;
      } catch {
        return '';
      }
    },
  };
}

export function usePromptBundleController(options: UsePromptBundleControllerOptions): PromptBundleController {
  const getSavedContextRef = useRef(options.getSavedContext);
  const getIncludeRecognisedTextRef = useRef(options.getIncludeRecognisedText);
  const getIncludeSourceContextRef = useRef(options.getIncludeSourceContext);
  const disposalGeneration = useRef(0);
  getSavedContextRef.current = options.getSavedContext;
  getIncludeRecognisedTextRef.current = options.getIncludeRecognisedText;
  getIncludeSourceContextRef.current = options.getIncludeSourceContext;
  const engineRef = useRef<PromptBundleControllerEngine | undefined>(undefined);
  if (!engineRef.current) {
    engineRef.current = new PromptBundleControllerEngine({
      getSavedContext: () => getSavedContextRef.current(),
      getIncludeRecognisedText: () => getIncludeRecognisedTextRef.current?.() ?? true,
      getIncludeSourceContext: () => getIncludeSourceContextRef.current?.() ?? false,
      bridge: options.bridge ?? browserBridge(),
      rendering: options.rendering,
      includeMasterOverview: options.includeMasterOverview,
    });
  }
  const engine = engineRef.current;
  const retryTargetRef = useRef<
    | {
        error: PromptBundleControllerError;
        replay: () => Promise<PromptBundleRetryResult>;
      }
    | undefined
  >(undefined);
  const [retryTarget, setRetryTarget] = useState(retryTargetRef.current);
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);

  useEffect(() => {
    disposalGeneration.current += 1;
    return () => {
      const generation = ++disposalGeneration.current;
      queueMicrotask(() => {
        if (disposalGeneration.current === generation) engine.dispose();
      });
    };
  }, [engine]);

  const openedPreload = useRef(false);
  const { snapshot, collectionId, revision, includeSourceContext, includeRecognisedText } =
    options.preload ?? {};
  // Opening the dialog must not abort an idle job that Copy can join.
  useEffect(
    () => () => {
      openedPreload.current = false;
      engine.cancelPreload();
    },
    [engine, snapshot, collectionId, revision, includeSourceContext, includeRecognisedText],
  );

  useEffect(() => {
    if (!snapshot || !collectionId || !revision) return;
    if (state.isOpen) openedPreload.current = true;
    let timer: number | undefined;
    let idle: number | undefined;
    const clearSchedule = () => {
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
    };
    const schedule = () => {
      clearSchedule();
      if (document.hidden) {
        engine.cancelPreload();
        return;
      }
      if (state.isOpen) {
        // An early open already captured the metadata, including any requested OCR.
        if (!state.progress && state.cards.length) void engine.preload();
        return;
      }
      // Closing an unchanged dialog is not a new preparation request. Foreground
      // actions still validate files; a new saved revision may prepare at idle.
      if (openedPreload.current) return;
      if (includeRecognisedText || typeof window.requestIdleCallback !== 'function') return;
      timer = window.setTimeout(() => {
        idle = window.requestIdleCallback(() => {
          if (!document.hidden && !engine.getState().isOpen) void engine.preload({ snapshot, collectionId });
        });
      }, 1500);
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      document.removeEventListener('visibilitychange', schedule);
      clearSchedule();
    };
  }, [
    engine,
    snapshot,
    collectionId,
    revision,
    includeRecognisedText,
    includeSourceContext,
    state.isOpen,
    state.progress,
    state.cards,
  ]);

  return useMemo(() => {
    const run = async <T extends PromptBundleRetryResult>(
      action: () => Promise<T>,
      replay: () => Promise<PromptBundleRetryResult> = action,
    ): Promise<T> => {
      const result = await action();
      // Only the action that published the current error may supply its retry.
      // Superseded/cancelled completions and successful previews cannot replace it.
      if (!result.ok && engine.getState().error === result.error) {
        const target = { error: result.error, replay: () => run(replay, replay) };
        retryTargetRef.current = target;
        setRetryTarget(target);
      }
      return result;
    };
    const runForBundle = (
      selection: PromptBundleSelection,
      action: (current: PromptBundleSelection) => Promise<PromptBundleControllerActionResult>,
    ) => {
      const bundleNumber = typeof selection === 'number' ? selection : selection.bundleNumber;
      return run(
        () => action(selection),
        () => {
          const card = engine.getState().cards.find((item) => item.bundleNumber === bundleNumber);
          // Preparation replaces plan/session identities. Replay the user's action on
          // the current card; if it disappeared, rebuild for a new explicit choice.
          return card ? action(card) : engine.prepareFreshFiles();
        },
      );
    };
    return {
      ...state,
      inspectAgentHandoff: (selection: PromptBundleActionRequest) => engine.inspectAgentHandoff(selection),
      openSavedFiles: (selection: PromptBundleActionRequest) => run(() => engine.openSavedFiles(selection)),
      canRetry: Boolean(state.error && retryTarget?.error === state.error),
      isErrorShowing: (error: PromptBundleControllerError) => {
        const current = engine.getState();
        return current.isOpen && !current.preview && current.error === error;
      },
      retry: () => {
        const target = retryTargetRef.current;
        return target && engine.getState().error === target.error
          ? target.replay()
          : Promise.resolve({ ok: true });
      },
      open: () => run(() => engine.open()),
      close: () => engine.close(),
      clearPreview: () => engine.clearPreview(),
      copyFresh: (selection: PromptBundleSelection) =>
        runForBundle(selection, (current) => engine.copyFresh(current)),
      copyVariant: (selection: PromptBundleSelection, variant: WindowsCopyVariantId) =>
        runForBundle(selection, (current) => engine.copyVariant(current, variant)),
      prepareFreshFiles: (selection?: PromptBundleSelection) =>
        selection === undefined
          ? run(() => engine.prepareFreshFiles())
          : runForBundle(selection, (current) => engine.prepareFreshFiles(current)),
      copyMarkdown: (selection: PromptBundleSelection) =>
        runForBundle(selection, (current) => engine.copyMarkdown(current)),
      copyImage: (selection: PromptBundleSelection) =>
        runForBundle(selection, (current) => engine.copyImage(current)),
      openFiles: (selection: PromptBundleSelection) =>
        runForBundle(selection, (current) => engine.openFiles(current)),
      copyPaths: (selection: PromptBundleSelection) =>
        runForBundle(selection, (current) => engine.copyPaths(current)),
      copyForTerminal: (selection: PromptBundleSelection, wsl?: boolean) =>
        runForBundle(selection, (current) => engine.copyForTerminal(current, wsl)),
      openFolder: () => run(() => engine.openFolder()),
      cancel: () => engine.cancel(),
      retryCleanup: () => engine.retryCleanup(),
      loadPreview: (selection: PromptBundleSelection) =>
        run(
          () => engine.loadPreview(selection),
          () => {
            const bundleNumber = typeof selection === 'number' ? selection : selection.bundleNumber;
            const card = engine.getState().cards.find((item) => item.bundleNumber === bundleNumber);
            return engine.loadPreview(card ?? bundleNumber);
          },
        ),
      prepareHostedShare: () => run(() => engine.prepareHostedShare()),
    };
  }, [engine, state, retryTarget]);
}
