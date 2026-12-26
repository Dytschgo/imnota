import { orderedCollectionItems } from '../../shared/content-items';
import type { ExportRecovery } from './export-failure-catalog';
import type { CollectionContentItem } from '../../shared/markdown';
import {
  applyPromptBundleMarkdownIdentity,
  markdownForBundle,
  promptOverviewMarkdown,
  type MeasuredPromptScreenshot,
  type PromptBundle,
  type PromptBundleNoContent,
  type PromptBundleProgress,
} from '../../shared/prompt-bundles';
import type { Annotation, ImagePayload, ProjectSnapshot, ScreenshotRecord } from '../../shared/types';
import type {
  PromptExportBundleContent,
  PromptExportAgentHandoff,
  PromptExportBundleGrant,
  PromptExportCopyResult,
  PromptExportCopyTarget,
  PromptExportFinalized,
  PromptExportSessionInfo,
  WorkflowError,
  WorkflowResult,
  WindowsCopyVariantId,
} from '../../shared/workflow-bridge';
import { describeBundleDelivery } from './clipboard-delivery';
import { capturePromptExportSnapshot } from './prompt-export-snapshot';
import { PromptExportPipeline } from './prompt-export-pipeline';
import { type AnnotatedImageRender } from '../export-image';
import {
  type ComposedPromptBundle,
  type PromptBundleComposition,
  type ResolvedPromptPicturePng,
} from '../prompt-bundle-render';

export { MAX_RETAINED_EXPORT_CHARACTERS } from './prompt-export-controller-helpers';
import type {
  PromptBundleActionRequest,
  PromptBundleCardModel,
  BundleDeliveryOutcome,
} from './PromptBundleCard';
import {
  PreparedPromptMetadata,
  SettledPromptPlan,
  PreparedPromptPlan,
  PromptExportArtifact,
  ActiveRun,
  ControllerFailure,
  cloneAndFreeze,
  failure,
  cancelledFailure,
  throwIfAborted,
  actionableMessage,
  nativeFailure,
  cleanupPendingFailure,
  unwrap,
  defaultRendering,
  selectionNumber,
  cardsForPlan,
  publicError,
} from './prompt-export-controller-helpers';

export interface SavedPromptExportContext {
  snapshot: ProjectSnapshot;
  collectionId: string;
}

const SAVED_CONTEXT_GUIDANCE = new Set([
  'Save the current drawing or text before preparing the prompt.',
  'Reload and review the pending workspace change before preparing prompt bundles.',
  'Current screenshot edits could not be saved.',
  'Project details could not be saved. Prompt preparation was cancelled.',
  'The workspace changed while prompt bundles were being prepared. Reload and review it, then try again.',
  'Open a project before preparing prompt bundles.',
  'The selected collection is no longer available.',
]);

export interface PromptExportBundleManifestInput {
  bundleNumber: number;
  width: number;
  height: number;
}

export interface PromptBundleControllerBridge {
  getPromptExportAgentHandoff?(input: {
    sessionId: string;
    bundleNumber: number;
  }): Promise<WorkflowResult<PromptExportAgentHandoff>>;
  copyPromptExportMarkdown?(text: string): Promise<WorkflowResult<void>>;
  loadScreenshotContent(input: { projectPath: string; screenshot: ScreenshotRecord }): Promise<{
    image: ImagePayload;
    annotations: Annotation[];
    description: string;
    contentRevision: string;
  }>;
  loadContentItem?(input: { projectPath: string; itemId: string }): Promise<{
    item: CollectionContentItem;
    markdown?: string;
    source?: string;
    image?: ImagePayload;
    contentRevision: string;
  }>;
  startPromptExport(input: {
    projectPath: string;
    collectionId: string;
    bundles: readonly PromptExportBundleManifestInput[];
  }): Promise<WorkflowResult<PromptExportSessionInfo>>;
  writePromptExportBundle(input: {
    sessionId: string;
    bundleNumber: number;
    pngDataUrl?: string;
    markdown: string;
    sourceAssets?: readonly { filename: string; source: string }[];
  }): Promise<WorkflowResult<PromptExportBundleGrant>>;
  finishPromptExport(input: {
    sessionId: string;
    masterMarkdown?: string;
  }): Promise<WorkflowResult<PromptExportFinalized>>;
  cancelPromptExport(input: { sessionId: string }): Promise<WorkflowResult<PromptExportFinalized>>;
  readPromptExportBundle(input: {
    sessionId: string;
    bundleNumber: number;
  }): Promise<WorkflowResult<PromptExportBundleContent>>;
  copyPromptExportBundle(input: {
    sessionId: string;
    bundleNumber: number;
    target: PromptExportCopyTarget;
  }): Promise<WorkflowResult<PromptExportCopyResult>>;
  openPromptExportBundle(input: {
    sessionId: string;
    bundleNumber: number;
    target: 'folder' | 'png' | 'markdown' | 'master';
  }): Promise<WorkflowResult<void>>;
  recognizeScreenshotText?(input: {
    pngDataUrl: string;
    screenshotId: string;
    crop?: { x: number; y: number; width: number; height: number };
  }): Promise<string>;
}

export interface PromptPictureResolveResult extends ResolvedPromptPicturePng {
  contentRevision: string;
}

export interface PromptBundleComposeControllerOptions {
  signal: AbortSignal;
  resolvePicturePng(picture: PromptBundle['pictures'][number]): Promise<PromptPictureResolveResult>;
}

export interface PromptBundleControllerRendering {
  preflight(
    image: ImagePayload,
    annotations: readonly Annotation[],
    signal: AbortSignal,
  ): Promise<MeasuredPromptScreenshot>;
  render(
    image: ImagePayload,
    annotations: Annotation[],
    options: { signal: AbortSignal },
  ): Promise<AnnotatedImageRender>;
  compose(
    bundle: PromptBundle,
    options: PromptBundleComposeControllerOptions,
  ): Promise<PromptBundleComposition>;
}

export type PromptBundleControllerErrorCode =
  | 'busy'
  | 'cancelled'
  | 'cleanup-pending'
  | 'content-changed'
  | 'disposed'
  | 'invalid-bundle'
  | 'native-failure'
  | 'no-content'
  | 'render-limit'
  | 'save-failed'
  | 'composition-unavailable'
  | 'encode-failed'
  | 'export-incomplete'
  | 'unexpected';

export interface PromptBundleControllerError {
  code: PromptBundleControllerErrorCode;
  message: string;
  retryable: boolean;
  fallbackAvailable: boolean;
  recovery: ExportRecovery;
  nativeCode?: WorkflowError['code'];
  technicalDetails?: string;
  /** Selection that published this failure; only matching current cards may use it. */
  bundle?: PromptBundleActionRequest;
}

export type PromptBundleControllerActionResult =
  { ok: true; sessionId?: string; bundleNumber?: number } | { ok: false; error: PromptBundleControllerError };

export interface HostedShareArtifacts {
  title: string;
  sessionId: string;
  bundleNumbers: readonly number[];
  imageBundleNumbers: readonly number[];
}

export type PromptBundleRetryResult =
  PromptBundleControllerActionResult | { ok: true; value: HostedShareArtifacts };

export interface PromptBundleLargePreview {
  bundleNumber: number;
  dataUrl: string;
  width: number;
  height: number;
}

export interface PromptBundleControllerState {
  cards: readonly PromptBundleCardModel[];
  progress?: PromptBundleProgress;
  error?: PromptBundleControllerError;
  isOpen: boolean;
  savedHandoff?: SavedHandoffReceipt;
  cleanupPending: boolean;
  noContentMessage?: string;
  preview?: PromptBundleLargePreview;
}

export interface SavedHandoffReceipt {
  selection: PromptBundleActionRequest;
  collectionName: string;
  setName: string;
}

export interface AgentHandoffReview extends PromptExportAgentHandoff {
  freshness: 'current' | 'changed' | 'unknown';
  pictureNumbers: readonly number[];
  textCount: number;
}

export type AgentHandoffReviewResult =
  { ok: true; value: AgentHandoffReview } | { ok: false; error: PromptBundleControllerError };

export type PromptBundleSelection =
  number | Pick<PromptBundleActionRequest, 'bundleNumber' | 'planId' | 'artifactSessionId'>;

