import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  shell,
  session,
  screen,
  Tray,
} from 'electron';
import { nativeClipboard } from './native-clipboard.js';
import {
  assertClipboardText,
  clipboardImage,
  nativeClipboardOwnerHandle,
  validateDecodedPromptPng,
} from './clipboard-input.js';
import { PersistenceDiagnostics, tracesPersistenceChannel } from './persistence-diagnostics.js';
import { inspectProjectFiles } from './project-integrity.js';
import { captureTrayTemplate } from './app-tray.js';
import { CAPTURE_SESSION_PARTITION, QuickCaptureWindow } from './quick-capture-window.js';
import { guardPendingCaptureQuit } from './quick-capture-quit.js';
import { commitQuickCapture } from './quick-capture-commit.js';
import { listWorkspaceProjects } from './project-list.js';
import {
  onboardingHandoffRoot,
  OnboardingHandoffWorkflow,
  promptHandoffRoot,
  TemporaryFileHandoffStore,
} from './onboarding-handoff.js';
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import type {
  ImagePayload,
  ProjectData,
  Annotation,
  ProjectSnapshot,
  ScreenshotRecord,
  WorkspaceSettings,
} from '../src/shared/types.js';
import type { AppearanceMode, PreferenceSettingsResult } from '../src/shared/preferences.js';
import { resolvePreferenceSettings } from '../src/shared/preference-settings.js';
import { DEFAULT_WORKSPACE_SETTINGS, resolveWorkspaceSettings } from '../src/shared/workspace-settings.js';
import type {
  ClipboardFormatsReport,
  ProjectWatchEvent,
  WindowsCopyVariantId,
} from '../src/shared/workflow-bridge.js';
import {
  DEFAULT_EXPORT_PREFERENCES,
  nowIso,
  portableFilename,
  sanitizeFilename,
  slugify,
} from '../src/shared/utils.js';
import { validateProject, parseProjectFile, annotationSchema, notesSchema } from '../src/shared/schema.js';
import {
  assertNoLinks,
  CommittedWriteError,
  isWithin,
  writeNewFiles,
  type CaptureWrittenFileIdentity,
} from './files.js';
import { persistSettings, trashApplicationFile, writeApplicationFile } from './application-persistence.js';
import { preventForeignNavigation } from './window-navigation.js';
import { ThumbnailCache, thumbnailSize } from './thumbnail-cache.js';
import { ensureCollection, migrateProjectWithBackup, screenshotPath } from './collections.js';
import { recoverScreenshotTrashTransactions, type ScreenshotTrashOperations } from './screenshot-trash.js';
import {
  discardScreenshotTransaction,
  recoverScreenshotTransactions,
  replayScreenshotTransaction,
  screenshotTransactionBaseline,
  type ScreenshotTransactionKind,
  type ScreenshotTransactionOperations,
  type ScreenshotTransactionWrite,
} from './screenshot-transactions.js';
import {
  commitScreenshotFileTransaction,
  nextProjectMutationTimestamp,
  prepareRecoveryRestoreTransaction,
} from './screenshot-transaction-adapter.js';
import { normalizeRecoveredProject } from './recovery.js';
import { clipboardContextHtml } from '../src/shared/clipboard-context.js';
import { UpdateController, UpdateFailure } from './update-controller.js';
import { discoverRelease, type ReleaseCandidate } from './releases.js';
import { createCiReleaseMetadataRequest } from './release-metadata-request.js';
import { prepareNativeUpdate } from './native-update.js';
import { createNativeUpdaterLoader } from './native-updater-loader.js';
import { detectMacHost, terminalUpdateArguments } from './terminal-update.js';
import { startMacUpdate, type MacUpdateSession } from './macos-update.js';
import { promptCollectionGrant, PromptBundleWorkflow } from './prompt-bundle-workflow.js';
import { HostedShareClient } from './hosted-share-client.js';
import { PromptBundleStore } from './prompt-bundle-store.js';
import { type OcrCropRect } from './windows-ocr.js';
import {
  validateFaultLaunch,
  validateFaultProfileBootstrap,
  bindFaultFixture,
} from './smoke-fault-ownership.js';
import type { OwnedSmokeFaultController } from './smoke-fault-controller.js';
import { ProjectWatchManager, createRealProjectWatch, projectRevisionForSource } from './project-watch.js';
import { workflowOutcome } from './workflow-errors.js';
import { IpcRouter } from './ipc-router.js';
import { registerCaptureIpc } from './ipc-capture.js';
import { registerProjectWatchIpc } from './ipc-project-watch.js';
import { registerHostedShareIpc } from './ipc-hosted-share.js';
import { registerPromptExportIpc } from './ipc-prompt-export.js';
import { registerPreferenceIpc } from './ipc-preferences.js';
import { registerSystemIpc } from './ipc-system.js';
import { registerContentIpc } from './ipc-content.js';
import { assertDecodableImageFile } from './image-dimensions.js';
import { importScreenshot } from './screenshot-import.js';
import { registerScreenshotIpc } from './ipc-screenshots.js';
import { registerProjectIpc } from './ipc-projects.js';
import { registerSettingsIpc } from './ipc-settings.js';
import { contracts, pathInput } from './ipc-contracts.js';
import { ContentPersistenceService } from './content-persistence.js';
import { contentItemRelativePaths } from './content-paths.js';
import { WorkspaceContentSearch } from './content-search.js';
import { LocalMcpServer } from './mcp-server.js';
import { runMcpStdio } from './mcp-stdio.js';
import { assertProjectPath as authorizeProjectPath } from './project-path.js';
import { preserveMixedProjectMetadata } from './content-project-metadata.js';
import { recoverContentTrashTransactions, type ContentTrashOperations } from './content-trash.js';
import { applyOpenDeleteRetention } from './recently-deleted.js';
import { ProjectSearchService } from './project-search.js';
import { BackupService } from './backup-service.js';
import { CaptureService, CaptureServiceError, type CapturedDisplayImage } from './capture-service.js';
import { listMacCaptureWindows, type MacCaptureHelperLocation } from './macos-capture-windows.js';
import {
  captureElectronWindowPng,
  captureMacWindowPng,
  captureSelectedImagePng,
} from './window-image-capture.js';
import type {
  CaptureDelaySeconds,
  CaptureDisplay,
  CaptureOverlayMode,
  CaptureRectangle,
} from '../src/shared/capture.js';
import { CAPTURE_OVERLAY_MODES, MAX_CAPTURE_DIMENSION, MAX_CAPTURE_PIXELS } from '../src/shared/capture.js';
import { LastCaptureRegionMemory, lastCaptureRegionForDisplay } from './last-capture-region.js';
import { identifiableCaptureWindows, type CaptureWindowCandidate } from './capture-windows.js';
import type { CaptureSourceDetails } from './capture-source.js';
import { sourceWindowFixtureTitle } from './source-window-fixture.js';
import { createScreenshotSource, type ScreenshotSource } from '../src/shared/source-context.js';
import { tryListWindowsCaptureWindows } from './windows-capture-windows.js';
import { NativeWorkflowError } from './workflow-errors.js';
import {
  CaptureOverlaySession,
  CaptureSelectionCoordinator,
  capturePointerGlobalPoint,
  closeCaptureOverlayWindows,
  createOverlayReadinessGuard,
  isCaptureOverlaySender,
  type CaptureOverlayFailure,
  type CaptureOverlayOutcome,
} from './capture-overlay-session.js';
import { CaptureDelaySession } from './capture-delay.js';
import {
  captureDelayHudWindowOptions,
  captureOverlayFreezeAppearance,
  captureOverlayWindowOptions,
  overlayCoversDisplay,
} from './capture-overlay-placement.js';
import {
  captureDisplayMetricsInvalidateSelection,
  captureDisplaysHaveStableGeometry,
  captureDisplayWithStableGeometry,
} from './capture-display-selection.js';
import { probeCaptureDisplays } from './capture-capability.js';
import { CaptureAdmissionGate, type CaptureAdmission } from './capture-admission.js';
import { CaptureGlobalShortcut, resolveCaptureGlobalShortcut } from './capture-global-shortcut.js';
import { onSuccessfulQuit, teardownTrayAfterSuccessfulQuit } from './tray-quit-lifecycle.js';
import { CaptureRequestQueue, type CaptureRequest } from './capture-request-queue.js';
import { assertCaptureCommitAdmission, readWithCaptureAdmission } from './capture-commit-guard.js';
import { syntheticCaptureColor } from './capture-smoke-contract.js';
import { mcpVerificationProfile } from './mcp-verification-profile.js';
import { requiresSingleInstanceLock } from './single-instance.js';
import { AGENT_ACCESS_OFF_MESSAGE, AGENT_ACCESS_PORT_IN_USE_MESSAGE } from './agent-access-messages.js';
import type { DamagedJournalReport } from './journal-quarantine.js';
import type { IpcMainInvokeEvent } from 'electron';

const releaseMetadataRequest = createCiReleaseMetadataRequest();

let mcpProfile: string | undefined;
let mcpVerificationWindows = 0;
try {
  mcpProfile = mcpVerificationProfile(process.env, process.argv);
  if (mcpProfile) {
    // Before ready, sessions, settings or diagnostics. This does not enable access or use smoke mode.
    for (const name of ['appData', 'userData', 'sessionData', 'logs', 'crashDumps'] as const)
      app.setPath(name, mcpProfile);
    app.on('browser-window-created', () => {
      mcpVerificationWindows++;
    });
  }
} catch {
  process.stderr.write('Invalid owned MCP verification profile.\n');
  process.exit(1);
}
try {
  validateFaultProfileBootstrap(process.env, app.getPath('temp'));
} catch (error) {
  process.stderr.write(`Invalid owned fault verification profile: ${String(error)}\n`);
  process.exit(1);
}

// Smoke never reads or writes the installed application's profile or caches.
if (process.env.IMNOTA_SMOKE === '1') {
  const profile = process.env.IMNOTA_SMOKE_USER_DATA;
  if (!profile || !path.isAbsolute(profile) || !existsSync(profile))
    throw new Error('Run smoke tests through scripts/smoke.mjs with an isolated profile.');
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  nativeTheme.themeSource = 'light';
}

const faultLaunch = await validateFaultLaunch({
  env: process.env,
  temporaryRoot: app.getPath('temp'),
  executable: process.execPath,
  asar: path.join(process.resourcesPath, 'app.asar'),
  version: app.getVersion(),
  packaged: app.isPackaged,
}).catch((error: unknown) => {
  // An owned verifier must fail at startup, not wait on Electron's error dialog.
  process.stderr.write(`Invalid owned fault verification candidate: ${String(error)}\n`);
  process.exit(1);
});
let smokeFaultController: OwnedSmokeFaultController | undefined;

