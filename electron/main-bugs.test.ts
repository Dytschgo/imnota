// @vitest-environment node
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { annotationSchema, notesSchema, parseProjectFile, validateProject } from '../src/shared/schema.js';
import { emptyProject } from '../src/shared/utils.js';
import { projectRevisionForSource } from './project-watch.js';
import { atomicWrite, writeNewFiles } from './files.js';
import { normalizeRecoveredProject } from './recovery.js';
import {
  nextProjectMutationTimestamp,
  prepareRecoveryRestoreTransaction,
} from './screenshot-transaction-adapter.js';
import type { ProjectSnapshot } from '../src/shared/types.js';
import vm from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import {
  discardScreenshotTransaction,
  recoverScreenshotTransactions,
  replayScreenshotTransaction,
  screenshotTransactionBaseline,
  stageScreenshotTransaction,
} from './screenshot-transactions.js';
import { CaptureOverlaySession } from './capture-overlay-session.js';
import { CaptureServiceError } from './capture-service.js';
import { resolvePreferenceSettings } from '../src/shared/preference-settings.js';
import { DEFAULT_WORKSPACE_SETTINGS, resolveWorkspaceSettings } from '../src/shared/workspace-settings.js';

const source = await fs.readFile(new URL('./main.ts', import.meta.url), 'utf8');
function load<T>(name: string, globals: Record<string, unknown>): T {
  const ast = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true);
  const declaration = ast.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  if (!declaration) throw new Error(`Missing function ${name}`);
  const compiled = ts.transpileModule(declaration.getText(ast), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return vm.runInNewContext(`${compiled}\n${name}`, globals) as T;
}

it.each(['EBUSY', 'EPERM', 'EACCES', 'EIO', 'ENOENT'])(
  'keeps settings read-only after a startup %s read failure',
  async (code) => {
    const startup = source.slice(
      source.indexOf('  const [, stored] = await Promise.all(['),
      source.indexOf('  for (const appSession of'),
    );
    const globals = {
      settingsReadError: false,
      settings: { ...DEFAULT_WORKSPACE_SETTINGS },
      retainedApplicationSettings: {},
      preferenceSettingsResult: resolvePreferenceSettings(undefined, false),
      resolvePreferenceSettings,
      resolveWorkspaceSettings,
      path,
      process: { env: {} },
      settingsFile: () => '/profile/settings.json',
      diagnostics: { record: vi.fn() },
      fs: { readFile: vi.fn().mockRejectedValue(Object.assign(new Error('locked'), { code })) },
    };
    await vm.runInNewContext(
      `(async () => { ${ts.transpileModule(startup, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText} })()`,
      globals,
    );
    expect(globals.settingsReadError).toBe(code !== 'ENOENT');
    const persistSettings = vi.fn();
    const persist = load<(next: unknown) => Promise<void>>('persistApplicationSettings', {
      ...globals,
      persistSettings,
      atomicWrite: vi.fn(),
      syncCaptureGlobalShortcut: vi.fn(),
    });
    if (code === 'ENOENT') {
      await expect(persist(DEFAULT_WORKSPACE_SETTINGS)).resolves.toBeUndefined();
      expect(persistSettings).toHaveBeenCalledOnce();
    } else {
      await expect(persist(DEFAULT_WORKSPACE_SETTINGS)).rejects.toThrow('Settings could not be read');
      expect(persistSettings).not.toHaveBeenCalled();
    }
  },
);

it.each(['decode', 'crop'])('rejects an empty OCR %s instead of returning full pixels', (empty) => {
  const crop = vi.fn(() => ({ isEmpty: () => empty === 'crop', toPNG: () => Buffer.from('cropped') }));
  const fn = load<(png: Uint8Array, crop: unknown) => Uint8Array>('cropPngForOcr', {
    Buffer,
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => empty === 'decode', crop }) },
  });
  expect(() => fn(Buffer.from('private pixels'), { x: 0, y: 0, width: 1, height: 1 })).toThrow();
});

it('preserves display-change advice when destruction rejects an overlay page load', async () => {
  let changed!: () => void;
  let active: { session: CaptureOverlaySession } | null = null;
  const failCaptureOverlay = (reason?: 'display-changed') => {
    active?.session.fail(reason);
    active = null;
  };
  class Window {
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), once: vi.fn() };
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setBounds() {}
    once() {}
    async loadFile() {
      changed();
      throw new Error('window destroyed');
    }
  }
  const globals = {
    CAPTURE_SESSION_PARTITION: 'test',
    get captureOverlay() {
      return active;
    },
    set captureOverlay(next) {
      active = next;
    },
    CaptureOverlaySession,
    CaptureServiceError,
    CaptureSelectionCoordinator: class {},
    createOverlayReadinessGuard: () => ({ dispose: vi.fn() }),
    failCaptureOverlay,
    CAPTURE_OVERLAY_READY_TIMEOUT_MS: 100,
    captureOverlayWindowOptions: () => ({}),
    captureOverlayFreezeAppearance: () => ({}),
    BrowserWindow: Window,
    path,
    __dirname: '/app',
    process: { platform: 'darwin', env: {} },
    screen: {
      on: (event: string, fn: () => void) => {
        if (event === 'display-added') changed = fn;
      },
      off: vi.fn(),
    },
  };
  const fn = load<(captures: unknown[]) => Promise<unknown>>('chooseCaptureRegion', globals);
  await expect(
    fn([{ display: { id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 } } }]),
  ).resolves.toEqual({ kind: 'failed', reason: 'display-changed' });
});

