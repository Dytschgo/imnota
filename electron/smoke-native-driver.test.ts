// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import type { BrowserWindow } from 'electron';
import {
  NativeUiDriver,
  createSmokeCheckpoint,
  boundedSmokeDiagnostic,
  withSmokeDeadline,
  SMOKE_CAPTURE_PREPARATION,
  SMOKE_CANVAS_CAPTURE_PREPARATION,
  locatorWaitScript,
  SMOKE_RENDERER_DIAGNOSTIC,
  mapSourcePointToPromptPixel,
  pathIsWithin,
  safeArtifactPath,
  sourceBoxInteriorPoint,
  validateCreatedSmokeDirectory,
  type SmokeCapture,
} from './smoke-native-driver.js';

const temporary: string[] = [];
afterEach(async () => {
  for (const target of temporary.splice(0)) await fs.rm(target, { recursive: true, force: true });
});

describe('native smoke driver', () => {
  it.each(['Script failed to execute', 'Execution context was destroyed', 'Render frame was disposed'])(
    'does not report absence when a lookup rejects: %s',
    async (message) => {
      const executeJavaScript = vi.fn().mockRejectedValue(new Error(message));
      const window = { webContents: { executeJavaScript } } as unknown as BrowserWindow;
      await expect(new NativeUiDriver(window, 200).exists({ text: 'Undo' })).rejects.toThrow(message);
      expect(executeJavaScript).toHaveBeenCalledTimes(1);
    },
  );

  it('reports absence only after a successful lookup', async () => {
    const executeJavaScript = vi.fn().mockResolvedValue(null);
    const window = { webContents: { executeJavaScript } } as unknown as BrowserWindow;
    await expect(new NativeUiDriver(window, 200).exists({ text: 'Undo' })).resolves.toBe(false);
  });
  it.each(['hidden', 'missing'])(
    'samples failed-wait target geometry and post-failure event-loop lag: %s',
    async (mode) => {
      const renderer = {};
      const context = {
        window: renderer,
        globalThis: renderer,
        document: {
          body: { innerText: 'Synthetic library' },
          activeElement: null,
          hasFocus: () => false,
          querySelectorAll: () =>
            mode === 'missing'
              ? []
              : [
                  {
                    getAttribute: () => null,
                    textContent: 'Projects',
                    matches: () => false,
                    getBoundingClientRect: () => ({ x: 10, y: 20, width: 800, height: 600 }),
                  },
                ],
          addEventListener() {},
          removeEventListener() {},
        },
        MutationObserver: class {
          observe() {}
          disconnect() {}
        },
        HTMLLabelElement: class {},
        getComputedStyle: () => ({ visibility: 'hidden', display: 'block', opacity: '1' }),
        requestAnimationFrame: () => {},
        performance: { now: vi.fn().mockReturnValueOnce(10).mockReturnValueOnce(17) },
        setTimeout: (callback: () => void) => callback(),
      };
      let settled = false;
      const waiting = runInNewContext(locatorWaitScript({ selector: '.library' }, {}), context);
      void waiting.then(() => {
        settled = true;
      });
      const sample = await runInNewContext(SMOKE_RENDERER_DIAGNOSTIC, context);
      expect(sample).toMatchObject({
        sampledAt: expect.any(String),
        eventLoopLagMs: 7,
        documentHasFocus: false,
        wait: { locator: { selector: '.library' }, sampledAt: expect.any(String) },
      });
      expect(sample.wait.target).toEqual(
        mode === 'missing'
          ? null
          : {
              visible: false,
              visibility: 'hidden',
              display: 'block',
              opacity: '1',
              x: 10,
              y: 20,
              width: 800,
              height: 600,
              text: 'Projects',
              disabled: false,
            },
      );
      expect(settled).toBe(false); // Diagnostic sampling cannot satisfy readiness.
    },
  );

  it.each(['deferred', 'fast', 'failure', 'missing', 'wrong-action'] as const)(
    'observes only the new onboarding copy attempt (%s)',
    async (mode) => {
      const dataset = { copyAttempt: '1', copyAction: 'files', copyState: 'succeeded' };
      let observe!: () => void;
      const disconnect = vi.fn();
      const renderer: Record<string, unknown> = {};
      const executeJavaScript = vi.fn(async (source: string) =>
        runInNewContext(source, {
          window: renderer,
          document: { querySelector: () => ({ dataset }) },
          MutationObserver: class {
            constructor(callback: () => void) {
              observe = callback;
            }
            observe() {}
            disconnect = disconnect;
          },
        }),
      );
      const window = { webContents: { executeJavaScript } } as unknown as BrowserWindow;
      const driver = new NativeUiDriver(window, mode === 'missing' ? 30 : 2000);
      const complete = () => {
        dataset.copyAttempt = '2';
        dataset.copyAction = mode === 'wrong-action' ? 'rich' : 'files-rich';
        dataset.copyState = mode === 'failure' ? 'failed' : 'succeeded';
        observe();
      };
      const click = vi.spyOn(driver, 'click').mockImplementation(async () => {
        expect(renderer).toHaveProperty('__imnotaSmokeCopy');
        observe(); // The old enabled/successful state must not resolve the observation.
        if (mode !== 'missing') {
          dataset.copyAttempt = '2';
          dataset.copyAction = 'files-rich';
          dataset.copyState = 'pending';
          observe();
          if (mode !== 'deferred') complete();
        }
        return { x: 1, y: 2 };
      });
      let settled = false;
      const action = driver.clickOnboardingCopy({ text: 'Files + text', exact: true }, 'files-rich');
      void action.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      const result = ['failure', 'missing', 'wrong-action'].includes(mode)
        ? expect(action).rejects.toThrow(
            mode === 'failure'
              ? 'new onboarding copy attempt failed'
              : mode === 'missing'
                ? 'Renderer evaluation timed out'
                : 'Unexpected onboarding copy attempt',
          )
        : expect(action).resolves.toBe(2);
      await vi.waitFor(() => expect(click).toHaveBeenCalledOnce());
      if (mode === 'deferred') {
        expect(settled).toBe(false);
        complete();
      }
      await result;
      expect(click).toHaveBeenCalledTimes(1);
      expect(disconnect).toHaveBeenCalled();
      expect(renderer).not.toHaveProperty('__imnotaSmokeCopy');
    },
  );

  it('maps native source pixels through expanded bounds and prompt offsets', () => {
    expect(mapSourcePointToPromptPixel({ x: 1200, y: 400 }, { x: 160, y: 76 }, { x: 32, y: 80 })).toEqual({
      x: 1072,
      y: 404,
    });
  });

  it('chooses an interior annotation point away from transformer edge anchors', () => {
    expect(sourceBoxInteriorPoint({ x: 790, y: 501 }, { width: 260, height: 42 }, 0.31)).toEqual({
      x: 818,
      y: 508,
    });
  });

  it('accepts only dedicated real fixture/artifact directories and contained PNG names', async () => {
    const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-driver-test-')));
    temporary.push(parent);
    const fixture = path.join(parent, 'imnota-smoke-fixture');
    const artifacts = path.join(parent, 'imnota-verification-artifacts-test');
    await fs.mkdir(fixture);
    await fs.mkdir(artifacts);
    expect(await validateCreatedSmokeDirectory(fixture, 'fixture')).toBe(fixture);
    expect(await validateCreatedSmokeDirectory(artifacts, 'artifact')).toBe(artifacts);
    expect(safeArtifactPath(artifacts, '1280x800-workspace-dark.png')).toBe(
      path.join(artifacts, '1280x800-workspace-dark.png'),
    );
    expect(() => safeArtifactPath(artifacts, '../escape.png')).toThrow();
    expect(pathIsWithin(artifacts, artifacts)).toBe(false);
  });

  it.each([
    { width: 20, height: 20 },
    { width: 20, height: 0 },
    { width: 0, height: 0 },
  ])(
    'awaits visible image decoding at initial size %j without waiting on hidden lazy images',
    async (size) => {
      let completeVisible: (() => void) | undefined;
      let visibleStarted: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        visibleStarted = resolve;
      });
      const visibleDecode = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            completeVisible = resolve;
            visibleStarted!();
          }),
      );
      const lazyDecode = vi.fn(() => new Promise(() => undefined));
      const image = (overrides = {}) => ({
        getBoundingClientRect: () => ({ width: 20, height: 20, left: 0, top: 0, right: 20, bottom: 20 }),
        closest: () => null,
        parentElement: null,
        style: { display: 'block', visibility: 'visible' },
        decode: lazyDecode,
        ...overrides,
      });
      const frames = vi.fn((callback) => callback());
      const result = runInNewContext(SMOKE_CAPTURE_PREPARATION, {
        document: {
          fonts: { ready: Promise.resolve() },
          images: [
            image({
              decode: visibleDecode,
              getBoundingClientRect: () => ({
                ...size,
                left: 0,
                top: 0,
                right: size.width,
                bottom: size.height,
              }),
            }),
            image({ closest: () => ({ hidden: true }) }),
            image({ style: { display: 'none', visibility: 'visible' } }),
            image({ parentElement: { style: { display: 'none', visibility: 'visible' } } }),
            image({ style: { display: 'block', visibility: 'hidden' } }),
            image({
              getBoundingClientRect: () => ({
                width: 20,
                height: 20,
                left: 900,
                top: 0,
                right: 920,
                bottom: 20,
              }),
            }),
          ],
        },
        getComputedStyle: (element: { style: object }) => element.style,
        window: { innerWidth: 800, innerHeight: 600 },
        requestAnimationFrame: frames,
      });
      await started;
      expect(visibleDecode).toHaveBeenCalledOnce();
      expect(lazyDecode).not.toHaveBeenCalled();
      expect(frames).not.toHaveBeenCalled();
      completeVisible!();
      await result;
      expect(frames).toHaveBeenCalledTimes(2);
    },
  );

  it('enforces required operation deadlines and preserves operation errors', async () => {
    const failure = new Error('original operation failure');
    await expect(
      withSmokeDeadline(
        async () => {
          throw failure;
        },
        20,
        'test operation',
      ),
    ).rejects.toBe(failure);
    await expect(withSmokeDeadline(() => new Promise(() => undefined), 5, 'test operation')).rejects.toThrow(
      'test operation timed out after 5ms',
    );
  });

  it('preserves an explicit evaluation allowance longer than the driver default', async () => {
    const window = {
      webContents: {
        executeJavaScript: vi.fn(() => new Promise((resolve) => setTimeout(() => resolve('ready'), 20))),
      },
    } as unknown as BrowserWindow;
    await expect(new NativeUiDriver(window, 5).evaluate('existing longer prompt wait', 2_000)).resolves.toBe(
      'ready',
    );
  });

  it('times out a non-resolving renderer lookup and page capture', async () => {
    const window = {
      webContents: {
        executeJavaScript: vi.fn(() => new Promise(() => undefined)),
        capturePage: vi.fn(() => new Promise(() => undefined)),
      },
    } as unknown as BrowserWindow;
    const driver = new NativeUiDriver(window, 5);
    await expect(driver.waitFor({ selector: '.missing' })).rejects.toThrow('Renderer evaluation timed out');
    const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-driver-test-')));
    temporary.push(parent);
    vi.mocked(window.webContents.executeJavaScript).mockResolvedValue(undefined);
    await expect(driver.capture(parent, 'hung.png', 'none')).rejects.toThrow(
      'Page capture hung.png timed out',
    );
    await expect(fs.stat(path.join(parent, 'hung.png'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('bounds optional diagnostics without masking the original verification failure', async () => {
    await expect(boundedSmokeDiagnostic(async () => 'renderer state', 20)).resolves.toBe('renderer state');
    await expect(
      boundedSmokeDiagnostic(async () => {
        throw new Error('renderer gone');
      }, 20),
    ).resolves.toBeUndefined();
    await expect(boundedSmokeDiagnostic(() => new Promise(() => undefined), 5)).resolves.toBeUndefined();
  });

  it('persists fixture progress without replacing an existing artifact', async () => {
    const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-driver-test-')));
    temporary.push(parent);
    const artifacts = path.join(parent, 'imnota-verification-artifacts-progress');
    await fs.mkdir(artifacts);
    let time = 100;
    const checkpoint = await createSmokeCheckpoint(artifacts, () => time);
    time = 150;
    await checkpoint('history: before clipboard');
    time = 180;
    await checkpoint('history: clipboard complete');
    const target = path.join(artifacts, 'verification-progress.json');
    const recorded = await fs.readFile(target, 'utf8');
    expect(JSON.parse(recorded)).toEqual([
      { elapsedMs: 50, phase: 'history: before clipboard' },
      { elapsedMs: 80, phase: 'history: clipboard complete' },
    ]);
    await expect(createSmokeCheckpoint(artifacts)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await fs.readFile(target, 'utf8')).toBe(recorded);
    await expect(createSmokeCheckpoint(parent)).rejects.toThrow('test-only name');
  });

  it('uses trusted webContents input events for click, drag, wheel, and keyboard actions', async () => {
    const sendInputEvent = vi.fn();
    const executeJavaScript = vi.fn(async () => ({
      x: 10,
      y: 20,
      width: 100,
      height: 40,
      text: 'Target',
      disabled: false,
    }));
    const window = {
      webContents: {
        executeJavaScript,
        sendInputEvent,
        insertText: vi.fn(async () => {}),
        capturePage: vi.fn(async () => ({ isEmpty: () => false })),
      },
    } as unknown as BrowserWindow;
    const driver = new NativeUiDriver(window, 100);
    await driver.click({ text: 'Target' });
    expect(window.webContents.executeJavaScript).toHaveBeenCalledWith(
      expect.stringContaining('if (true) found.scrollIntoView'),
      true,
    );
    await driver.drag({ x: 1, y: 2 }, { x: 9, y: 10 }, 2);
    await driver.wheel({ x: 5, y: 6 }, 20, -10);
    await driver.press('ENTER');
    await driver.typeText('Typed text');

    expect(sendInputEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mouseDown', button: 'left', x: 60, y: 40 }),
    );
    expect(sendInputEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mouseWheel', deltaX: 20, deltaY: -10 }),
    );
    expect(sendInputEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'keyDown', keyCode: 'ENTER' }),
    );
    expect(window.webContents.insertText).toHaveBeenCalledWith('Typed text');
  });

  it.each(['Enter', 'ENTER', 'Return'])(
    'sends the complete %s sequence for native button activation',
    async (keyCode) => {
      const sendInputEvent = vi.fn();
      const window = { webContents: { sendInputEvent } } as unknown as BrowserWindow;
      await new NativeUiDriver(window, 100).press(keyCode);
      expect(sendInputEvent.mock.calls.map(([event]) => event)).toEqual([
        { type: 'keyDown', keyCode, modifiers: [] },
        { type: 'char', keyCode: '\r', modifiers: [] },
        { type: 'keyUp', keyCode, modifiers: [] },
      ]);
    },
  );

  it.each([true, false])(
    'requires the trusted drag endpoint before release and fails closed when absent (delivered: %s)',
    async (delivered) => {
      type Move = { isTrusted: boolean; buttons: number; clientX: number; clientY: number };
      const listeners = new Set<(event: Move) => void>();
      const frames: Array<() => void> = [];
      const renderer: Record<string, unknown> = {};
      const executeJavaScript = vi.fn(async (source: string) =>
        runInNewContext(source, {
          window: renderer,
          document: {
            addEventListener: (_type: string, listener: (event: Move) => void) => listeners.add(listener),
            removeEventListener: (_type: string, listener: (event: Move) => void) =>
              listeners.delete(listener),
          },
          requestAnimationFrame: (callback: () => void) => frames.push(callback),
          cancelAnimationFrame: () => frames.splice(0),
        }),
      );
      const sendInputEvent = vi.fn();
      const window = { webContents: { executeJavaScript, sendInputEvent } } as unknown as BrowserWindow;
      const action = new NativeUiDriver(window, delivered ? 2_000 : 100).drag(
        { x: 1, y: 2 },
        { x: 9, y: 10 },
        1,
      );
      const result = delivered ? action : expect(action).rejects.toThrow('Renderer evaluation timed out');
      await vi.waitFor(() =>
        expect(executeJavaScript).toHaveBeenCalledWith('window.__imnotaSmokeDrag.ready', true),
      );
      const emit = (event: Move) => {
        for (const listener of listeners) listener(event);
      };
      emit({ isTrusted: false, buttons: 1, clientX: 9, clientY: 10 });
      emit({ isTrusted: true, buttons: 1, clientX: 8, clientY: 10 });
      emit({ isTrusted: true, buttons: 0, clientX: 9, clientY: 10 });
      expect(frames).toHaveLength(0);
      expect(sendInputEvent.mock.calls.some(([event]) => event.type === 'mouseUp')).toBe(false);
      if (delivered) {
        emit({ isTrusted: true, buttons: 1, clientX: 9, clientY: 10 });
        expect(frames).toHaveLength(1);
        frames.shift()!();
        expect(sendInputEvent.mock.calls.some(([event]) => event.type === 'mouseUp')).toBe(false);
        frames.shift()!();
      }
      await result;
      expect(sendInputEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'mouseUp', x: 9, y: 10 }));
      expect(sendInputEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'mouseMove', x: 9, y: 10, modifiers: ['leftbuttondown'] }),
      );
      expect(listeners.size).toBe(0);
      expect(renderer).not.toHaveProperty('__imnotaSmokeDrag');
    },
  );

  it('waits for a temporarily disabled control before sending native mouse input', async () => {
    let reads = 0;
    const sendInputEvent = vi.fn(() => {
      expect(reads).toBeGreaterThan(1);
    });
    const window = {
      webContents: {
        executeJavaScript: vi.fn(async () => ({
          x: 10,
          y: 20,
          width: 100,
          height: 40,
          text: 'Save',
          disabled: ++reads === 1,
        })),
        sendInputEvent,
        capturePage: vi.fn(async () => ({ isEmpty: () => false })),
      },
    } as unknown as BrowserWindow;
    await new NativeUiDriver(window, 1_000).click({ text: 'Save' });
    expect(sendInputEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mouseDown', button: 'left' }),
    );
  });

  it('waits for the presented frame and uses its updated bounds for a single native click', async () => {
    let presented = false;
    let completeFrame!: () => void;
    let startedFrame!: () => void;
    const started = new Promise<void>((resolve) => {
      startedFrame = resolve;
    });
    const sendInputEvent = vi.fn();
    const executeJavaScript = vi.fn(async () => ({
      x: presented ? 100 : 10,
      y: 20,
      width: 40,
      height: 20,
      disabled: false,
    }));
    const window = {
      webContents: {
        executeJavaScript,
        sendInputEvent,
        capturePage: vi.fn(
          () =>
            new Promise((resolve) => {
              completeFrame = () => {
                presented = true;
                resolve({ isEmpty: () => false });
              };
              startedFrame();
            }),
        ),
      },
    } as unknown as BrowserWindow;
    const click = new NativeUiDriver(window, 1_000).click({ text: 'Create project' });
    await started;
    expect(executeJavaScript).toHaveBeenLastCalledWith(SMOKE_CAPTURE_PREPARATION, true);
    expect(sendInputEvent).not.toHaveBeenCalled();
    completeFrame();
    await click;
    expect(sendInputEvent.mock.calls.map(([event]) => event.type)).toEqual([
      'mouseMove',
      'mouseDown',
      'mouseUp',
    ]);
    expect(sendInputEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mouseDown', x: 120, y: 30 }),
    );
  });

  it.each(['empty', 'hung'])('refuses native input when the presented frame is %s', async (state) => {
    const sendInputEvent = vi.fn();
    const window = {
      webContents: {
        executeJavaScript: vi.fn(async () => ({ x: 0, y: 0, width: 10, height: 10, disabled: false })),
        sendInputEvent,
        capturePage: vi.fn(() =>
          state === 'empty' ? Promise.resolve({ isEmpty: () => true }) : new Promise(() => undefined),
        ),
      },
    } as unknown as BrowserWindow;
    await expect(new NativeUiDriver(window, 20).click({ text: 'Create project' })).rejects.toThrow(
      state === 'empty' ? 'Native click frame is empty' : 'Native click frame timed out',
    );
    expect(sendInputEvent).not.toHaveBeenCalled();
  });

  it('queues both native clicks before a delayed scheduler can split the gesture', async () => {
    const sendInputEvent = vi.fn();
    const window = { webContents: { sendInputEvent } } as unknown as BrowserWindow;
    const action = new NativeUiDriver(window, 100).doubleClick({ x: 20, y: 30 });
    // No timers or promise continuations have run yet: all input must be queued.
    expect(sendInputEvent.mock.calls.map(([event]) => [event.type, event.clickCount])).toEqual([
      ['mouseMove', undefined],
      ['mouseDown', 1],
      ['mouseUp', 1],
      ['mouseDown', 2],
      ['mouseUp', 2],
    ]);
    await action;
  });

  it('sizes and verifies the renderer CSS viewport instead of the outer window frame', async () => {
    const setContentSize = vi.fn();
    const executeJavaScript = vi.fn(async () => ({ width: 1280, height: 800 }));
    const window = {
      setContentSize,
      webContents: { executeJavaScript },
    } as unknown as BrowserWindow;

    await new NativeUiDriver(window, 100).resize({ width: 1280, height: 800 });

    expect(setContentSize).toHaveBeenCalledWith(1280, 800, false);
    expect(executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('window.innerWidth'), true);
  });

  it('reports a replaced renderer execution context without retrying the failed wait', async () => {
    const executeJavaScript = vi
      .fn()
      .mockRejectedValueOnce(new Error('Script failed to execute'))
      .mockResolvedValueOnce({ x: 4, y: 8, width: 20, height: 10, text: 'Ready', disabled: false });
    const window = { webContents: { executeJavaScript } } as unknown as BrowserWindow;

    await expect(new NativeUiDriver(window, 200).waitFor({ text: 'Ready' })).rejects.toThrow(
      'Script failed to execute',
    );
    expect(executeJavaScript).toHaveBeenCalledTimes(1);
  });

  it('waits through startup in one renderer evaluation and resolves the first ready frame', async () => {
    let frame: (() => void) | undefined;
    let mounted = false;
    const element = {
      getAttribute: () => null,
      textContent: 'Projects',
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 800, height: 600 }),
      matches: () => false,
    };
    const executeJavaScript = vi.fn((source: string) =>
      runInNewContext(source, {
        document: {
          querySelectorAll: () => (mounted ? [element] : []),
          addEventListener() {},
          removeEventListener() {},
        },
        MutationObserver: class {
          observe() {}
          disconnect() {}
        },
        getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
        HTMLLabelElement: class {},
        requestAnimationFrame: (callback: () => void) => {
          frame = callback;
        },
      }),
    );
    const window = { webContents: { executeJavaScript } } as unknown as BrowserWindow;
    const ready = new NativeUiDriver(window).waitFor({ selector: '.library' });
    await Promise.resolve();
    expect(frame).toBeTypeOf('function');
    frame!(); // Healthy startup has not mounted the library yet.
    mounted = true;
    frame!();
    await expect(ready).resolves.toMatchObject({ text: 'Projects', width: 800 });
    expect(executeJavaScript).toHaveBeenCalledOnce();
  });

  it('keeps absent and enabled locator conditions in the renderer wait', async () => {
    const disabled = {
      getAttribute: () => null,
      textContent: 'Saving',
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 20, height: 20 }),
      matches: () => true,
    };
    let elements = [disabled];
    let frame!: () => void;
    const context = {
      document: { querySelectorAll: () => elements, addEventListener() {}, removeEventListener() {} },
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
      getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
      HTMLLabelElement: class {},
      requestAnimationFrame: (callback: () => void) => {
        frame = callback;
      },
    };
    const absent = runInNewContext(locatorWaitScript({ selector: '.saving' }, { absent: true }), context);
    elements = [];
    frame();
    await expect(absent).resolves.toMatchObject({ width: 0 });
    elements = [disabled];
    const enabled = runInNewContext(locatorWaitScript({ text: 'Saving' }, { enabled: true }), context);
    frame(); // A present but disabled control is not ready.
    disabled.matches = () => false;
    frame();
    await expect(enabled).resolves.toMatchObject({ disabled: false });
  });

  it.each(['mutation', 'focus'])(
    'observes %s readiness even when the window receives no animation frame',
    async (signal) => {
      let ready = false;
      let mutation!: () => void;
      const listeners = new Map<string, () => void>();
      const disconnect = vi.fn();
      const cancelFrame = vi.fn();
      const element = {
        getAttribute: () => null,
        textContent: 'Ready',
        getBoundingClientRect: () => ({ x: 0, y: 0, width: 200, height: 100 }),
        matches: () => false,
      };
      const result = runInNewContext(
        locatorWaitScript({ selector: signal === 'focus' ? 'summary:focus' : '.library' }, {}),
        {
          document: {
            querySelectorAll: () => (ready ? [element] : []),
            addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
            removeEventListener: (name: string) => listeners.delete(name),
          },
          MutationObserver: class {
            constructor(callback: () => void) {
              mutation = callback;
            }
            observe() {}
            disconnect = disconnect;
          },
          getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
          HTMLLabelElement: class {},
          requestAnimationFrame: () => 1,
          cancelAnimationFrame: cancelFrame,
        },
      );
      ready = true;
      if (signal === 'mutation') mutation();
      else listeners.get('focusin')!();
      await expect(result).resolves.toMatchObject({ text: 'Ready' });
      expect(disconnect).toHaveBeenCalledOnce();
      expect(cancelFrame).toHaveBeenCalledWith(1);
      expect(listeners.size).toBe(0);
    },
  );

  it('fails a never-ready startup at the unchanged deadline with the locator and no evaluation retry', async () => {
    vi.useFakeTimers();
    try {
      const executeJavaScript = vi.fn((source: string) =>
        runInNewContext(source, {
          document: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
          MutationObserver: class {
            observe() {}
            disconnect() {}
          },
          requestAnimationFrame: () => {},
        }),
      );
      const window = { webContents: { executeJavaScript } } as unknown as BrowserWindow;
      const failure = expect(new NativeUiDriver(window).waitFor({ selector: '.library' })).rejects.toThrow(
        'Failed waiting for {"selector":".library"} within 15000ms',
      );
      await vi.advanceTimersByTimeAsync(15_000);
      await failure;
      expect(executeJavaScript).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['loading', 'failed', 'ready', 'no-canvas'])(
    'checks off-DOM canvas readiness before capturing: %s',
    async (state) => {
      let check!: () => void;
      const disconnect = vi.fn();
      let loading = state === 'loading' || state === 'failed';
      const canvas = {
        querySelector: (selector: string) =>
          selector.includes('canvas-load-state')
            ? loading
              ? { dataset: { state } }
              : null
            : loading
              ? null
              : { width: 1920, height: 1080 },
      };
      let settled = false;
      const ready = runInNewContext(SMOKE_CANVAS_CAPTURE_PREPARATION, {
        document: { body: {}, querySelectorAll: () => (state === 'no-canvas' ? [] : [canvas]) },
        MutationObserver: class {
          constructor(callback: () => void) {
            check = callback;
          }
          observe() {}
          disconnect = disconnect;
        },
      });
      void ready.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      if (state === 'failed') {
        await expect(ready).rejects.toThrow('selected screenshot failed to load');
      } else {
        if (state === 'loading') {
          await Promise.resolve();
          expect(settled).toBe(false);
          loading = false;
          check();
        }
        await ready;
      }
      expect(disconnect).toHaveBeenCalledOnce();
    },
  );

  it.each([
    'missing-canvas',
    'loading',
    'missing-stage',
    'zero-width',
    'zero-height',
    'wrong-screenshot',
    'wrong-dimensions',
  ])('waits for the intended screenshot after a canvas remount: %s', async (initial) => {
    let state = initial;
    let check!: () => void;
    const disconnect = vi.fn();
    const canvas = {
      querySelector: (selector: string) => {
        if (selector.includes('canvas-load-state'))
          return state === 'loading' ? { dataset: { state: 'loading' } } : null;
        if (selector.includes('canvas-meta'))
          return { textContent: state === 'wrong-dimensions' ? '100 × 100' : '1920 × 1080' };
        if (state === 'missing-stage') return null;
        return {
          width: state === 'zero-width' ? 0 : 800,
          height: state === 'zero-height' ? 0 : 600,
        };
      },
    };
    const executeJavaScript = vi.fn((source: string) =>
      runInNewContext(source, {
        document: {
          body: {},
          querySelectorAll: () => (state === 'missing-canvas' ? [] : [canvas]),
          querySelector: (selector: string) => {
            expect(selector).toBe('.shot-item.active [data-testid="screenshot-fixture"]');
            return state === 'wrong-screenshot' ? null : {};
          },
        },
        MutationObserver: class {
          constructor(callback: () => void) {
            check = callback;
          }
          observe() {}
          disconnect = disconnect;
        },
      }),
    );
    const window = { webContents: { executeJavaScript } } as unknown as BrowserWindow;
    let settled = false;
    const ready = new NativeUiDriver(window).waitForScreenshotCanvas({
      id: 'fixture',
      originalWidth: 1920,
      originalHeight: 1080,
    });
    void ready.then(() => {
      settled = true;
    });
    await Promise.resolve();
    check(); // Repeated DOM changes cannot make an incomplete screenshot ready.
    await Promise.resolve();
    expect(settled).toBe(false);
    state = 'ready';
    check();
    await ready;
    expect(settled).toBe(true);
    expect(executeJavaScript).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it.each(['failed', 'loading'])('fails loudly when the screenshot stays %s', async (state) => {
    vi.useFakeTimers();
    try {
      const executeJavaScript = vi.fn((source: string) =>
        runInNewContext(source, {
          document: {
            body: {},
            querySelectorAll: () => [{ querySelector: () => ({ dataset: { state } }) }],
          },
          MutationObserver: class {
            observe() {}
            disconnect() {}
          },
        }),
      );
      const window = { webContents: { executeJavaScript } } as unknown as BrowserWindow;
      const ready = new NativeUiDriver(window, 50).waitForScreenshotCanvas();
      const failure = expect(ready).rejects.toThrow(
        state === 'failed'
          ? 'selected screenshot failed to load'
          : 'Selected screenshot canvas did not render within 50ms',
      );
      await vi.advanceTimersByTimeAsync(50);
      await failure;
      expect(executeJavaScript).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails a viewport matrix entry when the OS clamps its content size', async () => {
    const window = {
      setContentSize: vi.fn(),
      webContents: {
        executeJavaScript: vi.fn(async () => ({ width: 1920, height: 1040 })),
      },
    } as unknown as BrowserWindow;

    await expect(new NativeUiDriver(window, 100).resize({ width: 3440, height: 1440 })).rejects.toThrow(
      'OS clamped the requested 3440x1440 CSS viewport to 1920x1040',
    );
  });

  it('records CSS viewport, PNG pixels, and device-pixel ratio separately', async () => {
    const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-driver-test-')));
    temporary.push(parent);
    const artifacts = path.join(parent, 'imnota-verification-artifacts-capture');
    await fs.mkdir(artifacts);
    const png = Buffer.from('captured-png');
    const window = {
      webContents: {
        capturePage: vi.fn(async () => ({
          isEmpty: () => false,
          toPNG: () => png,
          getSize: () => ({ width: 2560, height: 1600 }),
        })),
        executeJavaScript: vi.fn(async (source: string) =>
          source.includes('cssViewport:')
            ? {
                cssViewport: { width: 1280, height: 800 },
                devicePixelRatio: 2,
              }
            : undefined,
        ),
      },
    } as unknown as BrowserWindow;

    const capture = await new NativeUiDriver(window, 1_000).capture(artifacts, 'matrix.png', 'none');

    expect(capture).toEqual({
      path: path.join(artifacts, 'matrix.png'),
      cssViewport: { width: 1280, height: 800 },
      pngPixels: { width: 2560, height: 1600 },
      devicePixelRatio: 2,
    });
    expect(await fs.readFile(capture.path)).toEqual(png);
    expect(window.webContents.capturePage).toHaveBeenCalledTimes(3);
    expect(window.webContents.executeJavaScript).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('const capture = true'),
      true,
    );
    expect(window.webContents.executeJavaScript).toHaveBeenNthCalledWith(2, SMOKE_CAPTURE_PREPARATION, true);
  });

  it.each([
    'before-frames',
    'initial-gap',
    'initial-loading',
    'churning',
    'third-frame',
    'transient-remount',
    'missing-canvas',
    'wrong-screenshot',
    'wrong-dimensions',
    'deadline',
    'failed',
    'no-canvas',
    'selected-text',
    'selected-drawing',
    'stage-replaced',
    'settled-churn',
  ])('guards captured pixels across canvas changes: %s', async (scenario) => {
    const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-driver-test-')));
    temporary.push(parent);
    const artifacts = path.join(parent, 'imnota-verification-artifacts-remount');
    await fs.mkdir(artifacts);
    vi.useFakeTimers();
    try {
      const expected = { id: 'fixture', originalWidth: 1920, originalHeight: 1080 };
      const observers = new Set<() => void>();
      const notify = () => {
        for (const check of [...observers]) check();
      };
      let loading = false;
      let failed = false;
      let missing = false;
      let wrongScreenshot = false;
      let wrongDimensions = false;
      let stage = { width: 800, height: 600 };
      let recovered = false;
      const canvasFree = ['no-canvas', 'selected-text', 'selected-drawing'].includes(scenario);
      const selected = { getAttribute: () => `screenshot-${canvasFree ? scenario : 'fixture'}` };
      const canvas = {
        querySelector: (selector: string) => {
          if (selector.includes('canvas-load-state'))
            return loading ? { dataset: { state: failed ? 'failed' : 'loading' } } : null;
          if (selector.includes('canvas-meta'))
            return { textContent: wrongDimensions ? '100 × 100' : '1920 × 1080' };
          return loading ? null : stage;
        },
      };
      const renderer = {};
      const context = {
        window: renderer,
        document: {
          body: {},
          fonts: { ready: Promise.resolve() },
          images: [],
          querySelectorAll: () => (canvasFree || missing ? [] : [canvas]),
          querySelector: () => (wrongScreenshot || scenario === 'no-canvas' ? null : selected),
        },
        MutationObserver: class {
          constructor(private check: () => void) {}
          observe() {
            observers.add(this.check);
          }
          disconnect() {
            observers.delete(this.check);
          }
        },
        requestAnimationFrame: (callback: () => void) => callback(),
      };
      const executeJavaScript = vi.fn((source: string) => {
        if (source.includes('cssViewport:'))
          return Promise.resolve({ cssViewport: { width: 1280, height: 800 }, devicePixelRatio: 1 });
        return runInNewContext(source, context);
      });
      const capturePage = vi.fn(async () => {
        const value = recovered || canvasFree ? 'loaded' : 'loading';
        const changeAt = scenario === 'third-frame' || scenario === 'transient-remount' ? 3 : 1;
        if (scenario === 'churning' || (scenario === 'settled-churn' && capturePage.mock.calls.length <= 2)) {
          // Each new stage is already loaded by the post-frame check; none may
          // extend the one capture budget or contribute to an accepted sequence.
          vi.setSystemTime(Date.now() + 200);
          stage = { width: 800, height: 600 };
          notify();
          if (scenario === 'settled-churn') recovered = true;
        } else if (scenario === 'stage-replaced' && capturePage.mock.calls.length === 1) {
          stage = { width: 800, height: 600 };
          notify();
          recovered = true;
        } else if (
          !canvasFree &&
          scenario !== 'initial-gap' &&
          scenario !== 'initial-loading' &&
          capturePage.mock.calls.length === changeAt
        ) {
          loading = true;
          missing = scenario === 'missing-canvas';
          wrongScreenshot = scenario === 'wrong-screenshot';
          wrongDimensions = scenario === 'wrong-dimensions';
          failed = scenario === 'failed';
          notify();
          if (scenario === 'transient-remount') {
            loading = false;
            stage = { width: 800, height: 600 };
            notify();
            recovered = true;
          }
        }
        return {
          isEmpty: () => false,
          toPNG: () => Buffer.from(value),
          getSize: () => ({ width: 1280, height: 800 }),
        };
      });
      const window = { webContents: { executeJavaScript, capturePage } } as unknown as BrowserWindow;
      const driver = new NativeUiDriver(window, 1_000);
      // Establish the same successful workflow wait that preceded the failed artifact.
      if (!canvasFree) await driver.waitForScreenshotCanvas(expected);
      if (scenario === 'initial-gap') missing = true;
      if (scenario === 'initial-loading') loading = true;
      const result = driver.capture(
        artifacts,
        'remount.png',
        scenario === 'before-frames' || scenario === 'initial-gap' ? expected : 'none',
      );
      // Observe rejection immediately even when fake time advances before awaiting it.
      void result.catch(() => undefined);
      const failure =
        scenario === 'deadline' || scenario === 'failed' || scenario === 'churning'
          ? expect(result).rejects.toThrow(
              scenario === 'failed'
                ? 'selected screenshot failed to load'
                : scenario === 'churning'
                  ? 'Readiness restarts: 4 (stage-replaced=4)'
                  : 'Readiness restarts: 1 (loading=1)',
            )
          : undefined;
      void failure?.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(200);
      if (canvasFree) {
        await vi.advanceTimersByTimeAsync(800);
        const capture = await result;
        expect(await fs.readFile(capture.path, 'utf8')).toBe('loaded');
        expect(capture).not.toHaveProperty('readinessRestarts');
        expect(capturePage).toHaveBeenCalledTimes(3);
      } else if (failure) {
        await vi.advanceTimersByTimeAsync(800);
        await failure;
        await expect(fs.stat(path.join(artifacts, 'remount.png'))).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        if (!['transient-remount', 'stage-replaced', 'settled-churn'].includes(scenario)) {
          await expect(fs.stat(path.join(artifacts, 'remount.png'))).rejects.toMatchObject({
            code: 'ENOENT',
          });
          // The original identity and dimensions must remain required after a remount.
          loading = false;
          if (missing || wrongScreenshot || wrongDimensions) {
            notify();
            await vi.advanceTimersByTimeAsync(100);
            expect(capturePage.mock.calls.length).toBe(scenario === 'initial-gap' ? 0 : 1);
          }
          missing = wrongScreenshot = wrongDimensions = false;
          recovered = true;
          stage = { width: 800, height: 600 };
          notify();
        }
        await vi.advanceTimersByTimeAsync(200);
        const capture = await result;
        expect(await fs.readFile(capture.path, 'utf8')).toBe('loaded');
        const reasons =
          scenario === 'initial-gap' || scenario === 'initial-loading'
            ? undefined
            : scenario === 'missing-canvas'
              ? { 'missing-canvas': 1 }
              : scenario === 'wrong-screenshot'
                ? { loading: 1, 'selection-changed': 1 }
                : scenario === 'wrong-dimensions'
                  ? { loading: 1, 'dimensions-changed': 1 }
                  : scenario === 'stage-replaced'
                    ? { 'stage-replaced': 1 }
                    : scenario === 'settled-churn'
                      ? { 'stage-replaced': 2 }
                      : scenario === 'transient-remount'
                        ? { loading: 1, 'stage-replaced': 1 }
                        : { loading: 1 };
        if (reasons) {
          // Workflow reports serialize the full capture objects in artifacts.
          const evidence = JSON.parse(JSON.stringify({ artifacts: [capture] })) as {
            artifacts: SmokeCapture[];
          };
          expect(evidence.artifacts[0].readinessRestarts).toEqual({
            count: scenario === 'settled-churn' ? 2 : 1,
            reasons,
          });
        } else expect(capture).not.toHaveProperty('readinessRestarts');
        expect(capturePage.mock.calls.length).toBe(
          scenario === 'third-frame' || scenario === 'transient-remount'
            ? 6
            : scenario === 'settled-churn'
              ? 5
              : scenario === 'initial-gap' || scenario === 'initial-loading'
                ? 3
                : 4,
        );
      }
      expect(renderer).not.toHaveProperty('__imnotaSmokeCanvasCapture');
      expect(observers.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('discards partial compositor frames and requires three consecutive settled captures', async () => {
    const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-driver-test-')));
    temporary.push(parent);
    const artifacts = path.join(parent, 'imnota-verification-artifacts-settled');
    await fs.mkdir(artifacts);
    const frame = (value: string) => ({
      isEmpty: () => false,
      toPNG: () => Buffer.from(value),
      getSize: () => ({ width: 1280, height: 800 }),
    });
    const capturePage = vi
      .fn()
      .mockResolvedValueOnce(frame('partial'))
      .mockResolvedValueOnce(frame('partial'))
      .mockResolvedValue(frame('settled'));
    const window = {
      webContents: {
        capturePage,
        executeJavaScript: vi.fn(async (source: string) =>
          source.includes('cssViewport:')
            ? {
                cssViewport: { width: 1280, height: 800 },
                devicePixelRatio: 1,
              }
            : undefined,
        ),
      },
    } as unknown as BrowserWindow;
    const result = await new NativeUiDriver(window, 1_000).capture(artifacts, 'settled.png', 'none');
    expect(await fs.readFile(result.path)).toEqual(Buffer.from('settled'));
    expect(capturePage).toHaveBeenCalledTimes(5);

    capturePage.mockImplementation(async () => frame(String(capturePage.mock.calls.length)));
    await expect(new NativeUiDriver(window, 100).capture(artifacts, 'moving.png', 'none')).rejects.toThrow(
      'did not settle',
    );
    await expect(fs.stat(path.join(artifacts, 'moving.png'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