interface SelectedBundleIdentity {
  projectPath: string;
  projectId: string;
  collectionId: string;
  entries: readonly Pick<PromptBundle['entries'][number], 'kind' | 'itemId'>[];
}

export interface PromptBundleControllerEngineOptions {
  getSavedContext(): Promise<SavedPromptExportContext>;
  bridge: PromptBundleControllerBridge;
  rendering?: Partial<PromptBundleControllerRendering>;
  includeMasterOverview?: boolean;
  getIncludeRecognisedText?(): boolean;
  /** Write each screenshot's recorded source info into the Markdown. Defaults to off. */
  getIncludeSourceContext?(): boolean;
}

interface BundlePreload {
  controller: AbortController;
  ready: Promise<void>;
  settled?: SettledPromptPlan;
  compositions: Map<number, ComposedPromptBundle>;
}

function matchesSnapshot(plan: PreparedPromptPlan, current: PreparedPromptMetadata): boolean {
  return (
    plan.context.snapshot.projectPath === current.context.snapshot.projectPath &&
    plan.context.snapshot.project.id === current.context.snapshot.project.id &&
    plan.context.collectionId === current.context.collectionId &&
    plan.snapshotFingerprint === current.snapshotFingerprint
  );
}

function withinPreloadBudget(context: SavedPromptExportContext): boolean {
  const items = orderedCollectionItems(context.snapshot.project, context.collectionId).filter(
    (item) => item.includeInExport,
  );
  const pixels = items.reduce(
    (total, item) => total + (item.kind === 'text' ? 0 : item.originalWidth * item.originalHeight),
    0,
  );
  return items.length <= 100 && pixels > 0 && pixels <= 16_000_000;
}

export class PromptBundleControllerEngine {
  private state: PromptBundleControllerState = { cards: [], isOpen: false, cleanupPending: false };
  private readonly listeners = new Set<() => void>();
  private readonly bridge: PromptBundleControllerBridge;
  private readonly rendering: PromptBundleControllerRendering;
  private readonly pipeline: PromptExportPipeline;
  private readonly getSavedContext: () => Promise<SavedPromptExportContext>;
  private readonly includeMasterOverview: boolean;
  private readonly getIncludeRecognisedText: () => boolean;
  private readonly getIncludeSourceContext: () => boolean;
  private activeRun?: ActiveRun;
  private preloadJob?: BundlePreload;
  private latestPlan?: PreparedPromptPlan;
  private latestArtifact?: PromptExportArtifact;
  private runSequence = 0;
  private previewSequence = 0;
  private previewAbort?: AbortController;
  private previewFailure?: PromptBundleControllerError;
  private pendingCleanup?: ActiveRun;
  private disposed = false;

  constructor(options: PromptBundleControllerEngineOptions) {
    this.bridge = options.bridge;
    this.getSavedContext = options.getSavedContext;
    this.rendering = { ...defaultRendering(), ...options.rendering };
    this.includeMasterOverview = options.includeMasterOverview ?? true;
    this.getIncludeRecognisedText = options.getIncludeRecognisedText ?? (() => true);
    this.getIncludeSourceContext = options.getIncludeSourceContext ?? (() => false);
    this.pipeline = new PromptExportPipeline({
      bridge: this.bridge,
      rendering: this.rendering,
      loadContentItem: (input) => this.loadContentItem(input),
      onProgress: (progress) => this.emit({ progress }),
    });
  }