// The lock is scoped to the profile selected above. A second interactive launch hands
// over to the running instance instead of writing to the same projects beside it.
const singleInstanceLocked = requiresSingleInstanceLock(process.argv, process.env);
const primaryInstance = !singleInstanceLocked || app.requestSingleInstanceLock();
if (!primaryInstance) {
  process.stderr.write('Imnota is already running. Switching to the open window.\n');
  app.quit();
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let quickCaptureAccess: QuickCaptureWindow | undefined;
let startupWindowCreated = false;
// Main-process-only, one-use approval for the disposable native smoke fixture.
let smokeBackupRestorePath: string | null = null;
let smokeProjectDeletionPath: string | null = null;
let updateController: UpdateController;
let projectWatchManager: ProjectWatchManager | undefined;
const contentSearch = new WorkspaceContentSearch();
let promptBundleWorkflow: PromptBundleWorkflow | undefined;
let onboardingHandoffWorkflow: OnboardingHandoffWorkflow | undefined;
let hostedShareClient: HostedShareClient | undefined;
let projectSearchService: ProjectSearchService | undefined;
let backupService: BackupService | undefined;
let contentPersistence: ContentPersistenceService;
let localMcpServer: LocalMcpServer | undefined;
let settings: WorkspaceSettings = { ...DEFAULT_WORKSPACE_SETTINGS };
/** `settings.json` keys from other builds, written back unchanged with every save. */
let retainedApplicationSettings: Record<string, unknown> = {};
let settingsReadError = false;
let preferenceSettingsResult: PreferenceSettingsResult = resolvePreferenceSettings(undefined, false);
let captureOverlay: {
  overlays: Array<{
    window: BrowserWindow;
    capture: CapturedDisplayImage;
    ready: boolean;
  }>;
  session: CaptureOverlaySession;
  selection: CaptureSelectionCoordinator;
  readiness: ReturnType<typeof createOverlayReadinessGuard>;
  displays: CaptureDisplay[];
  overlayCommit: 'save' | 'annotate';
  disposeDisplayListeners: () => void;
} | null = null;
let captureDelaySession: CaptureDelaySession | null = null;
let captureDelayHud: BrowserWindow | null = null;
const captureAdmissionGate = new CaptureAdmissionGate();
const lastCaptureRegionMemory = new LastCaptureRegionMemory();
const captureGlobalShortcut = new CaptureGlobalShortcut({
  register: (accelerator, callback) => globalShortcut.register(accelerator, callback),
  unregister: (accelerator) => globalShortcut.unregister(accelerator),
});
const captureRequests = new CaptureRequestQueue();
let pendingCapturePng: Buffer | null = null;
let appTray: Tray | null = null;
let lastOverlayCommit: 'save' | 'annotate' = 'save';
const CAPTURE_OVERLAY_READY_TIMEOUT_MS = 15_000;

function syncCaptureGlobalShortcut(): void {
  captureGlobalShortcut.sync(
    resolveCaptureGlobalShortcut({
      bindings: preferenceSettingsResult.settings.shortcuts.bindings,
      processPlatform: process.platform,
    }),
    () => {
      if (captureAdmissionGate.isOccupied()) return;
      requestCapture({ source: 'hotkey' });
    },
  );
}

function raiseMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function trayIcon(): Electron.NativeImage {
  const candidates = [
    path.join(app.getAppPath(), 'build', 'icon.png'),
    path.join(process.resourcesPath, 'icon.png'),
    path.join(__dirname, '../../build/icon.png'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return nativeImage.createFromPath(candidate);
  }
  return nativeImage.createEmpty();
}

function sendCaptureRequest(request: CaptureRequest): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  if (request.source === 'hotkey') mainWindow.webContents.send('workflow:capture:region-hotkey');
  else mainWindow.webContents.send('workflow:capture:tray', { mode: request.mode });
}

function requestCapture(request: CaptureRequest): void {
  const pending = captureRequests.request(request);
  if (pending) {
    sendCaptureRequest(pending);
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed())
    void createWindow()
      .then(() => syncCaptureGlobalShortcut())
      .catch(console.error);
}

function createAppTray(): void {
  if (appTray) return;
  const image = trayIcon();
  if (image.isEmpty()) return;
  appTray = new Tray(image);
  appTray.setToolTip('Imnota');
  appTray.setContextMenu(
    Menu.buildFromTemplate(
      captureTrayTemplate({
        windowCapture: process.platform === 'win32' || process.platform === 'darwin',
        onCapture: (mode) => requestCapture({ source: 'tray', mode }),
        onOpen: () => {
          if (!mainWindow || mainWindow.isDestroyed())
            void createWindow().then(() => syncCaptureGlobalShortcut());
          else raiseMainWindow();
        },
        onQuit: () => app.quit(),
        onPendingCaptures: () => {
          void quickCaptureAccess?.show(true).catch(console.error);
        },
      }),
    ),
  );
}

function assertLiveCaptureAdmission(event: IpcMainInvokeEvent, admission: CaptureAdmission): void {
  if (
    !captureAdmissionGate.isActive(admission) ||
    event.sender.isDestroyed() ||
    mainWindow?.isDestroyed() ||
    mainWindow?.webContents !== event.sender
  )
    throw new NativeWorkflowError('capture-cancelled', 'Screen capture cancelled.');
}

function resolvedWindowBackground(
  mode: AppearanceMode,
  systemDark = nativeTheme.shouldUseDarkColors,
): string {
  const theme = mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
  return theme === 'light' ? '#eceef2' : '#0b0d12';
}

async function atomicWrite(
  filePath: string,
  content: string | Uint8Array,
  captureIdentity?: CaptureWrittenFileIdentity,
): Promise<void> {
  await writeApplicationFile(
    filePath,
    content,
    {
      diagnostics,
      verification: smokeFaultController?.atomicVerification(filePath),
      recordSelfWrite: (target, source) => projectWatchManager?.recordSelfWrite(target, source),
      invalidate: (target) => {
        projectSearchService?.invalidateForPath(target);
        contentSearch.invalidatePath(target);
      },
    },
    captureIdentity,
  );
}

async function copyFile(filePath: string, targetPath: string): Promise<void> {
  await diagnostics.filesystem('copy', targetPath, async () => {
    await fs.copyFile(filePath, targetPath);
    projectWatchManager?.recordSelfWrite(targetPath, await fs.readFile(targetPath));
  });
  projectSearchService?.invalidateForPath(targetPath);
  contentSearch.invalidatePath(targetPath);
}

async function unlinkTracked(filePath: string): Promise<void> {
  await diagnostics.filesystem('unlink', filePath, async () => {
    await fs.unlink(filePath);
    projectWatchManager?.recordSelfDelete(filePath);
  });
  projectSearchService?.invalidateForPath(filePath);
  contentSearch.invalidatePath(filePath);
}

const screenshotTransactionOperations: ScreenshotTransactionOperations = {
  write: atomicWrite,
  writeNewFiles: (directory, files) =>
    diagnostics.filesystem('write', directory, () => writeNewFiles(directory, files)),
  unlink: unlinkTracked,
  removeDirectory: (target) =>
    diagnostics.filesystem('remove-directory', target, () => fs.rm(target, { recursive: true, force: true })),
  // Saves also sweep journals. Open normally quarantines first and shows the warning.
  damagedJournal: async (report) => {
    await diagnostics.record({
      category: 'integrity',
      action: 'save-journal-quarantined',
      phase: 'observed',
      target: report.quarantinedPath,
    });
  },
};

const screenshotTrashOperations: ScreenshotTrashOperations = {
  write: atomicWrite,
  unlink: unlinkTracked,
  removeDirectory: (target) =>
    diagnostics.filesystem('remove-directory', target, () => fs.rm(target, { recursive: true, force: true })),
};

const contentTrashOperations: ContentTrashOperations = {
  write: atomicWrite,
  unlink: unlinkTracked,
  removeDirectory: (target) =>
    diagnostics.filesystem('remove-directory', target, () => fs.rm(target, { recursive: true, force: true })),
};

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const diagnostics = new PersistenceDiagnostics(() => path.join(app.getPath('userData'), 'diagnostics'), {
  version: app.getVersion(),
  platform: process.platform,
});
const terminationMemory = {
  mainResidentBytes: () => process.memoryUsage.rss(),
  processMetrics: () => app.getAppMetrics(),
};
app.on('render-process-gone', (_event, _contents, details) => {
  void diagnostics.record({
    category: 'lifecycle',
    action: 'renderer-gone',
    phase: 'observed',
    termination: {
      details: { type: 'Tab', reason: details.reason, exitCode: details.exitCode },
      memory: terminationMemory,
    },
  });
});
app.on('child-process-gone', (_event, details) => {
  void diagnostics.record({
    category: 'lifecycle',
    action: 'child-process-gone',
    phase: 'observed',
    termination: {
      details: { type: details.type, reason: details.reason, exitCode: details.exitCode },
      memory: terminationMemory,
    },
  });
});

function applyInterfaceScale(): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.setZoomFactor(settings.interfaceScale);
}

async function persistApplicationSettings(
  nextSettings: WorkspaceSettings,
  nextPreferences = preferenceSettingsResult.settings,
): Promise<void> {
  if (settingsReadError)
    throw new Error(
      'Settings could not be read. Your existing settings are preserved. Restart Imnota after restoring access before saving changes.',
    );
  await persistSettings(nextSettings, nextPreferences, {
    filePath: settingsFile(),
    retained: retainedApplicationSettings,
    profile: preferenceSettingsResult.profile,
    write: atomicWrite,
    publish: (next, preferences) => {
      if (next.workspacePath !== settings.workspacePath) contentSearch.invalidate();
      const scaleChanged = next.interfaceScale !== settings.interfaceScale;
      settings = next;
      if (scaleChanged) applyInterfaceScale();
      preferenceSettingsResult = { ...preferenceSettingsResult, settings: preferences };
    },
    savePreference: (enabled, persist) =>
      localMcpServer ? localMcpServer.savePreference(enabled, persist) : persist(),
    syncShortcut: syncCaptureGlobalShortcut,
  });
}

function workspaceOrThrow(): string {
  if (!settings.workspacePath) throw new Error('Choose a workspace folder before opening a project.');
  return settings.workspacePath;
}

async function assertProjectPath(projectPath: string): Promise<string> {
  return authorizeProjectPath(settings.workspacePath, projectPath);
}

async function readProjectMetadata(projectPath: string): Promise<ProjectData> {
  await assertNoLinks(path.join(projectPath, 'project.json'));
  const raw = await fs.readFile(path.join(projectPath, 'project.json'), 'utf8');
  const source = parseProjectFile(JSON.parse(raw));
  const parsed = await migrateProjectWithBackup(projectPath, source, async () => {
    if (preferenceSettingsResult.settings.backups.enabled)
      await backupService!.createSnapshot(projectPath, 'migration');
  });
  return {
    ...parsed,
    exportPreferences: { ...DEFAULT_EXPORT_PREFERENCES, ...parsed.exportPreferences },
  };
}

async function readProject(projectPath: string): Promise<ProjectData> {
  const parsed = await readProjectMetadata(projectPath);
  const screenshots = await Promise.all(
    parsed.screenshots.map(async (shot) => {
      const descriptionPath = path.join(projectPath, shot.descriptionFile);
      await assertNoLinks(descriptionPath);
      const description = await fs.readFile(descriptionPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return shot.description;
        throw error;
      });
      return description === shot.description ? shot : { ...shot, description };
    }),
  );
  return {
    ...parsed,
    exportPreferences: { ...DEFAULT_EXPORT_PREFERENCES, ...parsed.exportPreferences },
    screenshots,
  };
}

async function readProjectMutationBaseline(projectPath: string): Promise<{
  project: ProjectData;
  projectRevision: string;
  projectSource: Buffer;
}> {
  const projectFile = path.join(projectPath, 'project.json');
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await fs.readFile(projectFile);
    const project = await readProject(projectPath);
    const after = await fs.readFile(projectFile);
    const beforeRevision = projectRevisionForSource(before);
    const projectRevision = projectRevisionForSource(after);
    if (beforeRevision === projectRevision) return { project, projectRevision, projectSource: after };
  }
  throw new Error('The project kept changing while the save was prepared. Wait for changes to settle.');
}

