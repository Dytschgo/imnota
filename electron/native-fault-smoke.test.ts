// @vitest-environment node
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { watch } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import type { FaultObservation } from '../src/shared/native-faults.js';
import {
  createNativeFaultProject,
  editExternalFaultMember,
  observeRecoveryReload,
  queueUndoSave,
} from './native-fault-smoke.js';
import { NativeUiDriver } from './smoke-native-driver.js';

vi.mock('electron', () => ({ nativeImage: {} }));

it.each(['before', 'after'] as const)(
  'checks the new renderer when its document loads %s the save receipt',
  async (loadOrder) => {
    const webContents = new EventEmitter();
    const driver = new NativeUiDriver({ webContents } as unknown as BrowserWindow);
    const fixture = { selector: '[data-testid="screenshot-restored"]' };
    let loaded = false;
    const finishLoad = () => {
      loaded = true;
      webContents.emit('dom-ready');
    };
    const wait = vi.spyOn(driver, 'waitFor').mockImplementation(async () => {
      if (!loaded) throw new Error('WebFrame was removed before script could run');
      return { x: 0, y: 0, width: 20, height: 20, disabled: false, text: '' };
    });
    const save = vi.fn(async () => {
      if (loadOrder === 'before') finishLoad();
    });
    const result = observeRecoveryReload(driver, save, fixture).then(
      () => undefined,
      (error: unknown) => error,
    );
    if (loadOrder === 'after') {
      await Promise.resolve();
      expect(wait).not.toHaveBeenCalled();
      finishLoad();
    }
    expect(await result).toBeUndefined();
    expect(save).toHaveBeenCalledOnce();
    expect(wait.mock.calls.map(([locator]) => locator)).toEqual([
      fixture,
      { selector: '[data-testid="error-fallback-app"]' },
    ]);
    expect(webContents.listenerCount('dom-ready')).toBe(0);
  },
);