it.each(['truncated', 'schema', 'foreign-project', 'preparation'] as const)(
  'opens the saved project after preserving %s legacy recovery bytes',
  async (damage) => {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-legacy-bugs-')));
    try {
      const project = emptyProject('Saved', '');
      const projectSource = Buffer.from(JSON.stringify(project));
      const recoverySource = Buffer.from(
        damage === 'truncated'
          ? '{truncated'
          : JSON.stringify(
              damage === 'schema'
                ? { project }
                : {
                    project: { ...project, ...(damage === 'foreign-project' ? { id: 'foreign' } : {}) },
                    annotations: {},
                  },
            ),
      );
      await fs.writeFile(path.join(directory, 'project.json'), projectSource);
      await fs.writeFile(path.join(directory, '.imnota-recovery.json'), recoverySource);
      await fs.writeFile(path.join(directory, '.imnota-recovery-backup.json'), 'older backup');
      const showMessageBox = vi.fn(async () => ({ response: 0 }));
      const globals = {
        fs,
        path,
        z,
        Buffer,
        crypto: { randomUUID },
        annotationSchema,
        notesSchema,
        parseProjectFile,
        validateProject,
        normalizeRecoveredProject,
        nextProjectMutationTimestamp,
        projectRevisionForSource,
        writeNewFiles,
        unlinkTracked: (target: string) => fs.unlink(target),
        prepareRecoveryRestoreTransaction:
          damage === 'preparation'
            ? async () => {
                throw new Error('invalid annotations');
              }
            : prepareRecoveryRestoreTransaction,
        recoverNativeProjectTransactions: async () => ({
          warnings: [],
          recoveredDeletes: [],
          recoveredContentDeletes: [],
        }),
        withSnapshotWarnings: (snapshot: ProjectSnapshot, warnings: string[]) => ({ ...snapshot, warnings }),
        inspectProjectFiles: async () => [],
        mainWindow: {},
        dialog: { showMessageBox },
        readOptionalFile: (target: string) => fs.readFile(target),
        makeSnapshot: async () => ({
          project,
          projectPath: directory,
          projectRevision: projectRevisionForSource(projectSource),
          recoveryFound: await fs.stat(path.join(directory, '.imnota-recovery.json')).then(
            () => true,
            () => false,
          ),
        }),
      };
      const open = load<(target: string) => Promise<ProjectSnapshot>>('openWithRecovery', globals);
      const result = await open(directory);
      expect(showMessageBox).toHaveBeenCalledWith(
        {},
        expect.objectContaining({ buttons: ['Keep saved project', 'Cancel'] }),
      );
      expect(result.project).toEqual(project);
      expect(result.recoveryFound).toBe(false);
      expect(await fs.readFile(path.join(directory, 'project.json'))).toEqual(projectSource);
      expect(await fs.readFile(path.join(directory, '.imnota-recovery-backup.json'), 'utf8')).toBe(
        'older backup',
      );
      const backup = (await fs.readdir(directory)).find((name) =>
        name.startsWith('.imnota-recovery-damaged-'),
      )!;
      expect(await fs.readFile(path.join(directory, backup))).toEqual(recoverySource);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  },
);

it.each(['cancel', 'backup-failure', 'changed-recovery', 'backup-collision'] as const)(
  'keeps original legacy recovery bytes on %s',
  async (failure) => {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-legacy-failure-')));
    try {
      const project = emptyProject('Saved', '');
      const projectSource = Buffer.from(JSON.stringify(project));
      const recoveryPath = path.join(directory, '.imnota-recovery.json');
      const backupPath = path.join(directory, '.imnota-recovery-damaged-fixed.json');
      await fs.writeFile(path.join(directory, 'project.json'), projectSource);
      await fs.writeFile(recoveryPath, '{truncated');
      if (failure === 'backup-collision') await fs.writeFile(backupPath, 'unrelated backup');
      const unlinkTracked = vi.fn((target: string) => fs.unlink(target));
      const open = load<(target: string) => Promise<ProjectSnapshot>>('openWithRecovery', {
        fs,
        path,
        z,
        crypto: { randomUUID: () => 'fixed' },
        annotationSchema,
        notesSchema,
        projectRevisionForSource,
        unlinkTracked,
        mainWindow: {},
        writeNewFiles:
          failure === 'backup-failure'
            ? async () => {
                throw new Error('disk full');
              }
            : writeNewFiles,
        readOptionalFile: (target: string) => fs.readFile(target),
        makeSnapshot: async () => ({
          project,
          projectPath: directory,
          projectRevision: projectRevisionForSource(projectSource),
          recoveryFound: true,
        }),
        recoverNativeProjectTransactions: async () => ({
          warnings: [],
          recoveredDeletes: [],
          recoveredContentDeletes: [],
        }),
        withSnapshotWarnings: (snapshot: unknown) => snapshot,
        dialog: {
          showMessageBox: async () => {
            if (failure === 'changed-recovery') await fs.writeFile(recoveryPath, 'newer recovery');
            return { response: failure === 'cancel' ? 1 : 0 };
          },
        },
      });
      await expect(open(directory)).rejects.toThrow();
      expect(unlinkTracked).not.toHaveBeenCalled();
      expect(await fs.readFile(recoveryPath, 'utf8')).toBe(
        failure === 'changed-recovery' ? 'newer recovery' : '{truncated',
      );
      expect(await fs.readFile(path.join(directory, 'project.json'))).toEqual(projectSource);
      if (failure === 'backup-collision')
        expect(await fs.readFile(backupPath, 'utf8')).toBe('unrelated backup');
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  },
);

it('scales the main window when Interface scale is saved', async () => {
  const applyInterfaceScale = vi.fn();
  let publish!: (next: unknown, preferences: unknown) => void;
  const persist = load<(next: unknown) => Promise<void>>('persistApplicationSettings', {
    settingsReadError: false,
    settings: { ...DEFAULT_WORKSPACE_SETTINGS },
    retainedApplicationSettings: {},
    preferenceSettingsResult: resolvePreferenceSettings(undefined, false),
    settingsFile: () => '/profile/settings.json',
    atomicWrite: vi.fn(),
    syncCaptureGlobalShortcut: vi.fn(),
    contentSearch: { invalidate: vi.fn() },
    applyInterfaceScale,
    persistSettings: vi.fn(async (_next, _preferences, options) => {
      publish = options.publish;
    }),
  });
  await persist(DEFAULT_WORKSPACE_SETTINGS);
  publish({ ...DEFAULT_WORKSPACE_SETTINGS }, {});
  expect(applyInterfaceScale).not.toHaveBeenCalled();
  publish({ ...DEFAULT_WORKSPACE_SETTINGS, interfaceScale: 1.2 }, {});
  expect(applyInterfaceScale).toHaveBeenCalledOnce();
});

it.each(['restore', 'keep'] as const)(
  'settles every interrupted save when the user chooses %s, and asks nothing on the next open',
  async (choice) => {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-save-dialog-')));
    try {
      const metadata = path.join(directory, 'project.json');
      await fs.writeFile(metadata, 'saved');
      const stage = (name: string) =>
        stageScreenshotTransaction(directory, {
          kind: 'save',
          writes: [
            { relativePath: `${name}.md`, after: Buffer.from(name), expectedBefore: { state: 'absent' } },
            {
              relativePath: 'project.json',
              after: Buffer.from(name),
              expectedBefore: screenshotTransactionBaseline(Buffer.from('saved')),
            },
          ],
        });
      await stage('first');
      await stage('second');
      const showMessageBox = vi.fn(async () => ({ response: choice === 'restore' ? 0 : 1 }));
      const open = load<(target: string) => Promise<{ warnings: string[] }>>(
        'recoverNativeProjectTransactions',
        {
          recoverScreenshotTransactions,
          replayScreenshotTransaction,
          discardScreenshotTransaction,
          screenshotTransactionOperations: {
            write: atomicWrite,
            unlink: (target: string) => fs.unlink(target),
            removeDirectory: (target: string) => fs.rm(target, { recursive: true, force: true }),
          },
          trashOperations: undefined,
          recoverScreenshotTrashTransactions: async () => [],
          recoverContentTrashTransactions: async () => [],
          applyOpenDeleteRetention: async () => ({ pruned: 0, failures: [], warnings: [] }),
          diagnostics: { record: vi.fn() },
          mainWindow: {},
          dialog: { showMessageBox },
        },
      );
      const opened = await open(directory);
      // Restoring one save moves the project on, so the other is kept aside instead of failing the open.
      expect(showMessageBox).toHaveBeenCalledTimes(choice === 'restore' ? 1 : 2);
      expect(opened.warnings).toHaveLength(choice === 'restore' ? 1 : 0);
      const live = await fs.readFile(metadata, 'utf8');
      expect(choice === 'restore' ? ['first', 'second'] : ['saved']).toContain(live);
      showMessageBox.mockClear();
      expect((await open(directory)).warnings).toEqual([]);
      expect(showMessageBox).not.toHaveBeenCalled();
      expect(await fs.readFile(metadata, 'utf8')).toBe(live);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  },
);