async function readOptionalFile(filePath: string): Promise<Buffer | null> {
  await assertNoLinks(filePath);
  return fs.readFile(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

async function assertProjectRevision(projectPath: string, expectedRevision: string): Promise<void> {
  const currentRevision = projectRevisionForSource(
    await fs.readFile(path.join(projectPath, 'project.json'), 'utf8'),
  );
  if (currentRevision !== expectedRevision)
    throw new Error('The project changed while the save was prepared. Reload it before saving again.');
}

function withSnapshotWarnings(snapshot: ProjectSnapshot, warnings: readonly string[]): ProjectSnapshot {
  const combined = [...(snapshot.warnings ?? []), ...warnings].filter(
    (warning, index, values) => values.indexOf(warning) === index,
  );
  return combined.length ? { ...snapshot, warnings: combined } : snapshot;
}

async function commitFileTransaction(
  projectPath: string,
  kind: ScreenshotTransactionKind,
  writes: ScreenshotTransactionWrite[],
  assertBaseline: () => Promise<void>,
): Promise<string[]> {
  const committed = await commitScreenshotFileTransaction(projectPath, {
    kind,
    writes,
    assertBaseline,
    operations: screenshotTransactionOperations,
  });
  return committed.warning ? [committed.warning] : [];
}

async function recoverNativeProjectTransactions(projectPath: string): Promise<{
  warnings: string[];
  recoveredDeletes: Array<{ undoToken: string; screenshotId: string }>;
  recoveredContentDeletes: Array<{ undoToken: string; itemId: string }>;
}> {
  const warnings: string[] = [];
  const recoveredDeletes: Array<{ undoToken: string; screenshotId: string }> = [];
  const recoveredContentDeletes: Array<{ undoToken: string; itemId: string }> = [];
  const damagedJournal =
    (subject: string, action: string) =>
    async (report: DamagedJournalReport): Promise<void> => {
      warnings.push(
        `${subject} was damaged and could not be read. It was moved aside so this project can open; nothing was deleted. Its files are kept in ${report.relativePath} inside the project folder.`,
      );
      await diagnostics.record({ category: 'integrity', action, phase: 'observed', target: projectPath });
    };
  const transactions = await recoverScreenshotTransactions(projectPath, {
    ...screenshotTransactionOperations,
    damagedJournal: damagedJournal('An interrupted save journal', 'save-journal-quarantined'),
  });
  await diagnostics.record({
    category: 'integrity',
    action: 'save-recovery-checked',
    phase: 'observed',
    target: projectPath,
    count: transactions.length,
  });
  for (const transaction of transactions) {
    if (transaction.warning) warnings.push(transaction.warning);
    if (!transaction.candidateAvailable) continue;
    const contentTransaction = transaction.kind.startsWith('content-');
    const choice = await dialog.showMessageBox(mainWindow!, {
      type: 'question',
      title: 'Recover interrupted save',
      message: `An interrupted ${contentTransaction ? 'content' : 'screenshot'} save was restored to its previous safe state.`,
      detail:
        'Restore replays the saved candidate. Keep saved project discards that candidate without replacing the current files.',
      buttons: ['Restore', 'Keep saved project', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
    if (choice.response === 2)
      throw new Error('Opening cancelled. The interrupted save remains recoverable.');
    if (choice.response === 0) {
      const replayed = await replayScreenshotTransaction(
        projectPath,
        transaction.token,
        screenshotTransactionOperations,
      );
      if (replayed.warning) warnings.push(replayed.warning);
    } else {
      await discardScreenshotTransaction(projectPath, transaction.token, screenshotTransactionOperations);
    }
  }

  const trash = await recoverScreenshotTrashTransactions(projectPath, {
    ...screenshotTrashOperations,
    damagedJournal: damagedJournal('A screenshot Undo journal', 'screenshot-undo-quarantined'),
  });
  await diagnostics.record({
    category: 'integrity',
    action: 'screenshot-undo-checked',
    phase: 'observed',
    target: projectPath,
    count: trash.length,
  });
  for (const transaction of trash) {
    if (transaction.warning) warnings.push(transaction.warning);
    if (transaction.undoAvailable)
      recoveredDeletes.push({
        undoToken: transaction.undoToken,
        screenshotId: transaction.screenshotId,
      });
  }
  const contentTrash = await recoverContentTrashTransactions(projectPath, {
    ...contentTrashOperations,
    damagedJournal: damagedJournal('A content Undo journal', 'content-undo-quarantined'),
  });
  await diagnostics.record({
    category: 'integrity',
    action: 'content-undo-checked',
    phase: 'observed',
    target: projectPath,
    count: contentTrash.length,
  });
  for (const transaction of contentTrash) {
    if (transaction.warning) warnings.push(transaction.warning);
    if (transaction.undoAvailable)
      recoveredContentDeletes.push({
        undoToken: transaction.undoToken,
        itemId: transaction.itemId,
      });
  }
  // Retention runs after recovery so only journals already settled as committed deletes are
  // eligible. Validation failures preserve the journal; cleanup failures retain expired remnants for inspection.
  const retention = await applyOpenDeleteRetention(projectPath, {
    screenshots: screenshotTrashOperations,
    content: contentTrashOperations,
  });
  await diagnostics.record({
    category: 'integrity',
    action: 'delete-retention-applied',
    phase: retention.failures.length ? 'failed' : 'observed',
    target: projectPath,
    count: retention.pruned,
    ...(retention.failures.length ? { error: retention.failures[0] } : {}),
  });
  warnings.push(...retention.warnings);
  return {
    warnings,
    recoveredDeletes: recoveredDeletes.filter((item) => !retention.retired.has(item.undoToken)),
    recoveredContentDeletes: recoveredContentDeletes.filter((item) => !retention.retired.has(item.undoToken)),
  };
}

function imageType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
}

function dataUrlFromBuffer(buffer: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(buffer).toString('base64')}`;
}

const thumbnailCache = new ThumbnailCache(async (filePath) => {
  await assertDecodableImageFile(filePath, 'This image');
  const image = nativeImage.createFromPath(filePath);
  if (image.isEmpty()) throw new Error('The image preview could not be loaded.');
  return image.resize({ ...thumbnailSize(image.getSize()), quality: 'good' }).toDataURL();
});
async function makeSnapshotAttempt(projectPath: string): Promise<ProjectSnapshot> {
  const project = await readProject(projectPath);
  const thumbnails: Record<string, string> = {};
  const warnings: string[] = [];
  await Promise.all(
    project.screenshots.map(async (shot) => {
      try {
        const filePath = screenshotPath(projectPath, shot);
        await assertNoLinks(filePath);
        const stat = await fs.stat(filePath);
        thumbnails[shot.id] = await thumbnailCache.get(filePath, stat);
      } catch {
        warnings.push(`Preview unavailable for ${shot.originalFilename}.`);
      }
    }),
  );
  await Promise.all(
    (project.contentItems ?? [])
      .filter((item) => item.kind === 'drawing')
      .map(async (item) => {
        try {
          const relative = contentItemRelativePaths(item).image!;
          const filePath = path.join(projectPath, relative);
          await assertNoLinks(filePath);
          const stat = await fs.stat(filePath);
          thumbnails[item.id] = await thumbnailCache.get(filePath, stat);
        } catch {
          warnings.push(`Preview unavailable for ${item.title}.`);
        }
      }),
  );
  const recoveryPath = path.join(projectPath, '.imnota-recovery.json');
  const recoveryStat = await fs.stat(recoveryPath).catch(() => null);
  return {
    projectPath,
    project,
    thumbnails,
    recoveryFound: Boolean(recoveryStat),
    warnings: warnings.length ? warnings : undefined,
  };
}

async function makeSnapshot(projectPath: string): Promise<ProjectSnapshot> {
  const projectFile = path.join(projectPath, 'project.json');
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await fs.readFile(projectFile, 'utf8');
    const snapshot = await makeSnapshotAttempt(projectPath);
    const after = await fs.readFile(projectFile, 'utf8');
    const beforeRevision = projectRevisionForSource(before);
    const projectRevision = projectRevisionForSource(after);
    if (beforeRevision === projectRevision) return { ...snapshot, projectRevision };
  }
  throw new Error('The project kept changing while its snapshot was prepared. Wait and try again.');
}

async function openWithRecovery(projectPath: string, forcedChoice?: 'restore'): Promise<ProjectSnapshot> {
  const nativeRecovery = await recoverNativeProjectTransactions(projectPath);
  const decorateSnapshot = (snapshot: ProjectSnapshot, warnings: readonly string[] = []) => {
    const withWarnings = withSnapshotWarnings(snapshot, [...nativeRecovery.warnings, ...warnings]);
    return {
      ...withWarnings,
      ...(nativeRecovery.recoveredDeletes.length
        ? { recoveredDeletes: nativeRecovery.recoveredDeletes }
        : {}),
      ...(nativeRecovery.recoveredContentDeletes.length
        ? { recoveredContentDeletes: nativeRecovery.recoveredContentDeletes }
        : {}),
    };
  };
  const inspectSnapshot = async (snapshot: ProjectSnapshot) => {
    const integrityWarnings = await inspectProjectFiles(projectPath, snapshot.project, (target, error) =>
      diagnostics.record({
        category: 'integrity',
        action: 'file-unavailable',
        phase: 'observed',
        target,
        error,
      }),
    );
    return withSnapshotWarnings(snapshot, integrityWarnings);
  };
  const snapshot = decorateSnapshot(await makeSnapshot(projectPath));
  const recoveryPath = path.join(projectPath, '.imnota-recovery.json');
  if (!snapshot.recoveryFound) return inspectSnapshot(snapshot);
  const recoverySource = await readOptionalFile(recoveryPath);
  if (!recoverySource) throw new Error('Recovery data disappeared while the project was opened.');
  const expectedProjectRevision = snapshot.projectRevision;
  if (!expectedProjectRevision) throw new Error('Recovery snapshot has no project revision.');
  const projectSource = await fs.readFile(path.join(projectPath, 'project.json'));
  if (projectRevisionForSource(projectSource) !== expectedProjectRevision)
    throw new Error('The project changed while recovery was prepared. Reopen it and try again.');
  let preparedRestore: Awaited<ReturnType<typeof prepareRecoveryRestoreTransaction>>;
  try {
    const recovery = z
      .object({
        project: z.unknown(),
        annotations: z.record(z.string(), z.array(annotationSchema)),
        notes: z.record(z.string(), notesSchema).optional(),
      })
      .parse(JSON.parse(recoverySource.toString('utf8')));
    const recoveryProject = parseProjectFile(recovery.project);
    if (recoveryProject.id !== snapshot.project.id)
      throw new Error('Recovery belongs to a different project. Your files were not changed.');
    const recoveredProject = validateProject({
      ...normalizeRecoveredProject(snapshot.project, recoveryProject, recovery.notes),
      updatedAt: nextProjectMutationTimestamp(snapshot.project.updatedAt),
    });
    preparedRestore = await prepareRecoveryRestoreTransaction(projectPath, {
      currentProject: snapshot.project,
      recoveredProject,
      projectSource,
      recoverySource,
      annotations: recovery.annotations,
    });
  } catch (error) {
    if (forcedChoice === 'restore') throw error;
    const choice = await dialog.showMessageBox(mainWindow!, {
      type: 'warning',
      title: 'Recovery could not be prepared',
      message: 'The interrupted edits could not be restored.',
      detail:
        'Keep the last saved project and preserve the recovery bytes in a separate file, or cancel without changing any files.',
      buttons: ['Keep saved project', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice.response !== 0) throw new Error('Opening cancelled. Recovery data is unchanged.');
    const backup = `.imnota-recovery-damaged-${crypto.randomUUID()}.json`;
    await writeNewFiles(projectPath, [{ name: backup, content: recoverySource }]);
    const currentRecovery = await readOptionalFile(recoveryPath);
    if (
      !(await fs.readFile(path.join(projectPath, 'project.json'))).equals(projectSource) ||
      !currentRecovery?.equals(recoverySource)
    )
      throw new Error(
        'The project or recovery changed while awaiting confirmation. Reopen it and try again.',
      );
    await unlinkTracked(recoveryPath);
    return inspectSnapshot(
      decorateSnapshot(await makeSnapshot(projectPath), [
        `Recovery could not be restored. Its bytes are preserved in ${backup}.`,
      ]),
    );
  }
  const choice =
    forcedChoice === 'restore'
      ? { response: 0 }
      : await dialog.showMessageBox(mainWindow!, {
          type: 'question',
          title: 'Recover interrupted work',
          message: 'An interrupted editing session was found.',
          detail:
            'Restore its descriptions and annotations, or keep the last saved project. Recovery data will be preserved as .imnota-recovery-backup.json.',
          buttons: ['Restore edits', 'Keep saved project', 'Cancel'],
          defaultId: 0,
          cancelId: 2,
        });
  if (choice.response === 2) throw new Error('Opening cancelled. Recovery data is unchanged.');
  const recoveryBackupPath = path.join(projectPath, '.imnota-recovery-backup.json');
  const warnings: string[] = [];
  if (choice.response === 0) {
    warnings.push(
      ...(await commitFileTransaction(
        projectPath,
        'recovery-restore',
        preparedRestore.writes,
        preparedRestore.assertBaseline,
      )),
    );
  } else {
    await preparedRestore.assertBaseline();
    await atomicWrite(recoveryBackupPath, recoverySource);
    await unlinkTracked(recoveryPath);
  }
  return inspectSnapshot(decorateSnapshot(await makeSnapshot(projectPath), warnings));
}

async function uniqueProjectFolder(workspace: string, name: string): Promise<string> {
  const base = portableFilename(slugify(name));
  let folder = path.join(workspace, base);
  let n = 2;
  while (existsSync(folder)) folder = path.join(workspace, `${base}-${n++}`);
  return folder;
}

async function uniqueStoredName(projectPath: string, original: string): Promise<string> {
  const ext = path.extname(original).toLowerCase() || '.png';
  const base = sanitizeFilename(portableFilename(path.basename(original, ext)), 'screenshot');
  const project = await readProject(projectPath);
  const existing = new Set(project.screenshots.map((s) => s.storedFilename));
  const occupied = (candidate: string) =>
    existing.has(candidate) ||
    project.collections.some(
      (collection) =>
        existsSync(path.join(projectPath, 'collections', collection.id, 'screenshots', candidate)) ||
        existsSync(
          path.join(projectPath, 'collections', collection.id, 'annotations', `${candidate}.json`),
        ) ||
        existsSync(path.join(projectPath, 'collections', collection.id, 'descriptions', `${candidate}.md`)),
    );
  let candidate = portableFilename(`${String(existing.size + 1).padStart(3, '0')}-${base}${ext}`);
  let n = 2;
  while (occupied(candidate))
    candidate = portableFilename(`${String(existing.size + 1).padStart(3, '0')}-${base}-${n++}${ext}`);
  return candidate;
}

function contentRevision(description: string, annotationsJson: string): string {
  return createHash('sha256').update(description).update('\0').update(annotationsJson).digest('hex');
}

function nextScreenshotPosition(project: ProjectData, collectionId: string): number {
  return (
    Math.max(
      -1,
      ...project.screenshots
        .filter((screenshot) => screenshot.collectionId === collectionId)
        .map((screenshot) => screenshot.position),
      ...(project.contentItems ?? [])
        .filter((item) => item.collectionId === collectionId)
        .map((item) => item.position),
    ) + 1
  );
}

async function readScreenshotFiles(projectPath: string, screenshot: ScreenshotRecord) {
  const annotationPath = path.join(projectPath, screenshot.annotationFile);
  const descriptionPath = path.join(projectPath, screenshot.descriptionFile);
  const [annotationSource, descriptionSource] = await Promise.all([
    readOptionalFile(annotationPath),
    readOptionalFile(descriptionPath),
  ]);
  for (const [target, source] of [
    [annotationPath, annotationSource],
    [descriptionPath, descriptionSource],
  ] as const) {
    if (source === null)
      await diagnostics.record({
        category: 'integrity',
        action: 'sidecar-missing',
        phase: 'observed',
        target,
        error: { code: 'ENOENT' },
      });
  }
  const annotationsJson = annotationSource?.toString('utf8') ?? '[]';
  const description = descriptionSource?.toString('utf8') ?? screenshot.description;
  return {
    annotationSource,
    annotationsJson,
    description,
    descriptionSource,
    revision: contentRevision(description, annotationsJson),
  };
}

/** Source info is recorded only while the user's setting is on; nothing leaves the device. */
function recordedSource(source: () => ScreenshotSource): ScreenshotSource | undefined {
  return preferenceSettingsResult.settings.promptExport.includeSourceContext ? source() : undefined;
}

const withSource = (source: ScreenshotSource | undefined) => (source ? { source } : {});

async function importOne(
  projectPath: string,
  sourcePath: string,
  originalFilename = path.basename(sourcePath),
  collectionId?: string,
): Promise<string[]> {
  return importScreenshot(
    {
      assertProjectRevision,
      commitFileTransaction,
      discardFileTransaction: (target, token) =>
        discardScreenshotTransaction(target, token, screenshotTransactionOperations),
      nextScreenshotPosition,
      readProjectMutationBaseline,
      uniqueStoredName,
    },
    projectPath,
    sourcePath,
    originalFilename,
    collectionId,
    recordedSource(() => createScreenshotSource({ via: 'import', now: new Date() })),
  );
}

async function loadImage(projectPath: string, screenshot: ScreenshotRecord): Promise<ImagePayload> {
  const filePath = screenshotPath(projectPath, screenshot);
  await assertNoLinks(filePath);
  if (!isWithin(projectPath, filePath)) throw new Error('Image path is outside the project.');
  await assertDecodableImageFile(filePath, screenshot.originalFilename);
  const image = nativeImage.createFromPath(filePath);
  if (image.isEmpty()) throw new Error('The screenshot could not be loaded.');
  const buffer = await fs.readFile(filePath);
  return {
    filename: screenshot.storedFilename,
    dataUrl: dataUrlFromBuffer(buffer, imageType(screenshot.storedFilename)),
    width: image.getSize().width,
    height: image.getSize().height,
  };
}

async function copyTextToClipboard(text: string): Promise<void> {
  assertClipboardText(text);
  await nativeClipboard.writeText(text);
}

function cropPngForOcr(png: Uint8Array, crop: OcrCropRect): Uint8Array {
  const image = nativeImage.createFromBuffer(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  if (image.isEmpty()) throw new Error('OCR source image could not be decoded.');
  const cropped = image.crop(crop);
  if (cropped.isEmpty()) throw new Error('OCR crop could not be prepared.');
  return cropped.toPNG();
}

async function copyImageToClipboard(imageDataUrl: string): Promise<void> {
  await nativeClipboard.writeImage(clipboardImage(imageDataUrl));
}

function clipboardOwnerHandle(): Buffer {
  const owner = BrowserWindow.getFocusedWindow() ?? mainWindow;
  return nativeClipboardOwnerHandle(owner);
}

async function copyBundleToClipboard(
  markdown: string,
  imageDataUrl: string,
  filePaths: readonly string[] = [],
  variant: WindowsCopyVariantId = 'rich',
): Promise<ClipboardFormatsReport> {
  const image = clipboardImage(imageDataUrl);
  const html = clipboardContextHtml(markdown);
  if (variant === 'rich') return nativeClipboard.writeContext(markdown, html, image);
  if (process.platform === 'darwin')
    return nativeClipboard.writeMacFiles(filePaths, variant === 'files-rich');
  return nativeClipboard.writeWindowsFiles(
    clipboardOwnerHandle(),
    filePaths,
    variant === 'files-rich' ? { text: markdown, html, image } : undefined,
  );
}

function captureSelectedWindowPng(windowId: string, selection: CaptureRectangle): Promise<Buffer | null> {
  if (process.platform === 'darwin') return captureMacWindowPng(windowId);
  if (process.platform !== 'win32') return Promise.resolve(null);
  const scaleFactor = screen.getDisplayMatching(selection).scaleFactor;
  return captureElectronWindowPng(windowId, selection, scaleFactor, (options) =>
    desktopCapturer.getSources(options),
  );
}

function captureService(): CaptureService {
  return new CaptureService({
    physicalDisplaySize: (display) => {
      // Bounds are DIP. Windows has an Electron conversion API; other supported
      // platforms expose the physical scale factor directly on Display.
      const physical =
        process.platform === 'win32'
          ? screen.dipToScreenRect(null, display.bounds)
          : {
              width: Math.round(display.bounds.width * display.scaleFactor),
              height: Math.round(display.bounds.height * display.scaleFactor),
            };
      return { width: physical.width, height: physical.height };
    },
    getSources: async (options) => {
      // This deliberately has two gates: it cannot be enabled outside the
      // disposable native smoke profile and it synthesizes every pixel itself.
      if (process.env.IMNOTA_SMOKE === '1' && process.env.IMNOTA_SMOKE_CAPTURE_SOURCE === 'synthetic') {
        // Exercise the same full-resolution validation path as a desktop
        // source. The disposable smoke profile synthesizes these pixels.
        const width = options.thumbnailSize.width;
        const height = options.thumbnailSize.height;
        return screen
          .getAllDisplays()
          .sort((left, right) => left.id - right.id)
          .map((display, displayIndex) => {
            const bitmap = Buffer.alloc(width * height * 4);
            for (let y = 0; y < height; y += 1) {
              for (let x = 0; x < width; x += 1) {
                const color = syntheticCaptureColor(displayIndex, x, y);
                const offset = (y * width + x) * 4;
                bitmap[offset] = color.blue;
                bitmap[offset + 1] = color.green;
                bitmap[offset + 2] = color.red;
                bitmap[offset + 3] = color.alpha;
              }
            }
            return {
              display_id: String(display.id),
              thumbnail: nativeImage.createFromBitmap(bitmap, { width, height }),
            };
          });
      }
      return desktopCapturer.getSources(options);
    },
    createImage: (png) => nativeImage.createFromBuffer(png),
    createBitmapImage: (bitmap, size) => nativeImage.createFromBitmap(bitmap, size),
  });
}

async function smokeDesktopCaptureCapability(): Promise<{
  windowCandidateCount: number;
  displays: Array<{
    displayId: number;
    bounds: CaptureRectangle;
    scaleFactor: number;
    sourcePixels: { width: number; height: number };
    cropDip: CaptureRectangle;
    cropPixels: { width: number; height: number };
  }>;
}> {
  if (
    process.env.IMNOTA_SMOKE !== '1' ||
    process.env.IMNOTA_SMOKE_CAPTURE_CAPABILITY !== 'real-memory-only' ||
    process.env.IMNOTA_SMOKE_CAPTURE_SOURCE === 'synthetic'
  )
    throw new Error(
      'The real capture capability probe requires the isolated smoke profile and explicit opt-in.',
    );
  const service = captureService();
  const displays = screen.getAllDisplays();
  const capability = await probeCaptureDisplays(displays, {
    capture: (display) =>
      captureDisplayWithStableGeometry(
        display,
        (target) => service.captureDisplay(target),
        () => screen.getAllDisplays(),
      ),
    crop: (source, selection) => service.crop(source, selection),
    // Source and crop buffers are intentionally neither persisted nor returned.
    decodeCrop: (png) => nativeImage.createFromBuffer(png),
  });
  return { ...capability, windowCandidateCount: (await listIdentifiableCaptureWindows(displays)).length };
}

function cancelCaptureDelay(): void {
  captureDelaySession?.cancel();
}

async function closeCaptureDelayHud(): Promise<void> {
  const hud = captureDelayHud;
  captureDelayHud = null;
  if (!hud || hud.isDestroyed()) return;
  await new Promise<void>((resolve) => {
    if (hud.isDestroyed()) {
      resolve();
      return;
    }
    hud.once('closed', () => resolve());
    hud.close();
  });
}

function isCaptureDelayHudSender(event: IpcMainInvokeEvent): boolean {
  return Boolean(
    captureDelayHud &&
    !captureDelayHud.isDestroyed() &&
    event.sender.id === captureDelayHud.webContents.id &&
    event.senderFrame === event.sender.mainFrame,
  );
}

async function openCaptureDelayHud(displayBounds: CaptureRectangle): Promise<BrowserWindow | null> {
  await closeCaptureDelayHud();
  try {
    const placement = captureDelayHudWindowOptions(displayBounds);
    const window = new BrowserWindow({
      ...placement,
      useContentSize: true,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: true,
      hasShadow: true,
      backgroundColor: '#00000000',
      webPreferences: {
        partition: CAPTURE_SESSION_PARTITION,
        preload: path.join(__dirname, 'capture-overlay-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    window.setAlwaysOnTop(true, 'status');
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (navigation) => navigation.preventDefault());
    captureDelayHud = window;
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl) await window.loadURL(new URL('capture-overlay.html?countdown=1', `${devUrl}/`).toString());
    else
      await window.loadFile(path.join(__dirname, '../../dist/capture-overlay.html'), {
        query: { countdown: '1' },
      });
    if (captureDelayHud !== window || window.isDestroyed()) return null;
    window.showInactive();
    return window;
  } catch {
    await closeCaptureDelayHud();
    return null;
  }
}

function settleCaptureOverlay(
  selection: CaptureRectangle | null,
  mode: CaptureOverlayMode = 'region',
  windowId: string | null = null,
): void {
  const active = captureOverlay;
  if (!active || !active.session.settle(selection, mode, windowId)) return;
  captureOverlay = null;
  active.readiness.dispose();
  active.disposeDisplayListeners();
  closeCaptureOverlayWindows(active.overlays.map(({ window }) => window));
}

function retakeCaptureAfterDelay(delaySeconds: CaptureDelaySeconds): void {
  const active = captureOverlay;
  if (!active || !active.session.retake(delaySeconds)) return;
  captureOverlay = null;
  active.readiness.dispose();
  active.disposeDisplayListeners();
  closeCaptureOverlayWindows(active.overlays.map(({ window }) => window));
}

function failCaptureOverlay(reason: CaptureOverlayFailure = 'not-ready'): void {
  const active = captureOverlay;
  if (!active || !active.session.fail(reason)) return;
  captureOverlay = null;
  active.readiness.dispose();
  active.disposeDisplayListeners();
  closeCaptureOverlayWindows(active.overlays.map(({ window }) => window));
}

function broadcastCaptureSelection(): void {
  const active = captureOverlay;
  if (!active) return;
  const state = active.selection.current();
  for (const overlay of active.overlays)
    if (!overlay.window.isDestroyed()) overlay.window.webContents.send('capture-overlay:selection', state);
}

function captureOverlayIds(): number[] | undefined {
  return captureOverlay?.overlays.map(({ window }) => window.webContents.id);
}

function captureOverlayGeometryIsStable(active: NonNullable<typeof captureOverlay>): boolean {
  return captureDisplaysHaveStableGeometry(active.displays, screen.getAllDisplays());
}

function macCaptureHelperLocation(): MacCaptureHelperLocation {
  return {
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    sourcePath: path.join(__dirname, '../../native/macos-capture-helper.swift'),
  };
}

async function listIdentifiableCaptureWindows(
  displays: readonly CaptureDisplay[],
): Promise<CaptureWindowCandidate[]> {
  const synthetic = process.env.IMNOTA_SMOKE_CAPTURE_SOURCE === 'synthetic';
  const fixtureTitle = sourceWindowFixtureTitle();
  if (synthetic && !fixtureTitle) return [];
  // macOS lists windows through a bundled read-only WindowServer helper; a failure
  // leaves Area and Display available and Window mode explains it cannot identify windows.
  const windows =
    process.platform === 'darwin'
      ? await listMacCaptureWindows(macCaptureHelperLocation(), process.pid, displays).catch(
          (error: unknown) => {
            // A synthetic fixture must expose provider failures instead of looking like an absent window.
            if (fixtureTitle) throw error;
            return [];
          },
        )
      : identifiableCaptureWindows(
          tryListWindowsCaptureWindows((rect) => screen.screenToDipRect(null, rect)),
          displays,
        );
  return synthetic ? windows.filter((window) => window.title === fixtureTitle) : windows;
}

async function chooseCaptureRegion(
  captures: readonly CapturedDisplayImage[],
  windows: readonly CaptureWindowCandidate[] = [],
  initialMode: CaptureOverlayMode = 'region',
): Promise<CaptureOverlayOutcome> {
  if (captureOverlay) throw new Error('A screen capture is already in progress.');
  if (!captures.length) throw new Error('No display capture is available.');
  const displays = captures.map(({ display }) => display);
  const session = new CaptureOverlaySession();
  const readiness = createOverlayReadinessGuard(() => failCaptureOverlay(), CAPTURE_OVERLAY_READY_TIMEOUT_MS);
  const selection = new CaptureSelectionCoordinator(displays, windows);
  if (initialMode !== 'region') {
    const pointerDisplayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
    selection.setMode(initialMode, pointerDisplayId);
  }
  const overlays: Array<{ window: BrowserWindow; capture: CapturedDisplayImage; ready: boolean }> = [];
  try {
    for (const capture of captures) {
      const displayBounds = capture.display.bounds;
      // Windows fullscreen windows ignore explicit coordinates and jump to the
      // primary display. Exact frameless bounds keep one overlay on each screen.
      const placement = captureOverlayWindowOptions(displayBounds, process.platform);
      const window = new BrowserWindow({
        ...placement,
        ...captureOverlayFreezeAppearance(),
        useContentSize: true,
        show: false,
        frame: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        webPreferences: {
          partition: CAPTURE_SESSION_PARTITION,
          preload: path.join(__dirname, 'capture-overlay-preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
        },
      });
      window.setAlwaysOnTop(true, 'screen-saver');
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      if (!placement.fullscreen) window.setBounds(displayBounds);
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event) => event.preventDefault());
      window.once('closed', () => failCaptureOverlay());
      window.once('unresponsive', () => failCaptureOverlay());
      window.webContents.once('render-process-gone', () => failCaptureOverlay());
      window.webContents.once('did-fail-load', () => failCaptureOverlay());
      window.webContents.once('did-finish-load', () => {
        const active = captureOverlay;
        if (!active?.overlays.some((candidate) => candidate.window === window) || window.isDestroyed())
          return;
        const remembered = lastCaptureRegionMemory.peek();
        window.webContents.send('capture-overlay:payload', {
          displayId: capture.display.id,
          displayBounds,
          imageDataUrl: `data:image/png;base64,${capture.png.toString('base64')}`,
          lastRegion: lastCaptureRegionForDisplay(remembered, capture.display),
          lastRegionAvailable: remembered !== null,
          quickAccess: quickCaptureAccess?.enabled ?? false,
        });
      });
      overlays.push({ window, capture, ready: false });
    }
  } catch {
    readiness.dispose();
    closeCaptureOverlayWindows(overlays.map(({ window }) => window));
    throw new CaptureServiceError(
      'sources-unavailable',
      'The screen selection windows could not be created.',
    );
  }
  let displayChanged = false;
  const failForDisplayChange = () => {
    displayChanged = true;
    failCaptureOverlay('display-changed');
  };
  const failForDisplayMetricsChange = (
    _event: Electron.Event,
    _display: Electron.Display,
    changedMetrics: string[],
  ) => {
    if (captureDisplayMetricsInvalidateSelection(changedMetrics)) failForDisplayChange();
  };
  screen.on('display-added', failForDisplayChange);
  screen.on('display-removed', failForDisplayChange);
  screen.on('display-metrics-changed', failForDisplayMetricsChange);
  captureOverlay = {
    overlays,
    session,
    selection,
    readiness,
    displays,
    overlayCommit: 'save',
    disposeDisplayListeners: () => {
      screen.off('display-added', failForDisplayChange);
      screen.off('display-removed', failForDisplayChange);
      screen.off('display-metrics-changed', failForDisplayMetricsChange);
    },
  };
  try {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    await Promise.all(
      overlays.map(({ window }) =>
        devUrl
          ? window.loadURL(new URL('capture-overlay.html', `${devUrl}/`).toString())
          : window.loadFile(path.join(__dirname, '../../dist/capture-overlay.html')),
      ),
    );
  } catch {
    if (displayChanged) return session.result;
    failCaptureOverlay();
    throw new CaptureServiceError('sources-unavailable', 'The screen selection window could not be opened.');
  }
  return session.result;
}

async function insertCapturedPng(
  projectPath: string,
  collectionId: string,
  png: Buffer,
  assertAdmission: () => void,
  sourceDetails: CaptureSourceDetails = {},
  capturedAt = new Date(),
  quickCapture?: { id: string; annotations: Annotation[]; source?: ScreenshotSource },
): Promise<{
  snapshot: ProjectSnapshot;
  screenshotId: string;
}> {
  if (png.byteLength === 0 || png.byteLength > 100_000_000)
    throw new NativeWorkflowError(
      'capture-sources-unavailable',
      'The captured PNG is not a safe size. Use Import or Paste instead.',
    );
  let image: Electron.NativeImage;
  let dimensions: { width: number; height: number };
  try {
    image = nativeImage.createFromBuffer(png);
    dimensions = image.getSize();
  } catch {
    throw new NativeWorkflowError(
      'capture-sources-unavailable',
      'The selected area could not be decoded as a PNG. Use Import or Paste instead.',
    );
  }
  if (
    image.isEmpty() ||
    dimensions.width < 1 ||
    dimensions.height < 1 ||
    dimensions.width > MAX_CAPTURE_DIMENSION ||
    dimensions.height > MAX_CAPTURE_DIMENSION ||
    dimensions.width * dimensions.height > MAX_CAPTURE_PIXELS
  )
    throw new NativeWorkflowError(
      'capture-sources-unavailable',
      'The selected area could not be saved as a PNG. Use Import or Paste instead.',
    );
  const baseline = await readWithCaptureAdmission(
    () => readProjectMutationBaseline(projectPath),
    assertAdmission,
  );
  const project = baseline.project;
  const collection = project.collections.find((candidate) => candidate.id === collectionId);
  if (!collection)
    throw new NativeWorkflowError(
      'collection-not-found',
      'The active collection is no longer available. Choose a collection and try again.',
    );
  await ensureCollection(projectPath, collection.id);
  assertAdmission();
  const storedFilename = await uniqueStoredName(
    projectPath,
    `capture-${new Date().toISOString().replace(/[:.]/g, '-')}.png`,
  );
  assertAdmission();
  const timestamp = nextProjectMutationTimestamp(project.updatedAt);
  const screenshot: ScreenshotRecord = {
    collectionId: collection.id,
    id: quickCapture?.id ?? `shot_${crypto.randomUUID()}`,
    originalFilename: 'Screen capture.png',
    storedFilename,
    title: 'Screen capture',
    description: '',
    position: nextScreenshotPosition(project, collection.id),
    createdAt: timestamp,
    updatedAt: timestamp,
    priority: 'medium',
    annotationFile: `collections/${collection.id}/annotations/${storedFilename}.json`,
    descriptionFile: `collections/${collection.id}/descriptions/${storedFilename}.md`,
    originalWidth: dimensions.width,
    originalHeight: dimensions.height,
    includeInExport: true,
    ...withSource(
      quickCapture
        ? quickCapture.source
        : recordedSource(() => createScreenshotSource({ via: 'capture', now: capturedAt, ...sourceDetails })),
    ),
  };
  project.screenshots.push(screenshot);
  collection.archived = false;
  project.updatedAt = timestamp;
  const savedProject = validateProject(project);
  const projectSource = Buffer.from(JSON.stringify(savedProject, null, 2));
  const recoverySource = await readWithCaptureAdmission(
    () => readOptionalFile(path.join(projectPath, '.imnota-recovery.json')),
    assertAdmission,
  );
  const warnings = await commitFileTransaction(
    projectPath,
    'capture',
    [
      {
        relativePath: `collections/${collection.id}/screenshots/${storedFilename}`,
        after: png,
        expectedBefore: screenshotTransactionBaseline(null),
      },
      {
        relativePath: screenshot.annotationFile,
        after: Buffer.from(JSON.stringify(quickCapture?.annotations ?? [])),
        expectedBefore: screenshotTransactionBaseline(null),
      },
      {
        relativePath: screenshot.descriptionFile,
        after: Buffer.from(''),
        expectedBefore: screenshotTransactionBaseline(null),
      },
      {
        relativePath: '.imnota-recovery.json',
        after: null,
        expectedBefore: screenshotTransactionBaseline(recoverySource),
      },
      {
        relativePath: 'project.json',
        after: projectSource,
        expectedBefore: screenshotTransactionBaseline(baseline.projectSource),
      },
    ],
    () =>
      assertCaptureCommitAdmission(assertAdmission, () =>
        assertProjectRevision(projectPath, baseline.projectRevision),
      ),
  );
  return {
    snapshot: withSnapshotWarnings(await makeSnapshot(projectPath), warnings),
    screenshotId: screenshot.id,
  };
}

async function mutateProjectMetadata(
  projectPath: string,
  expectedRevision: string,
  mutate: (project: ProjectData) => ProjectData,
): Promise<ProjectSnapshot> {
  const safePath = await assertProjectPath(projectPath);
  const baseline = await readProjectMutationBaseline(safePath);
  if (baseline.projectRevision !== expectedRevision)
    throw new Error('The project changed before this update. Reload it and try again.');
  const next = validateProject({
    ...mutate(baseline.project),
    id: baseline.project.id,
    updatedAt: nextProjectMutationTimestamp(baseline.project.updatedAt),
  });
  await assertProjectRevision(safePath, expectedRevision);
  await atomicWrite(path.join(safePath, 'project.json'), JSON.stringify(next, null, 2));
  return makeSnapshot(safePath);
}

// Acquire before this request joins the shared IPC queue. Otherwise two rapid
// toolbar/shortcut invocations can each wait for a previous operation and
// subsequently create separate overlays.
function captureWorkflowRegistrar(router: IpcRouter) {
  return (
    channel: 'workflow:capture:region' | 'workflow:capture:repeat-last-region',
    listener: (
      event: IpcMainInvokeEvent,
      admission: CaptureAdmission,
      ...args: unknown[]
    ) => Promise<unknown> | unknown,
  ) => {
    ipcMain.handle(channel, (event, ...args) =>
      workflowOutcome(async () => {
        router.assertCallable(event);
        const admission = captureAdmissionGate.acquire();
        if (!admission)
          throw new NativeWorkflowError(
            'capture-unavailable',
            'A screen capture is already in progress. Finish or cancel it before starting another.',
          );
        const revoke = () => {
          captureAdmissionGate.revoke(admission);
          cancelCaptureDelay();
          settleCaptureOverlay(null);
        };
        event.sender.once('destroyed', revoke);
        event.sender.once('render-process-gone', revoke);
        try {
          return await router.enqueue(() =>
            diagnostics.run(channel, () => listener(event, admission, ...args)),
          );
        } finally {
          event.sender.removeListener('destroyed', revoke);
          event.sender.removeListener('render-process-gone', revoke);
          captureAdmissionGate.release(admission);
        }
      }),
    );
  };
}
export type CaptureWorkflowRegistrar = ReturnType<typeof captureWorkflowRegistrar>;

// ipc-host:start
/** Main-process state and helpers shared with the domain IPC modules. */
function createIpcHost() {
  return {
    restoreVerificationReadHooks: (projectPath: string) =>
      smokeFaultController?.confirmationReadHooks(projectPath),
    assertLiveCaptureAdmission,
    assertProjectPath,
    assertProjectRevision,
    atomicWrite,
    captureAdmissionGate,
    captureGlobalShortcut,
    captureRequests,
    captureService,
    captureSelectedWindowPng,
    chooseCaptureRegion,
    clipboardImage,
    closeCaptureDelayHud,
    commitFileTransaction,
    contentRevision,
    contentSearch,
    copyBundleToClipboard,
    copyFile,
    copyImageToClipboard,
    copyTextToClipboard,
    cropPngForOcr,
    diagnostics,
    importOne,
    insertCapturedPng,
    recordedSource,
    lastCaptureRegionMemory,
    listIdentifiableCaptureWindows,
    loadImage,
    makeSnapshot,
    mutateProjectMetadata,
    nextScreenshotPosition,
    openCaptureDelayHud,
    openWithRecovery,
    persistApplicationSettings,
    raiseMainWindow,
    readOptionalFile,
    readProject,
    readProjectMetadata,
    readProjectMutationBaseline,
    readScreenshotFiles,
    resolvedWindowBackground,
    screenshotTrashOperations,
    sendCaptureRequest,
    uniqueProjectFolder,
    uniqueStoredName,
    withSnapshotWarnings,
    workspaceOrThrow,
    get backupService() {
      return backupService;
    },
    get captureDelayHud() {
      return captureDelayHud;
    },
    get captureDelaySession() {
      return captureDelaySession;
    },
    set captureDelaySession(value: typeof captureDelaySession) {
      captureDelaySession = value;
    },
    get contentPersistence() {
      return contentPersistence;
    },
    get hostedShareClient() {
      return hostedShareClient;
    },
    get lastOverlayCommit() {
      return lastOverlayCommit;
    },
    get mainWindow() {
      return mainWindow;
    },
    get onboardingHandoffWorkflow() {
      return onboardingHandoffWorkflow;
    },
    get pendingCapturePng() {
      return pendingCapturePng;
    },
    get quickCaptureAccess() {
      return quickCaptureAccess;
    },
    set pendingCapturePng(value: typeof pendingCapturePng) {
      pendingCapturePng = value;
    },
    get preferenceSettingsResult() {
      return preferenceSettingsResult;
    },
    get projectSearchService() {
      return projectSearchService;
    },
    get projectWatchManager() {
      return projectWatchManager;
    },
    get promptBundleWorkflow() {
      return promptBundleWorkflow;
    },
    get settings() {
      return settings;
    },
    get smokeBackupRestorePath() {
      return smokeBackupRestorePath;
    },
    set smokeBackupRestorePath(value: typeof smokeBackupRestorePath) {
      smokeBackupRestorePath = value;
    },
    get smokeProjectDeletionPath() {
      return smokeProjectDeletionPath;
    },
    set smokeProjectDeletionPath(value: typeof smokeProjectDeletionPath) {
      smokeProjectDeletionPath = value;
    },
    get updateController() {
      return updateController;
    },
    get updateInstallPending() {
      return updateInstallPending;
    },
    set updateInstallPending(value: typeof updateInstallPending) {
      updateInstallPending = value;
    },
  };
}
export type IpcHost = ReturnType<typeof createIpcHost>;
// ipc-host:end

function registerIpc(): void {
  // The selection window is not the main renderer. It receives no general
  // bridge and these handlers accept only its current webContents instance.
  ipcMain.handle('capture-overlay:ready', (event) => {
    if (
      !isCaptureOverlaySender(
        captureOverlayIds(),
        event.sender.id,
        event.senderFrame === event.sender.mainFrame,
      )
    )
      throw new Error('Untrusted capture overlay sender.');
    const active = captureOverlay;
    if (!active) throw new Error('Capture overlay is no longer available.');
    const source = active.overlays.find(({ window }) => window.webContents.id === event.sender.id);
    if (!source) throw new Error('Capture overlay is no longer available.');
    if (source.ready) return;
    source.ready = true;
    if (!active.overlays.every((overlay) => overlay.ready)) return;
    if (!active.readiness.ready()) throw new Error('Capture overlay readiness has expired.');
    if (!captureOverlayGeometryIsStable(active)) {
      failCaptureOverlay('display-changed');
      return;
    }
    // Showing can re-snap a window to the work area or another display. Reassert
    // every bound, then refuse the whole group if even one overlay is misplaced.
    for (const overlay of active.overlays) {
      overlay.window.show();
      const expected = overlay.capture.display.bounds;
      if (!overlayCoversDisplay(overlay.window.getContentBounds(), expected)) {
        overlay.window.setBounds(expected);
        if (!overlayCoversDisplay(overlay.window.getContentBounds(), expected)) {
          failCaptureOverlay('misplaced');
          return;
        }
      }
    }
    broadcastCaptureSelection();
    const pointerDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const focused = active.overlays.find(({ capture }) => capture.display.id === pointerDisplay.id);
    (focused ?? active.overlays[0])?.window.focus();
  });
  ipcMain.on('capture-overlay:pointer', (event, raw) => {
    if (
      !isCaptureOverlaySender(
        captureOverlayIds(),
        event.sender.id,
        event.senderFrame === event.sender.mainFrame,
      )
    )
      throw new Error('Untrusted capture overlay sender.');
    const active = captureOverlay;
    if (!active) throw new Error('Capture overlay is no longer available.');
    const overlay = active.overlays.find(({ window }) => window.webContents.id === event.sender.id);
    if (!overlay) throw new Error('Capture overlay is no longer available.');
    const update = z
      .object({
        phase: z.enum(['begin', 'move', 'end', 'reset']),
        point: z.object({ x: z.number().finite(), y: z.number().finite() }).strict().optional(),
      })
      .strict()
      .parse(raw);
    const globalPoint = update.point
      ? capturePointerGlobalPoint(overlay.capture.display, update.point, () => screen.getCursorScreenPoint())
      : undefined;
    active.selection.update(overlay.capture.display.id, update.phase, update.point, globalPoint);
    broadcastCaptureSelection();
  });
  ipcMain.on('capture-overlay:mode', (event, raw) => {
    if (
      !isCaptureOverlaySender(
        captureOverlayIds(),
        event.sender.id,
        event.senderFrame === event.sender.mainFrame,
      )
    )
      throw new Error('Untrusted capture overlay sender.');
    const active = captureOverlay;
    if (!active) throw new Error('Capture overlay is no longer available.');
    const source = active.overlays.find(({ window }) => window.webContents.id === event.sender.id);
    if (!source) throw new Error('Capture overlay is no longer available.');
    const mode = z.enum(CAPTURE_OVERLAY_MODES).parse(raw);
    active.selection.setMode(mode, source.capture.display.id);
    broadcastCaptureSelection();
  });
  function assertTrustedCaptureOverlay(
    event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent,
  ): NonNullable<typeof captureOverlay> {
    if (
      !isCaptureOverlaySender(
        captureOverlayIds(),
        event.sender.id,
        event.senderFrame === event.sender.mainFrame,
      )
    )
      throw new Error('Untrusted capture overlay sender.');
    const active = captureOverlay;
    if (!active) throw new Error('Capture overlay is no longer available.');
    return active;
  }
  function commitCaptureOverlay(
    active: NonNullable<typeof captureOverlay>,
    action: 'save' | 'annotate',
  ): void {
    if (!captureOverlayGeometryIsStable(active)) {
      failCaptureOverlay('display-changed');
      return;
    }
    for (const overlay of active.overlays) {
      if (!overlayCoversDisplay(overlay.window.getContentBounds(), overlay.capture.display.bounds)) {
        failCaptureOverlay('misplaced');
        return;
      }
    }
    const state = active.selection.current();
    if (!state.complete || !state.selection) throw new Error('Capture selection is incomplete.');
    active.overlayCommit = action;
    lastOverlayCommit = action;
    settleCaptureOverlay(state.selection, state.mode, active.selection.selectedWindowId());
  }
  ipcMain.handle('capture-overlay:save', (event) => {
    commitCaptureOverlay(assertTrustedCaptureOverlay(event), 'save');
  });
  ipcMain.handle('capture-overlay:annotate', (event) => {
    commitCaptureOverlay(assertTrustedCaptureOverlay(event), 'annotate');
  });
  ipcMain.handle('capture-overlay:copy', async (event) => {
    const active = assertTrustedCaptureOverlay(event);
    if (!captureOverlayGeometryIsStable(active)) {
      failCaptureOverlay('display-changed');
      return { image: false };
    }
    for (const overlay of active.overlays) {
      if (!overlayCoversDisplay(overlay.window.getContentBounds(), overlay.capture.display.bounds)) {
        failCaptureOverlay('misplaced');
        return { image: false };
      }
    }
    const state = active.selection.current();
    if (!state.complete || !state.selection) throw new Error('Capture selection is incomplete.');
    const selection = state.selection;
    const selectedWindowId = active.selection.selectedWindowId();
    const png = await captureSelectedImagePng(selection, selectedWindowId, captureSelectedWindowPng, () =>
      captureService().compose(
        active.overlays.map((overlay) => overlay.capture),
        selection,
      ),
    );
    const current = active.selection.current();
    if (
      captureOverlay !== active ||
      !captureOverlayGeometryIsStable(active) ||
      !current.complete ||
      current.mode !== state.mode ||
      active.selection.selectedWindowId() !== selectedWindowId ||
      !current.selection ||
      current.selection.x !== selection.x ||
      current.selection.y !== selection.y ||
      current.selection.width !== selection.width ||
      current.selection.height !== selection.height
    )
      return { image: false };
    const image = nativeImage.createFromBuffer(png);
    await nativeClipboard.writeImage(image);
    const kept = await nativeClipboard.readImage();
    return { image: !kept.isEmpty() };
  });
  ipcMain.on('capture-overlay:repeat-last', (event) => {
    if (
      !isCaptureOverlaySender(
        captureOverlayIds(),
        event.sender.id,
        event.senderFrame === event.sender.mainFrame,
      )
    )
      throw new Error('Untrusted capture overlay sender.');
    const active = captureOverlay;
    if (!active) throw new Error('Capture overlay is no longer available.');
    const source = active.overlays.find(({ window }) => window.webContents.id === event.sender.id);
    if (!source) throw new Error('Capture overlay is no longer available.');
    active.selection.applyLastRegion(lastCaptureRegionMemory.peek(), source.capture.display.id);
    broadcastCaptureSelection();
  });
  ipcMain.handle('capture-overlay:retake-delayed', (event, raw) => {
    if (
      !isCaptureOverlaySender(
        captureOverlayIds(),
        event.sender.id,
        event.senderFrame === event.sender.mainFrame,
      )
    )
      throw new Error('Untrusted capture overlay sender.');
    retakeCaptureAfterDelay(z.union([z.literal(3), z.literal(5)]).parse(raw));
  });
  ipcMain.handle('capture-overlay:cancel', (event) => {
    if (isCaptureDelayHudSender(event)) {
      cancelCaptureDelay();
      return;
    }
    if (
      !isCaptureOverlaySender(
        captureOverlayIds(),
        event.sender.id,
        event.senderFrame === event.sender.mainFrame,
      )
    )
      throw new Error('Untrusted capture overlay sender.');
    settleCaptureOverlay(null);
  });
  const router = new IpcRouter({
    register: (channel, listener) => ipcMain.handle(channel, listener),
    trustedSender: (event) =>
      event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame,
    updateInstallPending: () => updateInstallPending,
    contracts,
    defaultContract: z.tuple([pathInput]),
    tracesChannel: tracesPersistenceChannel,
    trace: (channel, run) => diagnostics.run(channel, run),
    ...(faultLaunch
      ? {
          verificationInvocation: <T>(channel: string, args: unknown[], actual: () => T | Promise<T>) =>
            smokeFaultController
              ? smokeFaultController.invoke(channel, args, actual)
              : Promise.resolve().then(actual),
        }
      : {}),
  });
  if (faultLaunch)
    ipcMain.on('smoke:fault-observation', (event, value: unknown) => {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return;
      smokeFaultController?.receive(value);
    });
  const host = createIpcHost();
  quickCaptureAccess = new QuickCaptureWindow({
    preload: path.join(__dirname, 'quick-capture-preload.cjs'),
    html: path.join(__dirname, '../../dist/quick-capture.html'),
    temporaryDirectory: process.env.IMNOTA_SMOKE === '1' ? app.getPath('userData') : app.getPath('temp'),
    devUrl: process.env.VITE_DEV_SERVER_URL,
    corner: () => preferenceSettingsResult.settings.capture.quickAccessCorner ?? 'off',
    updatePending: () => updateInstallPending,
    authorize: assertProjectPath,
    destinations: async () => {
      const workspace = settings.workspacePath;
      if (!workspace) return [];
      const projects = await listWorkspaceProjects(workspace);
      if (settings.workspacePath !== workspace)
        throw new Error('Workspace changed. Reopen Pending captures and choose a destination again.');
      return projects
        .filter((project) => project.status === 'active')
        .flatMap((project) =>
          project.collections
            .filter((collection) => !collection.archived)
            .map((collection) => ({
              projectPath: project.projectPath,
              collectionId: collection.id,
              label: `${project.name} / ${collection.name || 'Untitled collection'}`,
            })),
        );
    },
    insert: (item, destination) =>
      router.enqueue(async () => {
        await commitQuickCapture(item, destination, {
          authorize: assertProjectPath,
          read: readProjectMetadata,
          snapshot: makeSnapshot,
          insert: (projectPath, collectionId, png, assertAdmission, content) =>
            insertCapturedPng(projectPath, collectionId, png, assertAdmission, {}, new Date(), content),
          assertAdmission: () => {
            if (updateInstallPending) throw new Error('Imnota is preparing an update. Your capture is kept.');
          },
        });
        await projectWatchManager?.notifyProjectChanged(
          await assertProjectPath(destination.projectPath),
          'A pending capture was added to this project.',
        );
      }),
  });
  quickCaptureAccess.registerIpc();
  const handleCaptureWorkflow = captureWorkflowRegistrar(router);
  registerCaptureIpc(router, handleCaptureWorkflow, host);

  projectWatchManager = new ProjectWatchManager({
    ...(faultLaunch
      ? {
          createWatch: (
            projectPath: string,
            listener: (event: string, filename: string | Buffer | null) => void,
          ) => {
            const handle = createRealProjectWatch(projectPath, listener);
            return smokeFaultController?.wrapRealWatch(projectPath, handle) ?? handle;
          },
          readProjectSource: (projectPath: string) => {
            const read = () => fs.readFile(path.join(projectPath, 'project.json'), 'utf8');
            return smokeFaultController?.readProjectSource(projectPath, read) ?? read();
          },
        }
      : {}),
    loadSnapshot: (projectPath) => makeSnapshot(projectPath),
    saveProject: async (projectPath, project) => {
      const current = await readProject(projectPath);
      if (current.id !== project.id) throw new Error('Project identity does not match its watch grant.');
      const next = preserveMixedProjectMetadata(current, {
        ...project,
        id: current.id,
        updatedAt: nowIso(),
      });
      await atomicWrite(path.join(projectPath, 'project.json'), JSON.stringify(next, null, 2));
      return makeSnapshot(projectPath);
    },
    emit: (event: ProjectWatchEvent) => {
      smokeFaultController?.observeWatch(event);
      void diagnostics.record({
        category: 'integrity',
        action: event.kind,
        phase: 'observed',
        target: event.projectPath,
        count: event.changedPaths.length,
      });
      contentSearch.invalidatePath(event.projectPath);
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed())
        mainWindow.webContents.send('workflow:project-watch-event', event);
    },
  });
  projectSearchService = new ProjectSearchService({
    workspace: () => settings.workspacePath,
    authorizeProject: assertProjectPath,
    assertNoLinks,
  });
  backupService = new BackupService({
    getLocation: () => preferenceSettingsResult.settings.backups.location,
    getWorkspace: () => workspaceOrThrow(),
    getPreferences: () => preferenceSettingsResult.settings.backups,
  });
  contentPersistence = new ContentPersistenceService({
    snapshot: makeSnapshot,
    beforeSchemaMigration: async (projectPath) => {
      if (preferenceSettingsResult.settings.backups.enabled)
        await backupService!.createSnapshot(projectPath, 'migration');
    },
    transactionOperations: screenshotTransactionOperations,
    trashOperations: contentTrashOperations,
    restoreVerificationReadHooks: (projectPath) => smokeFaultController?.confirmationReadHooks(projectPath),
    ownsRestoreRevision: (projectPath, revision) =>
      projectWatchManager?.hasSelfProjectRevision(projectPath, revision) ?? false,
    trashItem: (target) =>
      trashApplicationFile(target, {
        diagnostics,
        trash: (file) => shell.trashItem(file),
        recordSelfDelete: (file) => projectWatchManager?.recordSelfDelete(file),
      }),
    validatePng: (png, expected) => {
      const image = nativeImage.createFromBuffer(Buffer.from(png));
      const actual = image.getSize();
      if (image.isEmpty() || actual.width !== expected.width || actual.height !== expected.height)
        throw new Error('Drawing PNG could not be decoded at its declared dimensions.');
    },
  });
  const handoffPaths = {
    temporaryDirectory: app.getPath('temp'),
    userDataDirectory: app.getPath('userData'),
  };
  const promptFileHandoffs = new TemporaryFileHandoffStore(promptHandoffRoot(handoffPaths));
  promptBundleWorkflow = new PromptBundleWorkflow(
    {
      authorize: async (projectPath, collectionId) => {
        const safePath = await assertProjectPath(projectPath);
        const project = await readProjectMetadata(safePath);
        return promptCollectionGrant(safePath, collectionId, project.collections);
      },
      copyContext: (markdown, imageDataUrl, filePaths, variant) =>
        copyBundleToClipboard(markdown, imageDataUrl, filePaths, variant),
      prepareFileHandoff: async (markdown, imageDataUrl, sourcePaths) => {
        if (process.platform !== 'win32') return sourcePaths;
        const grant = await promptFileHandoffs.prepare({
          markdown,
          imageDataUrl,
          markdownFilename: path.basename(sourcePaths[0]),
          pngFilename: path.basename(sourcePaths[1]),
        });
        return [grant.markdownPath, grant.pngPath];
      },
      copyText: (markdown) => copyTextToClipboard(markdown),
      copyImage: (imageDataUrl) => copyImageToClipboard(imageDataUrl),
      openPath: async (targetPath) => {
        const error = await shell.openPath(targetPath);
        if (error) throw new Error(error);
      },
    },
    new PromptBundleStore({ validateDecodedPng: validateDecodedPromptPng }),
  );
  onboardingHandoffWorkflow = new OnboardingHandoffWorkflow({
    root: onboardingHandoffRoot(handoffPaths),
    copyContext: (markdown, imageDataUrl, filePaths, variant) =>
      copyBundleToClipboard(markdown, imageDataUrl, filePaths, variant),
    copyText: copyTextToClipboard,
    copyImage: copyImageToClipboard,
    openPath: async (targetPath) => {
      const error = await shell.openPath(targetPath);
      if (error) throw new Error(error);
    },
  });
  hostedShareClient = new HostedShareClient(
    app.getPath('userData'),
    async (url) => {
      await shell.openExternal(url);
    },
    (target, init) =>
      net.fetch(target, {
        ...init,
        bypassCustomProtocolHandlers: true,
        credentials: 'omit',
        cache: 'no-store',
      }),
  );
  registerSettingsIpc(router, host);
  registerPreferenceIpc(router, host);
  registerPromptExportIpc(router, host);
  registerHostedShareIpc(router, host);
  registerProjectWatchIpc(router, host);
  registerProjectIpc(router, host);
  registerScreenshotIpc(router, host);
  registerContentIpc(router, host);
  registerSystemIpc(router, host);
}

let updateInstallPending = false;
const UPDATE_STARTUP_CHECK_DELAY_MS = 8_000;
const UPDATE_RECHECK_INTERVAL_MS = 60 * 60 * 1000;
// electron-updater (~240 ms to load) is imported on the first native update preparation.
const nativeUpdater = createNativeUpdaterLoader(
  async () => (await import('electron-updater')).default.autoUpdater,
  {
    progress: (percent) => updateController.progress(percent),
    error: () => updateController.installationFailed(),
  },
);
function configureAutoUpdates(): void {
  // Unsigned Mac builds cannot use Squirrel.Mac. The bundled helper downloads and
  // verifies in the background, then replaces and reopens the app once it quits.
  const macHelper = process.platform === 'darwin';
  const macAppPath = () => path.resolve(app.getPath('exe'), '../../..');
  const macHost = detectMacHost(process.arch, macHelper && app.runningUnderARM64Translation);
  let macRelease: ReleaseCandidate | null = null;
  let macSession: MacUpdateSession | null = null;
  updateController = new UpdateController(settings.updateChannel, {
    currentVersion: app.getVersion(),
    enabled: app.isPackaged && process.env.IMNOTA_SMOKE !== '1',
    manual:
      Boolean(process.env.PORTABLE_EXECUTABLE_FILE) ||
      (process.platform === 'linux' && !process.env.APPIMAGE),
    discover: (channel) => discoverRelease(channel, process.platform, releaseMetadataRequest),
    prepare: macHelper
      ? async (release) => {
          macRelease = null;
          terminalUpdateArguments(release, macAppPath(), app.getVersion(), macHost);
          macRelease = release;
        }
      : async (release, channel) => prepareNativeUpdate(await nativeUpdater.load(), release, channel),
    download: macHelper
      ? async () => {
          if (!macRelease) throw new Error('No update is available to download.');
          macSession = null;
          const session = await startMacUpdate(
            macRelease,
            {
              appPath: macAppPath(),
              appPid: process.pid,
              helperPath: path.join(app.getAppPath(), 'scripts/update-macos.sh'),
              observerPath: path.join(process.resourcesPath, 'imnota-security-observer'),
              cachePath: app.getPath('temp'),
              currentVersion: app.getVersion(),
              host: macHost,
            },
            {
              progress: (percent) => updateController.progress(percent),
              failed: (message) => updateController.downloadLost(message),
            },
          );
          await session.ready;
          // A helper that stopped right after verifying cannot install anything.
          if (session.finished) throw new UpdateFailure(session.failureMessage);
          macSession = session;
        }
      : async () => (await nativeUpdater.load()).downloadUpdate(),
    install: macHelper
      ? () => {
          if (!macSession) throw new Error('No downloaded update is ready.');
          try {
            macSession.install();
          } catch (error) {
            // Without its helper the download is gone; offer a fresh check, not a retry.
            updateController.downloadLost(macSession.failureMessage);
            throw error;
          }
          app.quit();
        }
      : () => {
          // Installation follows a download, which loaded the updater.
          const updater = nativeUpdater.loaded;
          if (!updater) throw new Error('No downloaded update is ready.');
          updater.quitAndInstall();
        },
    open: (url) => shell.openExternal(url),
    emit: (status) => {
      if (status.state === 'error' || (status.state === 'downloaded' && status.installing === false))
        updateInstallPending = false;
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed())
        mainWindow.webContents.send('update:status', status);
    },
  });
  if (app.isPackaged && process.env.IMNOTA_SMOKE !== '1') {
    // Startup and hourly checks are background checks: the controller
    // coalesces them with manual checks, skips them during a download and
    // keeps the last known status when offline. Discovery only; nothing
    // downloads until the user chooses to.
    setTimeout(() => void updateController.check({ background: true }), UPDATE_STARTUP_CHECK_DELAY_MS);
    setInterval(() => void updateController.check({ background: true }), UPDATE_RECHECK_INTERVAL_MS);
  }
}

async function createWindow(): Promise<BrowserWindow> {
  mainWindow = new BrowserWindow({
    // Native-input CI needs an actively presented window for canvas paint/hit testing.
    // Its profile and workspace remain disposable; local background smoke stays hidden.
    show: process.env.IMNOTA_SMOKE !== '1' || process.env.CI === 'true',
    // macOS CI displays can be smaller than the desktop viewport under test.
    enableLargerThanScreen: process.env.IMNOTA_SMOKE === '1',
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: resolvedWindowBackground(preferenceSettingsResult.settings.appearance.mode),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 18 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      ...(smokeFaultController
        ? { additionalArguments: [`--imnota-native-fault=${smokeFaultController.proof.nonce}`] }
        : {}),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: process.env.IMNOTA_SMOKE !== '1',
      webSecurity: true,
    },
  });
  const createdWindow = mainWindow;
  smokeFaultController?.setWindow(createdWindow);
  const createdWebContents = createdWindow.webContents;
  createdWindow.on('closed', () => {
    if (mainWindow === createdWindow) mainWindow = null;
    captureRequests.windowClosed(createdWebContents);
    if (!appTray && BrowserWindow.getAllWindows().length === 0) captureGlobalShortcut.clear();
  });
  createdWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // Chromium restores its own zoom for the page on every load.
  createdWindow.webContents.on('did-navigate', applyInterfaceScale);
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const appEntry = path.join(__dirname, '../../dist/index.html');
  const trustedAppUrl = devUrl ? new URL(devUrl).href : pathToFileURL(appEntry).href;
  createdWindow.webContents.on('will-navigate', (event) => preventForeignNavigation(event, trustedAppUrl));
  try {
    if (devUrl) await createdWindow.loadURL(devUrl);
    else await createdWindow.loadFile(appEntry);
  } catch (error) {
    if (!createdWindow.isDestroyed()) throw error;
  }
  return createdWindow;
}

if (singleInstanceLocked && primaryInstance)
  app.on('second-instance', () => {
    // Startup creates the first window itself; a launch racing it must not add another.
    if (!startupWindowCreated) return;
    if (mainWindow && !mainWindow.isDestroyed()) raiseMainWindow();
    else
      void createWindow()
        .then(() => syncCaptureGlobalShortcut())
        .catch(console.error);
  });

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  // The startup trace does not depend on the settings read.
  const [, stored] = await Promise.all([
    diagnostics.record({ category: 'lifecycle', action: 'startup', phase: 'observed' }),
    process.env.IMNOTA_SMOKE === '1'
      ? null
      : fs.readFile(settingsFile(), 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') settingsReadError = true;
          return null;
        }),
  ]);
  if (stored) {
    let persisted: unknown = {};
    try {
      persisted = JSON.parse(stored);
    } catch {
      /* Keep in-memory safe defaults; do not overwrite a corrupt file before user action. */
    }
    // Application settings and preferences are validated separately, so an invalid value in
    // one cannot discard the workspace or the valid values of the other. Neither throws here.
    const application = resolveWorkspaceSettings(persisted, { isAbsolutePath: path.isAbsolute });
    settings = application.settings;
    retainedApplicationSettings = application.retained;
    try {
      preferenceSettingsResult = resolvePreferenceSettings(persisted, true);
    } catch {
      preferenceSettingsResult = resolvePreferenceSettings({}, true);
    }
  }
  for (const appSession of [session.defaultSession, session.fromPartition(CAPTURE_SESSION_PARTITION)])
    appSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            `default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'${process.env.VITE_DEV_SERVER_URL ? " 'unsafe-inline'" : ''}; connect-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173; font-src 'self' data:;`,
          ],
        },
      });
    });
  localMcpServer = new LocalMcpServer(
    {
      enabled: () => preferenceSettingsResult.settings.agentAccess.enabled,
      workspacePath: () => settings.workspacePath,
      appVersion: () => app.getVersion(),
      search: (input) => contentSearch.search(input),
    },
    process.argv.includes('--mcp') ? settingsFile() : undefined,
  );
  if (process.argv.includes('--mcp') && process.env.IMNOTA_SMOKE !== '1') {
    let started: boolean;
    try {
      started = await runMcpStdio(localMcpServer, preferenceSettingsResult.settings.agentAccess.enabled);
    } catch {
      process.stderr.write(
        'MCP stdio pipe failed. On Windows, use the installed resources/imnota-mcp.mjs with Node.js 24+.\n',
      );
      app.exit(1);
      return;
    }
    if (mcpProfile) {
      // Observe the real route after EOF/refusal; never replace protocol responses with a test stub.
      await fs.writeFile(
        path.join(mcpProfile, 'mcp-lifecycle.json'),
        JSON.stringify({
          version: app.getVersion(),
          packaged: app.isPackaged,
          executable: process.execPath,
          profile: app.getPath('userData'),
          session: app.getPath('sessionData'),
          windowsCreated: mcpVerificationWindows,
          windowsRemaining: BrowserWindow.getAllWindows().length,
          httpListener: localMcpServer.listening(),
          started,
        }),
        { flag: 'wx' },
      );
    }
    if (!started) {
      process.stderr.write(`${AGENT_ACCESS_OFF_MESSAGE}\n`);
      app.exit(1);
      return;
    }
    app.exit(0);
    return;
  }
  configureAutoUpdates();
  registerIpc();
  syncCaptureGlobalShortcut();
  let agentAccessStartupError = '';
  if (process.env.IMNOTA_SMOKE !== '1')
    await localMcpServer.sync().catch(async () => {
      agentAccessStartupError = AGENT_ACCESS_PORT_IN_USE_MESSAGE;
      const next = { ...preferenceSettingsResult.settings, agentAccess: { enabled: false } };
      // Fail closed for this process even if storing the disabled preference also fails.
      preferenceSettingsResult = { ...preferenceSettingsResult, settings: next };
      await persistApplicationSettings(settings, next).catch((error) => {
        agentAccessStartupError +=
          error instanceof CommittedWriteError
            ? ` The disabled preference is active, but ${error.message}`
            : ' The disabled preference could not be saved.';
      });
    });
  await createWindow();
  startupWindowCreated = true;
  createAppTray();
  if (settingsReadError)
    dialog.showErrorBox(
      'Settings could not be read',
      'Your existing settings are preserved. Restore access to settings.json and restart Imnota before saving changes.',
    );
  if (agentAccessStartupError) dialog.showErrorBox('Local agent access is off', agentAccessStartupError);
  if (process.env.IMNOTA_SMOKE === '1') {
    // Loaded only for isolated smoke runs; packaged verification drives the shipped harness.
    const { runSmokeSession } = await import('./smoke-session.js');
    const exitCode = await runSmokeSession({
      mainWindow: () => mainWindow,
      async prepareFaults(fixture, temporary) {
        if (!faultLaunch) throw new Error('Fault session has no validated launcher proof.');
        await bindFaultFixture(faultLaunch, fixture, temporary);
        await fs.writeFile(
          path.join(faultLaunch.runRoot, 'fault-session.json'),
          JSON.stringify({
            nonce: faultLaunch.nonce,
            fixture,
            profile: faultLaunch.profileRoot,
            pid: process.pid,
            executable: process.execPath,
          }),
          { flag: 'wx' },
        );
        // Loaded only after the validated fault launch above; ordinary runs never import it.
        const { OwnedSmokeFaultController } = await import('./smoke-fault-controller.js');
        smokeFaultController = new OwnedSmokeFaultController(faultLaunch, fixture);
        return smokeFaultController;
      },
      captureCapability: smokeDesktopCaptureCapability,
      quickCaptures: () => quickCaptureAccess!,
      diagnosticsHealth: () => diagnostics.health(),
      setWorkspace(workspacePath) {
        settings = { ...settings, workspacePath };
      },
      async reopenWindow() {
        const previousWindow = mainWindow;
        const nextWindow = await createWindow();
        if (previousWindow && previousWindow !== nextWindow && !previousWindow.isDestroyed())
          previousWindow.destroy();
        return nextWindow;
      },
      async captureFromTray(mode) {
        const nextWindow = new Promise<BrowserWindow>((resolve) =>
          app.once('browser-window-created', (_event, window) => resolve(window)),
        );
        mainWindow?.destroy();
        requestCapture({ source: 'tray', mode });
        return nextWindow;
      },
      trayAvailable() {
        return appTray !== null && !appTray.isDestroyed();
      },
      globalCaptureShortcutRegistered() {
        return captureGlobalShortcut.registeredAccelerator !== null;
      },
      readProject,
      listCaptureWindows: listIdentifiableCaptureWindows,
      async restoreRecovery(projectPath) {
        return openWithRecovery(projectPath, 'restore');
      },
      async readSettings() {
        return structuredClone(settings);
      },
      approveBackupRestore(realPath) {
        smokeBackupRestorePath = realPath;
      },
      approveProjectDeletion(realPath) {
        smokeProjectDeletionPath = realPath;
      },
    });
    app.exit(exitCode);
    return;
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0)
      void createWindow().then(() => syncCaptureGlobalShortcut());
  });
});
app.on('window-all-closed', () => {
  if (appTray) return;
  captureGlobalShortcut.clear();
  if (process.platform !== 'darwin') app.quit();
});
guardPendingCaptureQuit({
  onBeforeQuit: (listener) => {
    app.on('before-quit', listener);
  },
  access: () => quickCaptureAccess,
  ask: async (count) =>
    (
      await dialog.showMessageBox({
        type: 'question',
        title: 'Pending captures',
        message: `${count} pending capture(s) have not been added.`,
        detail:
          'Keep working to copy or add them. Discard and quit removes only these pending captures from memory.',
        buttons: ['Keep working', 'Discard pending captures and quit'],
        defaultId: 0,
        cancelId: 0,
      })
    ).response === 1,
  report: (message) => dialog.showErrorBox('Pending captures are kept', message),
  quit: () => app.quit(),
});
onSuccessfulQuit(app, () => {
  appTray = teardownTrayAfterSuccessfulQuit({
    tray: appTray,
    clearCaptureShortcut: () => captureGlobalShortcut.clear(),
    stopProjectWatches: () => projectWatchManager?.stopAll(),
  });
  void localMcpServer?.stop();
});