it('fails on a missing recovery load and removes its listener', async () => {
  vi.useFakeTimers();
  const webContents = new EventEmitter();
  const driver = new NativeUiDriver({ webContents } as unknown as BrowserWindow);
  const wait = vi.spyOn(driver, 'waitFor');
  try {
    const result = observeRecoveryReload(driver, async () => {}, { selector: '.fixture' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await result).toMatchObject({ message: 'Recovery document load timed out after 15000ms.' });
    expect(wait).not.toHaveBeenCalled();
    expect(webContents.listenerCount('dom-ready')).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['slow', 'stuck'] as const)(
  'bounds each native fixture operation independently (%s)',
  async (mode) => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const snapshot = {
      projectPath: '/fixture',
      project: { collections: [{ id: 'collection' }], contentItems: [{ id: 'text', kind: 'text' }] },
    };
    const api = Object.fromEntries(
      [
        'createProject',
        'importImageFiles',
        'createContentItem',
        'loadContentItem',
        'saveContentItem',
        'loadProject',
      ].map((method) => [
        method,
        async () => {
          calls.push(method);
          if (mode === 'stuck' && method === 'importImageFiles') await new Promise(() => {});
          await new Promise((resolve) => setTimeout(resolve, 3000));
          return method === 'loadContentItem' ? { contentRevision: 'revision' } : snapshot;
        },
      ]),
    );
    const driver = new NativeUiDriver({
      webContents: {
        executeJavaScript: (source: string) => runInNewContext(source, { window: { imnota: api } }),
      },
    } as unknown as BrowserWindow);
    const pending = createNativeFaultProject(driver, 'Fixture', '/fixture.png');
    const result = pending.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    try {
      await vi.advanceTimersByTimeAsync(mode === 'slow' ? 21000 : 17999);
      if (mode === 'slow') {
        expect(await result).toEqual({ value: snapshot });
        expect(calls).toEqual([
          'createProject',
          'importImageFiles',
          'createContentItem',
          'createContentItem',
          'loadContentItem',
          'saveContentItem',
          'loadProject',
        ]);
      } else {
        let settled = false;
        void result.then(() => {
          settled = true;
        });
        await Promise.resolve();
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await result).toMatchObject({
          error: { message: expect.stringContaining('importImageFiles') },
        });
        expect(calls).toEqual(['createProject', 'importImageFiles']);
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([null, 'old-revision'])(
  'does not edit a reopened fixture with watch revision %s before the expected revision',
  async (initialRevision) => {
    const temporaryRoot = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(temporaryRoot, 'imnota-native-watch-ready-'));
    const target = path.join(root, 'description.md');
    const original = 'fixture-own-shot';
    await fs.writeFile(target, original);
    // Make Date's loss of fractional milliseconds observable on every run.
    const fixtureTime = 1_700_000_000.00075;
    await fs.utimes(target, fixtureTime, fixtureTime);
    let release!: (value: FaultObservation) => void;
    const pendingWatch = new Promise<FaultObservation>((resolve) => {
      release = resolve;
    });
    const observation = (revision: string | null) =>
      ({
        acceptedRevision: revision,
        pendingMetadata: false,
        nativeMutations: 0,
      }) as FaultObservation;
    let requested!: () => void;
    const firstObservation = new Promise<void>((resolve) => {
      requested = resolve;
    });
    let attempts = 0;
    const controller = {
      caseEvents: [],
      command: vi.fn(async () => {
        if (++attempts === 1) return observation(initialRevision);
        requested();
        return pendingWatch;
      }),
    };
    let watcher: ReturnType<typeof watch> | undefined;
    const edit = editExternalFaultMember(controller, target, 'ready-revision');
    try {
      // An early completion means the edit escaped before monitoring existed.
      await Promise.race([firstObservation, edit]);
      expect(await fs.readFile(target, 'utf8')).toBe(original);
      const notification = new Promise<void>((resolve, reject) => {
        // Observe this in-place file edit, not directory membership. macOS uses
        // kqueue for files instead of the asynchronously started FSEvents stream.
        watcher = watch(target, () => resolve());
        watcher.once('error', reject);
      });
      // Watch creation can follow a filesystem completion partway through poll.
      // Cross two check phases so a new poll installs the kqueue registration.
      const releaseAfterPoll = setImmediate()
        .then(() => setImmediate())
        .then(() => release(observation('ready-revision')));
      const [result] = await Promise.all([edit, notification, releaseAfterPoll]);
      expect(await fs.readFile(target, 'utf8')).toBe('fixture-ext-shot');
      expect(result.next.length).toBe(result.prior.length);
      // Numeric utimes preserves sub-millisecond metadata within native precision.
      expect((await fs.stat(target)).mtimeMs).toBeCloseTo(result.priorStat.mtimeMs, 2);
    } finally {
      release(observation('ready-revision'));
      await edit.catch(() => undefined);
      watcher?.close();
      expect(path.dirname(root)).toBe(temporaryRoot);
      expect(path.basename(root)).toMatch(/^imnota-native-watch-ready-/);
      await fs.rm(root, { recursive: true });
    }
  },
);

it('holds Undo until the real save response arrives even past the original toast lifetime', async () => {
  vi.useFakeTimers();
  try {
    const started = Date.now();
    const command = vi.fn(
      async () => ({ pendingMetadata: true, acceptedRevision: 'saved' }) as FaultObservation,
    );
    const controller = {
      command,
      get uiSaveBlocked() {
        return Date.now() - started >= 4500;
      },
    };
    const ready = vi.fn();
    const waiting = queueUndoSave(controller).then(ready);
    await vi.advanceTimersByTimeAsync(4000);
    expect(ready).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    await waiting;
    expect(ready).toHaveBeenCalledOnce();
    expect(command).toHaveBeenNthCalledWith(1, 'queue-fixture-metadata');
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  [{ pendingMetadata: false }, 'not queued'],
  [{ externalChange: 'watch event' }, 'external change'],
  [{ error: 'failed' }, 'save error'],
] as const)('rejects unsafe Undo save state %j', async (state, message) => {
  const command = async () => ({ pendingMetadata: true, ...state }) as FaultObservation;
  await expect(queueUndoSave({ command, uiSaveBlocked: true })).rejects.toThrow(message);
});

it('fails a missing save response without substituting a timer for the barrier', async () => {
  vi.useFakeTimers();
  try {
    const command = async () => ({ pendingMetadata: true }) as FaultObservation;
    const result = expect(queueUndoSave({ command, uiSaveBlocked: false })).rejects.toThrow('15 seconds');
    await vi.advanceTimersByTimeAsync(15000);
    await result;
  } finally {
    vi.useRealTimers();
  }
});