  getState = (): PromptBundleControllerState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(patch: Partial<PromptBundleControllerState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private setCardState(
    bundleNumber: number,
    state: PromptBundleCardModel['state'],
    error?: string,
    preserveOutcomeOnError = false,
  ): void {
    this.emit({
      cards: this.state.cards.map((card) =>
        card.bundleNumber === bundleNumber
          ? {
              ...card,
              state,
              error,
              outcome: state === 'error' && !preserveOutcomeOnError ? undefined : card.outcome,
            }
          : card,
      ),
    });
  }

  private deliveryCompleted(
    bundleNumber: number,
    outcome: BundleDeliveryOutcome | undefined,
    primaryCopy = false,
    warning?: string,
    showExportProgress = true,
    opened?: 'files' | 'folder',
  ): void {
    this.emit({
      error: undefined,
      cards: this.state.cards.map((card) =>
        card.bundleNumber === bundleNumber
          ? outcome === 'opened'
            ? {
                ...card,
                state: card.outcome && card.outcome !== 'opened' ? 'copied' : 'idle',
                opened: opened ?? 'files',
                error: undefined,
              }
            : {
                ...card,
                state: primaryCopy && outcome ? 'copied' : 'idle',
                outcome,
                copyRevision: (card.copyRevision ?? 0) + 1,
                opened: undefined,
                error: undefined,
                warning,
              }
          : primaryCopy
            ? {
                ...card,
                state: card.state === 'copied' ? 'idle' : card.state,
                outcome: undefined,
              }
            : card,
      ),
      progress: showExportProgress
        ? { phase: 'complete', bundleNumber, totalBundles: this.state.cards.length }
        : undefined,
    });
  }

  private bundleRequest(selection: PromptBundleSelection | undefined): PromptBundleActionRequest | undefined {
    const card =
      typeof selection === 'number'
        ? this.state.cards.find((item) => item.bundleNumber === selection)
        : selection;
    return (
      card && {
        planId: card.planId,
        artifactSessionId: card.artifactSessionId,
        bundleNumber: card.bundleNumber,
      }
    );
  }

  /** Called only while the terminating run still owns the current cards. */
  private settledCards(error?: string): readonly PromptBundleCardModel[] {
    return this.state.cards.map((card) =>
      ['preparing', 'writing', 'copying'].includes(card.state)
        ? {
            ...card,
            state: error ? 'error' : card.outcome && card.outcome !== 'opened' ? 'copied' : 'idle',
            error,
            outcome: error ? undefined : card.outcome,
          }
        : card,
    );
  }

  private resultError(
    error: unknown,
    run?: ActiveRun,
    selection?: PromptBundleSelection,
  ): PromptBundleControllerActionResult {
    const bundle = this.bundleRequest(selection);
    const detail = bundle ? { ...publicError(error), bundle } : publicError(error);
    if (!run || this.activeRun === run) {
      this.emit({
        cards: run ? this.settledCards(detail.message) : this.state.cards,
        error: detail,
        progress: {
          phase: detail.code === 'cancelled' ? 'cancelled' : 'error',
          message: detail.message,
        },
      });
      if (run) this.activeRun = undefined;
    }
    return { ok: false, error: detail };
  }

  private beginRun(): ActiveRun {
    if (this.disposed)
      throw failure('disposed', 'The prompt export controller is no longer available.', false);
    if (this.activeRun) throw failure('busy', 'Another prompt export action is already running.', true);
    const run = { id: ++this.runSequence, controller: new AbortController() };
    this.activeRun = run;
    return run;
  }

  private assertActive(run: ActiveRun): void {
    throwIfAborted(run.controller.signal);
    if (this.activeRun !== run) throw cancelledFailure();
  }

  private async loadContentItem(input: { projectPath: string; itemId: string }) {
    if (!this.bridge.loadContentItem)
      throw failure(
        'save-failed',
        'Mixed content is unavailable until the native content bridge is installed.',
        true,
      );
    return this.bridge.loadContentItem(input);
  }

  private async readSavedContext(signal: AbortSignal): Promise<Readonly<SavedPromptExportContext>> {
    throwIfAborted(signal);
    let saved: SavedPromptExportContext;
    try {
      saved = await this.getSavedContext();
    } catch (error) {
      const details = actionableMessage(error, 'Saving the latest changes failed.');
      throw failure(
        'save-failed',
        SAVED_CONTEXT_GUIDANCE.has(details)
          ? details
          : 'Latest changes could not be saved. Check the project folder and try again.',
        true,
        false,
        undefined,
        details,
      );
    }
    throwIfAborted(signal);
    return cloneAndFreeze(saved);
  }

  private assertArtifactContext(
    artifact: PromptExportArtifact,
    context: Readonly<SavedPromptExportContext>,
  ): void {
    if (
      artifact.projectPath !== context.snapshot.projectPath ||
      artifact.projectId !== context.snapshot.project.id
    )
      throw failure(
        'content-changed',
        'These files belong to another project. Prepare fresh files for the current project.',
      );
    if (artifact.collectionId !== context.collectionId)
      throw failure(
        'content-changed',
        'These files belong to another collection. Prepare fresh files for the current collection.',
      );
  }

  private async validateArtifactContext(artifact: PromptExportArtifact, signal: AbortSignal): Promise<void> {
    const context = await this.readSavedContext(signal);
    this.assertArtifactContext(artifact, context);
    if (this.latestArtifact !== artifact)
      throw failure(
        'invalid-bundle',
        'These files belong to an older export session. Use the latest prompt card.',
      );
  }

  private async prepareMetadata(
    run: ActiveRun,
    artifact?: PromptExportArtifact,
    reuseCheck = false,
  ): Promise<PreparedPromptMetadata | PromptBundleNoContent> {
    if (!reuseCheck)
      this.emit({ error: undefined, noContentMessage: undefined, progress: { phase: 'planning' } });
    const context = await this.readSavedContext(run.controller.signal);
    this.assertActive(run);
    if (artifact) this.assertArtifactContext(artifact, context);
    return this.captureMetadata(context, run.controller.signal, reuseCheck, () => this.assertActive(run));
  }

  private captureMetadata(
    context: Readonly<SavedPromptExportContext>,
    signal: AbortSignal,
    reuseCheck: boolean,
    assertActive: () => void,
  ) {
    return capturePromptExportSnapshot({
      context,
      signal,
      reuseCheck,
      includeRecognisedText: this.getIncludeRecognisedText(),
      includeSourceContext: this.getIncludeSourceContext(),
      assertActive,
      loadContentItem: (input) => this.loadContentItem(input),
      loadScreenshotContent: (input) => this.bridge.loadScreenshotContent(input),
      preflight: (image, annotations, signal) => this.rendering.preflight(image, annotations, signal),
      recognizeScreenshotText: this.bridge.recognizeScreenshotText
        ? (input) => this.bridge.recognizeScreenshotText!(input)
        : undefined,
    });
  }

  /** Speculation never flushes edits, publishes files or changes the dialog's progress. */
  preload(context?: SavedPromptExportContext): Promise<void> {
    if (this.preloadJob) return this.preloadJob.ready;
    const visiblePlan = this.state.isOpen ? this.latestPlan : undefined;
    const source = visiblePlan?.context ?? context;
    if (
      this.disposed ||
      this.activeRun ||
      this.pendingCleanup ||
      this.previewAbort ||
      !source ||
      !withinPreloadBudget(source) ||
      (!visiblePlan && this.getIncludeRecognisedText()) ||
      (visiblePlan && this.latestArtifact?.planId === visiblePlan.planId)
    )
      return Promise.resolve();
    const job: BundlePreload = {
      controller: new AbortController(),
      compositions: new Map(),
      ready: Promise.resolve(),
    };
    this.preloadJob = job;
    job.ready = this.renderPreload(job, source, visiblePlan).catch(() => {
      // Speculative failures are retried through the regular, user-visible export path.
      if (this.preloadJob === job) this.cancelPreload();
    });
    return job.ready;
  }

  private async renderPreload(
    job: BundlePreload,
    source: SavedPromptExportContext,
    visiblePlan?: PreparedPromptPlan,
  ) {
    const { signal } = job.controller;
    const check = () => throwIfAborted(signal);
    const metadata =
      visiblePlan ?? (await this.captureMetadata(cloneAndFreeze(source), signal, false, check));
    check();
    if (
      'kind' in metadata ||
      (this.latestArtifact &&
        this.latestPlan?.planId === this.latestArtifact.planId &&
        matchesSnapshot(this.latestPlan, metadata))
    ) {
      this.cancelPreload();
      return;
    }
    const initial = visiblePlan ?? this.planMetadata(metadata);
    // Split settlement records delivery limits. Keep the visible plan unchanged.
    const plan = {
      ...initial,
      plan: { ...initial.plan, bundles: initial.plan.bundles.map((bundle) => ({ ...bundle })) },
    };
    job.settled = await this.pipeline.settleSplits(metadata, job.compositions, signal, check, plan);
  }

  private matchingPreload(metadata: PreparedPromptMetadata | PromptBundleNoContent) {
    const job = this.preloadJob;
    if (!job?.settled) return;
    if (!('kind' in metadata) && matchesSnapshot(job.settled, metadata)) return job;
    this.cancelPreload();
  }

  cancelPreload(): void {
    this.preloadJob?.controller.abort();
    this.preloadJob?.compositions.clear();
    this.preloadJob = undefined;
  }

  private planMetadata(
    metadata: PreparedPromptMetadata,
    breakBeforeScreenshotIds: ReadonlySet<string> = new Set(),
  ): PreparedPromptPlan {
    return this.pipeline.plan(metadata, breakBeforeScreenshotIds);
  }

  private terminate(
    run: ActiveRun,
    kind: 'finish' | 'cancel',
    master?: string,
  ): Promise<WorkflowResult<PromptExportFinalized>> {
    if (!run.session)
      return Promise.resolve({
        ok: true,
        value: {
          status: 'cancelled',
          published: false,
          bundles: [],
          hasMasterMarkdown: false,
          warnings: [],
        },
      });
    if (!run.terminal) {
      run.terminalKind = kind;
      const operation = Promise.resolve().then(() =>
        kind === 'finish'
          ? this.bridge.finishPromptExport({ sessionId: run.session!.sessionId, masterMarkdown: master })
          : this.bridge.cancelPromptExport({ sessionId: run.session!.sessionId }),
      );
      const tracked: Promise<WorkflowResult<PromptExportFinalized>> = operation.catch((error) => {
        if (run.terminal === tracked) {
          run.terminal = undefined;
          run.terminalKind = undefined;
        }
        throw error;
      });
      run.terminal = tracked;
    }
    return run.terminal;
  }

  private rememberPendingCleanup(run: ActiveRun): void {
    this.pendingCleanup = run;
    this.emit({ cleanupPending: true });
  }

  private async cleanupRun(run: ActiveRun): Promise<PromptExportFinalized | undefined> {
    if (!run.session || run.finalized) return run.finalized;
    try {
      const result = await this.terminate(run, 'cancel');
      if (!result.ok) {
        run.terminal = undefined;
        run.terminalKind = undefined;
        throw nativeFailure(result.error);
      }
      run.finalized = result.value;
      if (run.plan && (this.activeRun === run || this.pendingCleanup === run))
        this.applyArtifact(run.plan, run.session, result.value, new Map());
      if (this.pendingCleanup === run) {
        this.pendingCleanup = undefined;
        this.emit({
          cleanupPending: false,
          ...(this.state.error?.code === 'cleanup-pending' ? { error: undefined, progress: undefined } : {}),
        });
      }
      return result.value;
    } catch (error) {
      run.terminal = undefined;
      run.terminalKind = undefined;
      this.rememberPendingCleanup(run);
      throw cleanupPendingFailure(error);
    }
  }

  private applyArtifact(
    prepared: PreparedPromptPlan,
    session: PromptExportSessionInfo,
    finalized: PromptExportFinalized,
    encoded: ReadonlyMap<number, number>,
  ): void {
    if (!finalized.published || !finalized.bundles.length) return;
    const artifact: PromptExportArtifact = {
      sessionId: session.sessionId,
      planId: prepared.planId,
      projectPath: prepared.context.snapshot.projectPath,
      projectId: prepared.context.snapshot.project.id,
      collectionId: prepared.context.collectionId,
      snapshotFingerprint: prepared.snapshotFingerprint,
      collectionName: prepared.input.collectionName,
      setName: session.setName,
      handoffItems: new Map(
        prepared.plan.bundles.map((bundle) => [
          bundle.number,
          { pictureNumbers: bundle.pictureNumbers, textCount: bundle.textItems.length },
        ]),
      ),
      grants: new Map(finalized.bundles.map((grant) => [grant.bundleNumber, grant])),
    };
    this.latestPlan = prepared;
    this.latestArtifact = artifact;
    const firstBundle = finalized.bundles[0].bundleNumber;
    this.emit({
      cards: cardsForPlan(prepared, encoded, artifact),
      savedHandoff: {
        selection: {
          planId: artifact.planId,
          artifactSessionId: artifact.sessionId,
          bundleNumber: firstBundle,
        },
        collectionName: artifact.collectionName,
        setName: artifact.setName,
      },
    });
  }

  private async createFreshExport(run: ActiveRun): Promise<{
    prepared: PreparedPromptPlan;
    session: PromptExportSessionInfo;
    finalized: PromptExportFinalized;
  }> {
    // Join work already in progress before reading the authoritative saved state.
    const job = this.preloadJob;
    if (job) {
      this.emit({
        error: undefined,
        noContentMessage: undefined,
        progress: { phase: 'checking', message: 'Checking bundles' },
      });
      await job.ready;
      this.assertActive(run);
    }
    const checkWarm = Boolean(job?.settled && this.preloadJob === job);
    let metadata = await this.prepareMetadata(run, undefined, checkWarm);
    this.assertActive(run);
    const warm = this.matchingPreload(metadata);
    if (checkWarm && !warm) {
      metadata = await this.prepareMetadata(run);
      this.assertActive(run);
    }
    if (warm) this.preloadJob = undefined;
    else this.cancelPreload();
    if ('kind' in metadata) throw failure('no-content', metadata.message, true);
    const compositions = warm?.compositions ?? new Map<number, ComposedPromptBundle>();
    try {
      const settled =
        warm?.settled ??
        (await this.pipeline.settleSplits(metadata, compositions, run.controller.signal, () =>
          this.assertActive(run),
        ));
      this.assertActive(run);
      const manifests = settled.plan.bundles.map((bundle) => ({
        bundleNumber: bundle.number,
        ...(bundle.pictures.length ? {} : { hasImage: false }),
        width: bundle.layout.width,
        height: bundle.layout.height,
      }));
      const startInput = {
        projectPath: metadata.context.snapshot.projectPath,
        collectionId: metadata.context.collectionId,
        bundles: manifests,
      };
      const session = unwrap(await this.bridge.startPromptExport(startInput));
      run.session = session;
      this.assertActive(run);
      const identifiedPlan = applyPromptBundleMarkdownIdentity(settled.plan, { setName: session.setName });
      const prepared = { ...settled, plan: identifiedPlan };
      run.plan = prepared;
      this.latestPlan = prepared;
      this.emit({ cards: cardsForPlan(prepared, settled.encodedCharacters) });

      for (const bundle of prepared.plan.bundles) {
        this.assertActive(run);
        this.setCardState(bundle.number, 'writing');
        this.emit({
          progress: {
            phase: 'writing',
            bundleNumber: bundle.number,
            totalBundles: prepared.plan.bundles.length,
            message: `Writing Bundle ${bundle.number} of ${prepared.plan.bundles.length}`,
          },
        });
        const cached = compositions.get(bundle.number);
        compositions.delete(bundle.number);
        const composition = cached ?? (await this.pipeline.compose(prepared, bundle, run.controller.signal));
        this.assertActive(run);
        if (composition.kind === 'encoded-overflow')
          throw failure(
            'content-changed',
            'Encoded output changed after preflight. No incomplete prompt pair was published; export again.',
            true,
          );
        unwrap(
          await this.bridge.writePromptExportBundle({
            sessionId: session.sessionId,
            bundleNumber: bundle.number,
            pngDataUrl: composition.dataUrl,
            markdown: bundle.markdown,
            sourceAssets: await this.pipeline.verifyBundleContent(
              prepared,
              bundle,
              run.controller.signal,
              cached !== undefined,
            ),
          }),
        );
        this.assertActive(run);
        this.setCardState(bundle.number, 'idle');
      }

      const overview = this.includeMasterOverview
        ? promptOverviewMarkdown(prepared.plan, session.setName)
        : undefined;
      const finishResult = await this.terminate(run, 'finish', overview);
      if (!finishResult.ok) {
        run.terminal = undefined;
        run.terminalKind = undefined;
        throw nativeFailure(finishResult.error);
      }
      const finalized = finishResult.value;
      run.finalized = finalized;
      if (run.terminalKind !== 'finish' || finalized.status !== 'completed') {
        if (this.activeRun === run)
          this.applyArtifact(prepared, session, finalized, settled.encodedCharacters);
        if (run.terminalKind === 'cancel' || run.controller.signal.aborted) throw cancelledFailure();
        throw failure('export-incomplete', 'Prompt export did not complete.', true);
      }
      this.assertActive(run);
      this.applyArtifact(prepared, session, finalized, settled.encodedCharacters);
      return { prepared, session, finalized };
    } finally {
      compositions.clear();
    }
  }

  async open(): Promise<PromptBundleControllerActionResult> {
    const artifact = this.latestArtifact;
    const reusablePlan = this.latestPlan;
    const hasReusablePlan = Boolean(artifact && reusablePlan?.planId === artifact.planId);
    this.emit({
      isOpen: true,
      preview: undefined,
      error: undefined,
      noContentMessage: undefined,
      progress: hasReusablePlan
        ? { phase: 'checking', message: 'Loading saved bundles' }
        : { phase: 'planning' },
    });
    let run: ActiveRun | undefined;
    try {
      run = this.beginRun();
      const checking = hasReusablePlan || Boolean(this.preloadJob?.settled);
      let metadata = await this.prepareMetadata(run, undefined, checking);
      this.assertActive(run);
      if (
        artifact &&
        ('kind' in metadata ||
          artifact.projectPath !== metadata.context.snapshot.projectPath ||
          artifact.projectId !== metadata.context.snapshot.project.id ||
          artifact.collectionId !== metadata.context.collectionId)
      )
        this.emit({ savedHandoff: undefined });
      const warm = this.matchingPreload(metadata)?.settled;
      if (warm) {
        this.latestPlan = warm;
        this.emit({
          cards: cardsForPlan(warm, warm.encodedCharacters),
          progress: undefined,
          noContentMessage: undefined,
        });
        this.activeRun = undefined;
        return { ok: true };
      }
      if (
        checking &&
        (!hasReusablePlan ||
          'kind' in metadata ||
          artifact?.projectPath !== metadata.context.snapshot.projectPath ||
          artifact.projectId !== metadata.context.snapshot.project.id ||
          metadata.snapshotFingerprint !== artifact.snapshotFingerprint)
      ) {
        metadata = await this.prepareMetadata(run);
        this.assertActive(run);
      }
      if ('kind' in metadata) {
        this.latestPlan = undefined;
        this.emit({ cards: [], noContentMessage: metadata.message, progress: undefined });
        this.activeRun = undefined;
        return { ok: true };
      }
      if (
        artifact &&
        reusablePlan?.planId === artifact.planId &&
        artifact.projectPath === metadata.context.snapshot.projectPath &&
        artifact.projectId === metadata.context.snapshot.project.id &&
        metadata.snapshotFingerprint === artifact.snapshotFingerprint
      ) {
        const cards =
          this.state.cards.length === reusablePlan.plan.bundles.length &&
          this.state.cards.every((card) => card.planId === artifact.planId)
            ? this.state.cards
            : cardsForPlan(reusablePlan, undefined, artifact);
        this.emit({ cards, progress: undefined, noContentMessage: undefined });
        this.activeRun = undefined;
        return { ok: true };
      }
      const prepared = this.planMetadata(metadata);
      this.latestPlan = prepared;
      this.emit({ cards: cardsForPlan(prepared), progress: undefined, noContentMessage: undefined });
      this.activeRun = undefined;
      return { ok: true };
    } catch (error) {
      if (run && this.activeRun === run && publicError(error).code !== 'cancelled') this.emit({ cards: [] });
      return this.resultError(error, run);
    }
  }

  close(): void {
    // Completed work is already bounded by the shared retention budget. Keep it
    // for a later explicit action; stop active work before returning to editing.
    if (!this.preloadJob?.settled) this.cancelPreload();
    this.clearPreview();
    this.emit({ isOpen: false });
    if (this.activeRun) void this.cancel();
  }

  clearPreview(): void {
    this.previewSequence += 1;
    this.previewAbort?.abort();
    this.previewAbort = undefined;
    this.emit({ preview: undefined });
  }

  /**
   * Cards emitted before the artifact existed (or re-emitted by Markdown-only/open)
   * carry no artifactSessionId. If the selection still points at the plan that the
   * current artifact was built from, attach the artifact so every format reuses it
   * instead of falling into fresh() and rebuilding the bundle.
   */
  private withReusableArtifact(selection: PromptBundleSelection): PromptBundleSelection {
    const artifact = this.latestArtifact;
    if (
      typeof selection === 'number' ||
      selection.artifactSessionId ||
      !artifact ||
      this.latestPlan?.planId !== artifact.planId ||
      selection.planId !== artifact.planId ||
      !artifact.grants.has(selection.bundleNumber)
    )
      return selection;
    return { ...selection, artifactSessionId: artifact.sessionId };
  }

  async copyFresh(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult> {
    return this.copyWithReusableArtifact(this.withReusableArtifact(selection), 'rich');
  }

  async copyVariant(
    selection: PromptBundleSelection,
    variant: WindowsCopyVariantId,
  ): Promise<PromptBundleControllerActionResult> {
    return this.copyWithReusableArtifact(this.withReusableArtifact(selection), variant);
  }

  private selectedBundleIdentity(selection: PromptBundleSelection): SelectedBundleIdentity | undefined {
    const bundleNumber = selectionNumber(selection);
    const card = this.state.cards.find((item) => item.bundleNumber === bundleNumber);
    const plan = this.latestPlan;
    if (!plan || !card || card.planId !== plan.planId) return undefined;
    const bundle = plan.plan.bundles.find((item) => item.number === bundleNumber);
    if (!bundle) return undefined;
    return {
      projectPath: plan.context.snapshot.projectPath,
      projectId: plan.context.snapshot.project.id,
      collectionId: plan.context.collectionId,
      entries: bundle.entries.map(({ kind, itemId }) => ({ kind, itemId })),
    };
  }

  private matchesSelectedBundle(
    selected: SelectedBundleIdentity,
    prepared: PreparedPromptPlan,
    bundle: PromptBundle,
  ): boolean {
    return (
      selected.projectPath === prepared.context.snapshot.projectPath &&
      selected.projectId === prepared.context.snapshot.project.id &&
      selected.collectionId === prepared.context.collectionId &&
      selected.entries.length === bundle.entries.length &&
      selected.entries.every(
        (entry, index) =>
          entry.kind === bundle.entries[index].kind && entry.itemId === bundle.entries[index].itemId,
      )
    );
  }

  private changedSelectedBundleFailure(): ControllerFailure {
    return failure(
      'content-changed',
      'The selected bundle changed during preparation. Review the refreshed cards, then copy the bundle you want.',
      true,
      true,
    );
  }

  private async copyWithReusableArtifact(
    selection: PromptBundleSelection,
    target: WindowsCopyVariantId,
  ): Promise<PromptBundleControllerActionResult> {
    if (this.activeRun)
      return {
        ok: false,
        error: failure('busy', 'Wait for the active prompt export to finish.', true).detail,
      };
    const bundleNumber = selectionNumber(selection);
    const artifact = this.latestArtifact;
    if (typeof selection !== 'number' && selection.artifactSessionId) {
      if (selection.planId !== artifact?.planId || selection.artifactSessionId !== artifact.sessionId)
        return this.resultError(
          failure(
            'invalid-bundle',
            'These files belong to an older export session. Use the latest prompt card.',
            true,
          ),
          undefined,
          selection,
        );
    }
    const card = this.state.cards.find((item) => item.bundleNumber === bundleNumber);
    const matchesCurrentCard =
      typeof selection === 'number' ||
      Boolean(
        card && card.planId === selection.planId && card.artifactSessionId === selection.artifactSessionId,
      );
    if (!matchesCurrentCard)
      return this.resultError(
        failure('invalid-bundle', 'Review the current prompt cards before copying.', true),
        undefined,
        selection,
      );
    const selectedIdentity = this.selectedBundleIdentity(selection);
    if (typeof selection !== 'number' && !selectedIdentity)
      return this.resultError(
        failure('invalid-bundle', 'Review the current prompt cards before copying.', true),
        undefined,
        selection,
      );
    if (
      this.pendingCleanup ||
      !artifact ||
      bundleNumber === undefined ||
      !artifact.grants.has(bundleNumber) ||
      (typeof selection !== 'number' && !selection.artifactSessionId) ||
      (typeof selection === 'number' && card?.artifactSessionId !== artifact.sessionId)
    )
      return this.fresh(bundleNumber, true, target, selectedIdentity);

    let run: ActiveRun | undefined;
    try {
      run = this.beginRun();
      this.emit({
        error: undefined,
        noContentMessage: undefined,
        progress: { phase: 'copying', bundleNumber, message: `Copying Bundle ${bundleNumber}` },
      });
      this.setCardState(bundleNumber, 'copying');
      const metadata = await this.prepareMetadata(run, artifact, true);
      this.assertActive(run);
      if ('kind' in metadata) throw failure('no-content', metadata.message, true);
      if (metadata.snapshotFingerprint !== artifact.snapshotFingerprint) {
        this.activeRun = undefined;
        return this.fresh(bundleNumber, true, target, selectedIdentity);
      }
      if (card?.delivery === 'file-only')
        throw failure(
          'native-failure',
          card.warning ?? 'This prompt exceeds safe clipboard limits. Use its saved PNG and Markdown files.',
          true,
          true,
          'clipboard-limit',
        );
      await this.validateArtifactContext(artifact, run.controller.signal);
      this.assertActive(run);
      const copy = await this.bridge.copyPromptExportBundle({
        sessionId: artifact.sessionId,
        bundleNumber,
        target,
      });
      if (!copy.ok) throw nativeFailure(copy.error, true);
      this.assertActive(run);
      const delivery = describeBundleDelivery(
        target,
        copy.value.placed,
        Boolean(artifact.grants.get(bundleNumber)?.pngFilename),
      );
      this.deliveryCompleted(bundleNumber, delivery.outcome, true, delivery.warning, false);
      this.activeRun = undefined;
      return { ok: true, sessionId: artifact.sessionId, bundleNumber };
    } catch (error) {
      if (run && this.activeRun === run && bundleNumber !== undefined)
        this.setCardState(bundleNumber, 'error', publicError(error).message);
      return this.resultError(error, run, selection);
    }
  }

  async prepareFreshFiles(selection?: PromptBundleSelection): Promise<PromptBundleControllerActionResult> {
    this.cancelPreload();
    return this.fresh(selectionNumber(selection), false);
  }

  /** Reuses a complete current export or prepares fresh local files for opt-in sharing. */
  async prepareHostedShare(): Promise<
    { ok: true; value: HostedShareArtifacts } | { ok: false; error: PromptBundleControllerError }
  > {
    if (this.activeRun)
      return {
        ok: false,
        error: failure('busy', 'Wait for the active prompt export to finish.', true).detail,
      };
    if (this.pendingCleanup) {
      const cleanup = await this.retryCleanup();
      if (!cleanup.ok) return cleanup as { ok: false; error: PromptBundleControllerError };
    }
    let reusable = false;
    let checkRun: ActiveRun | undefined;
    try {
      const artifact = this.latestArtifact;
      const plan = this.latestPlan;
      if (artifact && plan?.planId === artifact.planId) {
        checkRun = this.beginRun();
        this.emit({ error: undefined, progress: { phase: 'checking', message: 'Checking saved bundles' } });
        const metadata = await this.prepareMetadata(checkRun, undefined, true);
        this.assertActive(checkRun);
        reusable =
          !('kind' in metadata) &&
          artifact.projectPath === metadata.context.snapshot.projectPath &&
          artifact.projectId === metadata.context.snapshot.project.id &&
          artifact.collectionId === metadata.context.collectionId &&
          artifact.snapshotFingerprint === metadata.snapshotFingerprint &&
          artifact.grants.size === plan.plan.bundles.length &&
          plan.plan.bundles.every((bundle) => artifact.grants.has(bundle.number));
        if (reusable) {
          for (const bundle of plan.plan.bundles) {
            this.assertActive(checkRun);
            let read: WorkflowResult<PromptExportBundleContent> | undefined;
            try {
              read = await this.bridge.readPromptExportBundle({
                sessionId: artifact.sessionId,
                bundleNumber: bundle.number,
              });
            } catch {
              reusable = false;
              break;
            }
            this.assertActive(checkRun);
            const grant = artifact.grants.get(bundle.number)!;
            if (
              !read.ok ||
              read.value.bundleNumber !== bundle.number ||
              read.value.markdownFilename !== grant.markdownFilename ||
              !read.value.markdown ||
              (Boolean(grant.pngFilename) &&
                (read.value.pngFilename !== grant.pngFilename || !read.value.imageDataUrl))
            ) {
              reusable = false;
              break;
            }
          }
        }
        if (reusable) {
          const latest = await this.prepareMetadata(checkRun, undefined, true);
          this.assertActive(checkRun);
          reusable =
            !('kind' in latest) &&
            artifact.projectPath === latest.context.snapshot.projectPath &&
            artifact.projectId === latest.context.snapshot.project.id &&
            artifact.collectionId === latest.context.collectionId &&
            artifact.snapshotFingerprint === latest.snapshotFingerprint;
        }
        this.assertActive(checkRun);
        this.activeRun = undefined;
        this.emit({ progress: undefined });
      }
      if (!reusable) {
        const prepared = await this.fresh(undefined, false);
        if (!prepared.ok || !prepared.sessionId)
          return prepared as { ok: false; error: PromptBundleControllerError };
      }
      const currentArtifact = this.latestArtifact;
      const currentPlan = this.latestPlan;
      if (!currentArtifact || !currentPlan || currentArtifact.planId !== currentPlan.planId)
        throw failure(
          'native-failure',
          'The finalized local export is unavailable. Choose Rebuild bundles.',
          true,
        );
      return {
        ok: true,
        value: {
          title: currentPlan.plan.collectionName || 'Imnota prompt',
          sessionId: currentArtifact.sessionId,
          bundleNumbers: [...currentArtifact.grants.keys()].sort((left, right) => left - right),
          imageBundleNumbers: [...currentArtifact.grants.entries()]
            .filter(([, grant]) => Boolean(grant.pngFilename))
            .map(([bundleNumber]) => bundleNumber)
            .sort((left, right) => left - right),
        },
      };
    } catch (error) {
      return this.resultError(error, checkRun) as { ok: false; error: PromptBundleControllerError };
    }
  }

  private async fresh(
    requestedBundleNumber: number | undefined,
    copyAfterExport: boolean,
    copyTarget: WindowsCopyVariantId = 'rich',
    selectedIdentity?: SelectedBundleIdentity,
  ): Promise<PromptBundleControllerActionResult> {
    if (this.pendingCleanup) {
      const cleanup = await this.retryCleanup();
      if (!cleanup.ok) return cleanup;
    }
    let run: ActiveRun | undefined;
    try {
      run = this.beginRun();
      const { prepared, session } = await this.createFreshExport(run);
      this.assertActive(run);
      const bundleNumber = requestedBundleNumber ?? prepared.plan.bundles[0]?.number;
      const bundle = prepared.plan.bundles.find((item) => item.number === bundleNumber);
      if (!bundle)
        throw failure(
          'invalid-bundle',
          'That prompt number is not present in the latest saved collection. Review the refreshed prompt cards.',
          true,
          true,
        );
      if (selectedIdentity && !this.matchesSelectedBundle(selectedIdentity, prepared, bundle))
        throw this.changedSelectedBundleFailure();
      if (copyAfterExport) {
        if (bundle.delivery === 'file-only')
          throw failure(
            'native-failure',
            bundle.warning ??
              'This prompt exceeds safe clipboard limits. Use its saved PNG and Markdown files.',
            true,
            true,
            'clipboard-limit',
          );
        this.setCardState(bundle.number, 'copying');
        this.emit({
          progress: {
            phase: 'copying',
            bundleNumber: bundle.number,
            totalBundles: prepared.plan.bundles.length,
            message: `Copying Bundle ${bundle.number}`,
          },
        });
        const copy = await this.bridge.copyPromptExportBundle({
          sessionId: session.sessionId,
          bundleNumber: bundle.number,
          target: copyTarget,
        });
        if (!copy.ok) {
          const detail = nativeFailure(copy.error, true).detail;
          if (this.activeRun === run) this.setCardState(bundle.number, 'error', detail.message);
          throw new ControllerFailure(detail);
        }
        this.assertActive(run);
        const delivery = describeBundleDelivery(copyTarget, copy.value.placed, bundle.pictures.length > 0);
        this.deliveryCompleted(bundle.number, delivery.outcome, true, delivery.warning);
      }
      this.emit({
        progress: { phase: 'complete', bundleNumber, totalBundles: prepared.plan.bundles.length },
      });
      this.activeRun = undefined;
      return { ok: true, sessionId: session.sessionId, bundleNumber };
    } catch (error) {
      let reportedError = error;
      if (run?.session && !run.finalized) {
        try {
          await this.cleanupRun(run);
        } catch (cleanupError) {
          reportedError = cleanupError;
        }
      }
      return this.resultError(reportedError, run, requestedBundleNumber);
    }
  }

  private artifactSelection(selection: PromptBundleSelection): {
    artifact: PromptExportArtifact;
    bundleNumber: number;
  } {
    const artifact = this.latestArtifact;
    const bundleNumber = selectionNumber(selection);
    if (!artifact || bundleNumber === undefined || !artifact.grants.has(bundleNumber))
      throw failure(
        'invalid-bundle',
        'Prepare a fresh export before using this fallback action.',
        true,
        false,
      );
    if (typeof selection !== 'number') {
      if (selection.planId !== artifact.planId || selection.artifactSessionId !== artifact.sessionId)
        throw failure(
          'invalid-bundle',
          'These files belong to an older export session. Use the fallback on the latest prompt card.',
          true,
        );
    }
    return { artifact, bundleNumber };
  }

  private async nativeArtifactAction(
    selection: PromptBundleSelection,
    action: (
      sessionId: string,
      bundleNumber: number,
      validate: () => Promise<void>,
    ) => Promise<WorkflowResult<unknown>>,
    outcome: BundleDeliveryOutcome = 'files',
    opened?: 'files' | 'folder',
  ): Promise<PromptBundleControllerActionResult> {
    selection = this.withReusableArtifact(selection);
    if (this.activeRun) {
      const detail = failure('busy', 'Wait for the active prompt export to finish.', true).detail;
      return { ok: false, error: detail };
    }
    let run: ActiveRun | undefined;
    try {
      if (this.disposed)
        throw failure('disposed', 'The prompt export controller is no longer available.', false);
      // Fallbacks are usable before the first combined copy. Keep existing grants
      // after a copy failure so retries need not render everything again.
      if (typeof selection !== 'number' && !selection.artifactSessionId) {
        const selectedCard = selection;
        if (
          this.state.cards.length &&
          !this.state.cards.some(
            (card) => card.planId === selectedCard.planId && card.bundleNumber === selectedCard.bundleNumber,
          )
        )
          throw failure('invalid-bundle', 'Review the current prompt cards before copying.', true);
        const selectedIdentity = this.selectedBundleIdentity(selection);
        if (this.state.cards.length && !selectedIdentity)
          throw failure('invalid-bundle', 'Review the current prompt cards before copying.', true);
        const prepared = await this.fresh(selection.bundleNumber, false, 'rich', selectedIdentity);
        if (!prepared.ok) return prepared;
        selection = selection.bundleNumber;
      } else if (typeof selection === 'number' && !this.latestArtifact) {
        const prepared = await this.prepareFreshFiles(selection);
        if (!prepared.ok) return prepared;
      }
      const { artifact, bundleNumber } = this.artifactSelection(selection);
      run = this.beginRun();
      this.emit({
        error: undefined,
        noContentMessage: undefined,
        progress: {
          phase: 'copying',
          bundleNumber,
          message:
            outcome === 'opened'
              ? 'Opening generated files'
              : outcome === 'terminal'
                ? 'Copying for terminal'
                : `Copying ${outcome}`,
        },
      });
      this.setCardState(bundleNumber, 'copying');
      const metadata = await this.prepareMetadata(run, artifact, true);
      this.assertActive(run);
      if ('kind' in metadata || metadata.snapshotFingerprint !== artifact.snapshotFingerprint)
        throw failure(
          'content-changed',
          'The collection changed since these files were generated. Prepare fresh files before using this fallback.',
          true,
          true,
        );
      const actionRun = run;
      const validate = async () => {
        await this.validateArtifactContext(artifact, actionRun.controller.signal);
        this.assertActive(actionRun);
      };
      await validate();
      const result = await action(artifact.sessionId, bundleNumber, validate);
      if (!result.ok) throw nativeFailure(result.error, true);
      this.assertActive(run);
      this.deliveryCompleted(bundleNumber, outcome, outcome !== 'opened', undefined, false, opened);
      this.activeRun = undefined;
      return { ok: true, sessionId: artifact.sessionId, bundleNumber };
    } catch (error) {
      const number = selectionNumber(selection);
      if (run && this.activeRun === run && number !== undefined)
        this.setCardState(number, 'error', publicError(error).message, outcome === 'opened');
      return this.resultError(error, run, selection);
    }
  }

  /** Requires an explicit saved grant. Inspecting a handoff never prepares or replaces exports. */
  async inspectAgentHandoff(selection: PromptBundleActionRequest): Promise<AgentHandoffReviewResult> {
    if (this.activeRun)
      return {
        ok: false,
        error: failure('busy', 'Wait for the active prompt action to finish.', true).detail,
      };
    let run: ActiveRun | undefined;
    try {
      if (!selection.artifactSessionId || !this.bridge.getPromptExportAgentHandoff)
        throw failure('invalid-bundle', 'Prepare files before handing this bundle to an agent.', true);
      const { artifact, bundleNumber } = this.artifactSelection(selection);
      run = this.beginRun();
      this.emit({ error: undefined, progress: { phase: 'checking', message: 'Checking saved handoff' } });
      const handoff = unwrap(
        await this.bridge.getPromptExportAgentHandoff({ sessionId: artifact.sessionId, bundleNumber }),
      );
      this.assertActive(run);
      let freshness: AgentHandoffReview['freshness'] = 'unknown';
      try {
        const metadata = await this.prepareMetadata(run, artifact, true);
        freshness =
          'kind' in metadata || metadata.snapshotFingerprint !== artifact.snapshotFingerprint
            ? 'changed'
            : 'current';
      } catch (error) {
        this.assertActive(run);
        freshness = publicError(error).code === 'content-changed' ? 'changed' : 'unknown';
      }
      this.assertActive(run);
      this.activeRun = undefined;
      this.emit({ progress: undefined });
      const summary = artifact.handoffItems.get(bundleNumber)!;
      return {
        ok: true,
        value: { ...handoff, collectionName: artifact.collectionName, ...summary, freshness },
      };
    } catch (error) {
      return this.resultError(error, run, selection) as { ok: false; error: PromptBundleControllerError };
    }
  }

  /** Explicitly opens the selected saved files even when the collection has newer edits. */
  async openSavedFiles(selection: PromptBundleActionRequest): Promise<PromptBundleControllerActionResult> {
    if (this.activeRun)
      return {
        ok: false,
        error: failure('busy', 'Wait for the active prompt action to finish.', true).detail,
      };
    let run: ActiveRun | undefined;
    try {
      if (!selection.artifactSessionId || !this.bridge.getPromptExportAgentHandoff)
        throw failure('invalid-bundle', 'This saved handoff is unavailable. Prepare files again.', true);
      const { artifact, bundleNumber } = this.artifactSelection(selection);
      run = this.beginRun();
      unwrap(await this.bridge.getPromptExportAgentHandoff({ sessionId: artifact.sessionId, bundleNumber }));
      this.assertActive(run);
      for (const target of [
        ...(artifact.grants.get(bundleNumber)?.pngFilename ? ['png' as const] : []),
        'markdown' as const,
      ]) {
        unwrap(
          await this.bridge.openPromptExportBundle({ sessionId: artifact.sessionId, bundleNumber, target }),
        );
        this.assertActive(run);
      }
      this.activeRun = undefined;
      this.emit({ progress: undefined });
      return { ok: true, sessionId: artifact.sessionId, bundleNumber };
    } catch (error) {
      return this.resultError(error, run, selection);
    }
  }

  async copyMarkdown(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult> {
    selection = this.withReusableArtifact(selection);
    const hasGrant =
      typeof selection === 'number'
        ? this.latestArtifact?.grants.has(selection)
        : Boolean(selection.artifactSessionId);
    if (!hasGrant && this.bridge.copyPromptExportMarkdown) {
      let run: ActiveRun | undefined;
      try {
        if (
          typeof selection !== 'number' &&
          !this.state.cards.some(
            (card) => card.planId === selection.planId && card.bundleNumber === selection.bundleNumber,
          )
        )
          throw failure('invalid-bundle', 'Review the current prompt cards before copying.', true);
        const selectedIdentity = this.selectedBundleIdentity(selection);
        if (typeof selection !== 'number' && !selectedIdentity)
          throw failure('invalid-bundle', 'Review the current prompt cards before copying.', true);
        run = this.beginRun();
        const metadata = await this.prepareMetadata(run);
        if ('kind' in metadata) throw failure('no-content', metadata.message, true);
        // A metadata-only plan cannot reproduce splits discovered while encoding the visible cards.
        const visible = this.latestPlan;
        const prepared =
          visible && selectedIdentity && matchesSnapshot(visible, metadata)
            ? visible
            : this.planMetadata(metadata);
        const bundle = prepared.plan.bundles.find((item) => item.number === selectionNumber(selection));
        if (!bundle) {
          if (selectedIdentity) {
            this.latestPlan = prepared;
            this.emit({ cards: cardsForPlan(prepared) });
            throw this.changedSelectedBundleFailure();
          }
          throw failure('invalid-bundle', 'That prompt is no longer in the saved collection.', true);
        }
        if (selectedIdentity && !this.matchesSelectedBundle(selectedIdentity, prepared, bundle)) {
          this.latestPlan = prepared;
          this.emit({ cards: cardsForPlan(prepared) });
          throw this.changedSelectedBundleFailure();
        }
        await this.pipeline.verifyBundleContent(prepared, bundle, run.controller.signal, true);
        this.assertActive(run);
        // Content verification awaits native reads. Recheck the saved selection after
        // those reads so a concurrent save or navigation cannot copy earlier context.
        const latest = await this.readSavedContext(run.controller.signal);
        this.assertActive(run);
        if (
          latest.snapshot.projectPath !== metadata.context.snapshot.projectPath ||
          latest.collectionId !== metadata.context.collectionId ||
          latest.snapshot.projectRevision !== metadata.context.snapshot.projectRevision ||
          JSON.stringify(latest.snapshot.project) !== JSON.stringify(metadata.context.snapshot.project)
        )
          throw failure(
            'content-changed',
            'The collection changed. Copy again to use the latest version.',
            true,
          );
        // A failed write may leave a session reference on the card without a saved file.
        const markdown = bundle.reference ? markdownForBundle(prepared.input, bundle) : bundle.markdown;
        unwrap(await this.bridge.copyPromptExportMarkdown(markdown));
        this.assertActive(run);
        // Do not orphan a finalized artifact for the same content: replacing latestPlan
        // gives it a new random planId, which makes open()/copy treat it as stale.
        const artifact = this.latestArtifact;
        if (
          prepared !== visible &&
          (!artifact || artifact.snapshotFingerprint !== prepared.snapshotFingerprint)
        ) {
          this.latestPlan = prepared;
          this.emit({ cards: cardsForPlan(prepared) });
        }
        this.deliveryCompleted(bundle.number, 'markdown', true);
        this.activeRun = undefined;
        return { ok: true, bundleNumber: bundle.number };
      } catch (error) {
        return this.resultError(error, run, selection);
      }
    }
    return this.nativeArtifactAction(
      selection,
      (sessionId, bundleNumber) =>
        this.bridge.copyPromptExportBundle({ sessionId, bundleNumber, target: 'markdown' }),
      'markdown',
    );
  }

  copyImage(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult> {
    return this.nativeArtifactAction(
      selection,
      (sessionId, bundleNumber) =>
        this.bridge.copyPromptExportBundle({ sessionId, bundleNumber, target: 'image' }),
      'image',
    );
  }

  /** Plain text for an agent CLI: a short summary plus the quoted Markdown and PNG paths. */
  copyForTerminal(
    selection: PromptBundleSelection,
    wsl = false,
  ): Promise<PromptBundleControllerActionResult> {
    return this.nativeArtifactAction(
      selection,
      (sessionId, bundleNumber) =>
        this.bridge.copyPromptExportBundle({
          sessionId,
          bundleNumber,
          target: wsl ? 'terminal-wsl' : 'terminal',
        }),
      'terminal',
    );
  }

  copyPaths(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult> {
    return this.nativeArtifactAction(
      selection,
      (sessionId, bundleNumber) =>
        this.bridge.copyPromptExportBundle({ sessionId, bundleNumber, target: 'paths' }),
      'paths',
    );
  }

  openFiles(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult> {
    return this.nativeArtifactAction(
      selection,
      async (sessionId, bundleNumber, validate) => {
        if (this.latestArtifact?.grants.get(bundleNumber)?.pngFilename) {
          const png = await this.bridge.openPromptExportBundle({ sessionId, bundleNumber, target: 'png' });
          if (!png.ok) return png;
          await validate();
        }
        return this.bridge.openPromptExportBundle({ sessionId, bundleNumber, target: 'markdown' });
      },
      'opened',
      'files',
    );
  }

  async openFolder(): Promise<PromptBundleControllerActionResult> {
    let artifact = this.latestArtifact;
    let bundleNumber = artifact?.grants.keys().next().value as number | undefined;
    if (!artifact || bundleNumber === undefined) {
      const prepared = await this.fresh(undefined, false);
      if (!prepared.ok || !prepared.sessionId || prepared.bundleNumber === undefined) return prepared;
      artifact = this.latestArtifact;
      bundleNumber = prepared.bundleNumber;
    }
    if (!artifact)
      return this.resultError(
        failure('invalid-bundle', 'Prepare fresh files before opening the export folder.'),
      );
    return this.nativeArtifactAction(
      { planId: artifact.planId, artifactSessionId: artifact.sessionId, bundleNumber },
      (sessionId, selectedBundleNumber) =>
        this.bridge.openPromptExportBundle({
          sessionId,
          bundleNumber: selectedBundleNumber,
          target: 'folder',
        }),
      'opened',
      'folder',
    );
  }

  async loadPreview(selection: PromptBundleSelection): Promise<PromptBundleControllerActionResult> {
    if (this.activeRun) {
      const detail = failure('busy', 'Wait for the active prompt export to finish.', true).detail;
      return { ok: false, error: detail };
    }
    const bundleNumber = selectionNumber(selection);
    if (bundleNumber === undefined)
      return this.resultError(failure('invalid-bundle', 'Choose a prompt to preview.', true));
    const requestedBundle = this.bundleRequest(selection);
    const sequence = ++this.previewSequence;
    this.previewAbort?.abort();
    const controller = new AbortController();
    this.previewAbort = controller;
    try {
      const artifact = this.latestArtifact;
      const card = this.state.cards.find((item) => item.bundleNumber === bundleNumber);
      const requestedArtifact =
        typeof selection !== 'number' && selection.artifactSessionId
          ? this.artifactSelection(selection).artifact
          : undefined;
      if (card && !card.pictureNumbers.length)
        throw failure('invalid-bundle', 'This text-only prompt has no image preview.', true);
      const cardUsesArtifact =
        artifact &&
        card?.planId === artifact.planId &&
        card.artifactSessionId === artifact.sessionId &&
        artifact.grants.has(bundleNumber);
      if (artifact && (requestedArtifact || cardUsesArtifact)) {
        await this.validateArtifactContext(artifact, controller.signal);
        if (sequence !== this.previewSequence) throw cancelledFailure();
        const content = unwrap(
          await this.bridge.readPromptExportBundle({ sessionId: artifact.sessionId, bundleNumber }),
        );
        await this.validateArtifactContext(artifact, controller.signal);
        if (sequence !== this.previewSequence) throw cancelledFailure();
        this.emit({
          ...(this.previewFailure && this.state.error === this.previewFailure
            ? { error: undefined, progress: undefined }
            : {}),
          preview: {
            bundleNumber,
            dataUrl:
              content.imageDataUrl ??
              (() => {
                throw failure('invalid-bundle', 'This text-only prompt has no image preview.', true);
              })(),
            width: card?.width ?? 0,
            height: card?.height ?? 0,
          },
        });
        return { ok: true, sessionId: artifact.sessionId, bundleNumber };
      }
      const prepared = this.latestPlan;
      const bundle = prepared?.plan.bundles.find((item) => item.number === bundleNumber);
      if (!prepared || !bundle)
        throw failure('invalid-bundle', 'Open the sharing dialog again to prepare this preview.', true);
      const job = this.preloadJob;
      if (job) await job.ready;
      throwIfAborted(controller.signal);
      const cached =
        job?.settled?.planId === prepared.planId && job === this.preloadJob
          ? job.compositions.get(bundle.number)
          : undefined;
      if (cached) await this.pipeline.verifyBundleContent(prepared, bundle, controller.signal, true);
      const composition = cached ?? (await this.pipeline.compose(prepared, bundle, controller.signal));
      throwIfAborted(controller.signal);
      if (composition.kind === 'encoded-overflow')
        throw failure(
          'render-limit',
          'This preview needs a fresh split. Prepare the export files first.',
          true,
        );
      if (sequence !== this.previewSequence) throw cancelledFailure();
      this.emit({
        ...(this.previewFailure && this.state.error === this.previewFailure
          ? { error: undefined, progress: undefined }
          : {}),
        preview: {
          bundleNumber,
          dataUrl:
            composition.dataUrl ??
            (() => {
              throw failure('invalid-bundle', 'This text-only prompt has no image preview.', true);
            })(),
          width: composition.width,
          height: composition.height,
        },
      });
      return { ok: true, bundleNumber };
    } catch (error) {
      if (sequence !== this.previewSequence || controller.signal.aborted)
        return { ok: false, error: cancelledFailure().detail };
      const result = this.resultError(error, undefined, requestedBundle);
      if (!result.ok) this.previewFailure = result.error;
      return result;
    } finally {
      if (sequence === this.previewSequence) this.previewAbort = undefined;
    }
  }

  async cancel(): Promise<PromptBundleControllerActionResult> {
    this.cancelPreload();
    const run = this.activeRun;
    if (!run) return { ok: true };
    run.controller.abort();
    try {
      const result = await this.terminate(run, 'cancel');
      const finalized = unwrap(result);
      if (run.session) run.finalized = finalized;
      if (this.activeRun === run) {
        if (run.session && run.plan) this.applyArtifact(run.plan, run.session, finalized, new Map());
        const cards = this.settledCards();
        this.activeRun = undefined;
        this.emit({
          cards,
          progress: {
            phase: finalized.status === 'completed' ? 'complete' : 'cancelled',
            message:
              finalized.status === 'completed'
                ? 'Export completed before cancellation took effect.'
                : 'Export cancelled. Completed file pairs were kept.',
          },
        });
      }
      return { ok: true, sessionId: run.session?.sessionId };
    } catch (error) {
      let reportedError = error;
      if (run.session) {
        run.terminal = undefined;
        run.terminalKind = undefined;
        this.rememberPendingCleanup(run);
        reportedError = cleanupPendingFailure(error);
      }
      return this.resultError(reportedError, run);
    }
  }

  async retryCleanup(): Promise<PromptBundleControllerActionResult> {
    if (this.disposed)
      return {
        ok: false,
        error: failure('disposed', 'The prompt export controller is no longer available.', false).detail,
      };
    if (this.activeRun) {
      const detail = failure('busy', 'Wait for the active prompt export to finish.', true).detail;
      return { ok: false, error: detail };
    }
    const run = this.pendingCleanup;
    if (!run) {
      if (this.state.error?.code === 'cleanup-pending') this.emit({ error: undefined, progress: undefined });
      return { ok: true };
    }
    try {
      await this.cleanupRun(run);
      this.emit({
        cleanupPending: false,
        error: undefined,
        progress: {
          phase: 'cancelled',
          message: 'Export cleanup completed. Any complete file pairs were kept.',
        },
      });
      return { ok: true, sessionId: run.session?.sessionId };
    } catch (error) {
      return this.resultError(error);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPreload();
    this.previewSequence += 1;
    this.previewAbort?.abort();
    const cleanupRuns = new Set(
      [this.activeRun, this.pendingCleanup].filter((run): run is ActiveRun => Boolean(run)),
    );
    for (const run of cleanupRuns) {
      run.controller.abort();
      if (run.session && !run.finalized) void this.cleanupRun(run).catch(() => undefined);
    }
    this.activeRun = undefined;
    this.latestPlan = undefined;
    this.state = { cards: [], isOpen: false, cleanupPending: false };
    this.listeners.clear();
  }
}
