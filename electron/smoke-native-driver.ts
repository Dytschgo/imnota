import type { BrowserWindow, Rectangle, WebContents } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from './files.js';

export type SmokeCheckpoint = (phase: string) => Promise<void>;

// Hidden settings panels retain lazy images that Chromium may never request.
// Only images that can contribute pixels to this viewport need to decode.
export const SMOKE_CAPTURE_PREPARATION = `(async () => {
  await document.fonts.ready;
  const visibleImages = [...document.images].filter(image => {
    const rect = image.getBoundingClientRect();
    const style = getComputedStyle(image);
    if (image.closest('[hidden]') || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    for (let element = image; element; element = element.parentElement) {
      if (getComputedStyle(element).display === 'none') return false;
    }
    // Unloaded images may have zero intrinsic dimensions while still in view.
    return rect.right >= 0 && rect.bottom >= 0 &&
      rect.left < window.innerWidth && rect.top < window.innerHeight;
  });
  await Promise.all(visibleImages.map(image => image.decode().catch(() => undefined)));
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
})()`;

// Konva decodes an off-DOM Image: document.images and stable placeholder pixels
// cannot establish that the selected screenshot has rendered. Apply this to
// every artifact, including canvas reloads during layout changes.
export const SMOKE_CANVAS_CAPTURE_PREPARATION = canvasReadinessScript();

export interface SmokeScreenshotCanvas {
  id: string;
  originalWidth: number;
  originalHeight: number;
  /** A buffered compact editor has an explicit capture identity rather than a project rail. */
  surface?: 'quick-capture';
}

// Keep observing after the initial wait: a loading interval or a replacement
// stage invalidates the pixel sequence even if it loads before the next check.
function canvasReadinessScript(expected?: SmokeScreenshotCanvas, required = false, capture = false): string {
  return `new Promise((resolve, reject) => {
  const expected = ${JSON.stringify(expected ?? null)};
  const capture = ${capture};
  // Rail test IDs also label text/drawing items. Only an annotation canvas
  // establishes a screenshot for inferred calls; explicit requirements also
  // retain the selected screenshot identity across an initial canvas gap.
  const selectedTestId = expected?.surface === 'quick-capture' ? null : expected ? 'screenshot-' + expected.id : capture &&
    (${required} || document.querySelectorAll('[data-testid="annotation-canvas"]').length)
    ? document.querySelector('.shot-item.active [data-testid^="screenshot-"]')?.getAttribute('data-testid')
    : null;
  const required = ${required} || Boolean(selectedTestId);
  let capturedCanvases;
  let capturedStages;
  let capturedDimensions;
  let valid = true;
  const reasons = new Set();
  const observer = new MutationObserver(check);
  function finish(error) {
    observer.disconnect();
    if (capture) delete window.__imnotaSmokeCanvasCapture;
    if (error) reject(new Error(error)); else resolve();
  }
  function pending(reason) {
    valid = false;
    if (capturedCanvases) reasons.add(reason);
  }
  function check() {
    const canvases = [...document.querySelectorAll('[data-testid="annotation-canvas"]')];
    if ((required || capturedCanvases?.length) && !canvases.length) return pending('missing-canvas');
    let ready = true;
    const invalidate = reason => { ready = false; pending(reason); };
    if (expected?.surface === 'quick-capture' && document.querySelector('[data-quick-capture-editor]')?.getAttribute('data-quick-capture-editor') !== expected.id) invalidate('selection-changed');
    if (selectedTestId && !document.querySelector('.shot-item.active [data-testid="' + selectedTestId + '"]')) invalidate('selection-changed');
    if (capturedCanvases && canvases.length !== capturedCanvases.length) invalidate('stage-replaced');
    for (const [index, canvas] of canvases.entries()) {
      const state = canvas.querySelector('[data-testid="canvas-load-state"]');
      if (state?.dataset.state === 'failed') {
        pending('loading');
        if (!capturedCanvases) finish('Cannot capture: selected screenshot failed to load.');
        return;
      }
      const rendered = canvas.querySelector('.konvajs-content canvas');
      const dimensions = canvas.querySelector('.canvas-meta > span:first-child')?.textContent?.trim();
      if (state) invalidate('loading');
      else if (!rendered || rendered.width <= 0 || rendered.height <= 0) invalidate('missing-canvas');
      if (capturedCanvases) {
        if (canvas !== capturedCanvases[index] || (rendered && rendered !== capturedStages[index])) invalidate('stage-replaced');
        if (dimensions !== capturedDimensions[index]) invalidate('dimensions-changed');
      }
      if (expected && canvas.querySelector('.canvas-meta > span:first-child')?.textContent?.trim() !==
          expected.originalWidth + ' \u00d7 ' + expected.originalHeight) invalidate('dimensions-changed');
    }
    if (!ready) return;
    if (capturedCanvases) return;
    if (!capture || !canvases.length) return finish();
    valid = true;
    capturedCanvases = canvases;
    capturedStages = canvases.map(canvas => canvas.querySelector('.konvajs-content canvas'));
    capturedDimensions = canvases.map(canvas => canvas.querySelector('.canvas-meta > span:first-child')?.textContent?.trim());
    window.__imnotaSmokeCanvasCapture = {
      valid() { check(); return valid; },
      reasons() { return [...reasons]; },
      dispose() { observer.disconnect(); }
    };
    const dimensions = capturedDimensions[0]?.split(' \u00d7 ').map(Number);
    resolve({
      required: true,
      expected: selectedTestId && dimensions?.length === 2 ? {
        id: selectedTestId.slice('screenshot-'.length),
        originalWidth: dimensions[0], originalHeight: dimensions[1]
      } : undefined
    });
  }
  if (capture) window.__imnotaSmokeCanvasCapture = { valid: () => false, dispose: () => observer.disconnect() };
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  check();
})`;
}

export async function withSmokeDeadline<T>(
  operation: () => Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms.`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function boundedSmokeDiagnostic<T>(
  operation: () => Promise<T>,
  timeoutMs = 2_000,
): Promise<T | undefined> {
  try {
    return await withSmokeDeadline(operation, timeoutMs, 'Optional smoke diagnostic');
  } catch {
    return undefined;
  }
}

/** Persist fixture-only progress because GUI builds may not inherit CI stdout. */
export async function createSmokeCheckpoint(
  artifactDirectory?: string,
  now: () => number = Date.now,
): Promise<SmokeCheckpoint> {
  const started = now();
  const entries: Array<{ elapsedMs: number; phase: string }> = [];
  const target = artifactDirectory
    ? path.join(
        await validateCreatedSmokeDirectory(artifactDirectory, 'artifact'),
        'verification-progress.json',
      )
    : undefined;
  if (target) await fs.writeFile(target, '[]\n', { flag: 'wx' });
  return async (phase) => {
    entries.push({ elapsedMs: now() - started, phase });
    if (target) await atomicWrite(target, JSON.stringify(entries, null, 2));
    console.info(`Native verification +${entries.at(-1)!.elapsedMs}ms: ${phase}`);
  };
}

export interface SmokeLocator {
  selector?: string;
  text?: string;
  exact?: boolean;
}

export interface SmokePoint {
  x: number;
  y: number;
}

export interface SmokeViewport {
  width: number;
  height: number;
}

export interface SmokeCapture {
  path: string;
  cssViewport: SmokeViewport;
  pngPixels: SmokeViewport;
  devicePixelRatio: number;
  readinessRestarts?: {
    count: number;
    reasons: Partial<Record<SmokeCanvasInvalidationReason, number>>;
  };
}

type SmokeCanvasInvalidationReason =
  'loading' | 'missing-canvas' | 'selection-changed' | 'dimensions-changed' | 'stage-replaced';

export function sourceBoxInteriorPoint(
  origin: SmokePoint,
  sourceSize: SmokeViewport,
  scale: number,
): SmokePoint {
  return {
    x: Math.round(origin.x + sourceSize.width * scale * 0.35),
    y: Math.round(origin.y + sourceSize.height * scale * 0.5),
  };
}

export function mapSourcePointToPromptPixel(
  sourcePoint: SmokePoint,
  expandedSourceOrigin: SmokePoint,
  promptImageOrigin: SmokePoint,
): SmokePoint {
  return {
    x: promptImageOrigin.x + sourcePoint.x - expandedSourceOrigin.x,
    y: promptImageOrigin.y + sourcePoint.y - expandedSourceOrigin.y,
  };
}

export const SMOKE_VIEWPORTS: readonly SmokeViewport[] = [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 3440, height: 1440 },
];

export const SMOKE_ARTIFACT_DIRECTORY_PATTERN = /^imnota-(?:smoke|verification)-artifacts-[a-z0-9_-]+$/i;

function comparable(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function pathIsWithin(parent: string, target: string): boolean {
  const root = comparable(parent);
  const candidate = comparable(target);
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export async function validateCreatedSmokeDirectory(
  target: string,
  kind: 'fixture' | 'artifact',
): Promise<string> {
  if (!path.isAbsolute(target)) throw new Error(`${kind} directory must be absolute.`);
  const resolved = path.resolve(target);
  const real = await fs.realpath(resolved);
  if (comparable(real) !== comparable(resolved))
    throw new Error(`${kind} directory must not contain links or aliases.`);
  const name = path.basename(real);
  const validName =
    kind === 'fixture'
      ? /^imnota-smoke-[a-z0-9_-]+$/i.test(name)
      : SMOKE_ARTIFACT_DIRECTORY_PATTERN.test(name);
  if (!validName) throw new Error(`${kind} directory does not have an Imnota test-only name.`);
  const stat = await fs.lstat(real);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${kind} path must be a real directory.`);
  return real;
}

export function safeArtifactPath(directory: string, filename: string): string {
  if (!/^[a-z0-9][a-z0-9_.-]*\.png$/i.test(filename)) throw new Error('Smoke artifact filename is invalid.');
  const target = path.resolve(directory, filename);
  if (!pathIsWithin(directory, target)) throw new Error('Smoke artifact path escaped its directory.');
  return target;
}

function locatorScript(locator: SmokeLocator, scrollIntoView = false, diagnostic = false): string {
  return `(() => {
    const locator = ${JSON.stringify(locator)};
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
    };
    const normalized = (value) => String(value ?? '').replace(/\\s+/g, ' ').trim();
    const candidates = locator.selector
      ? [...document.querySelectorAll(locator.selector)]
      : [...document.querySelectorAll('button, input, textarea, select, label, [role="button"], [role="dialog"], h1, h2, h3')];
    const found = candidates.find((element) => {
      if (!${diagnostic} && !visible(element)) return false;
      if (!locator.text) return true;
      const value = normalized(element.getAttribute('aria-label') || element.textContent || element.value);
      const expected = normalized(locator.text);
      return locator.exact ? value === expected : value.includes(expected);
    });
    if (!found) return null;
    if (${scrollIntoView}) found.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const rect = found.getBoundingClientRect();
    return {
      ...(${diagnostic} ? { visible: visible(found), display: getComputedStyle(found).display,
        visibility: getComputedStyle(found).visibility, opacity: getComputedStyle(found).opacity } : {}),
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      text: normalized(found.getAttribute('aria-label') || found.textContent || found.value),
      disabled: Boolean(found.matches(':disabled') ||
        (found instanceof HTMLLabelElement && found.control?.matches(':disabled')) ||
        found.getAttribute('aria-disabled') === 'true')
    };
  })()`;
}

export function locatorWaitScript(
  locator: SmokeLocator,
  options: { absent?: boolean; enabled?: boolean },
): string {
  // Observe DOM/focus changes in the renderer instead of issuing repeated IPC
  // probes from the main process. Frames also cover layout-only changes, but
  // cannot be the sole signal: an unpresented window may not receive frames.
  // The driver retains one deadline, including a blocked evaluation.
  return `new Promise(resolve => {
    globalThis.__imnotaSmokeWaitDiagnostic = () => ({
      locator: ${JSON.stringify(locator)}, sampledAt: new Date().toISOString(),
      target: ${locatorScript(locator, false, true)}
    });
    let finished = false;
    let frame;
    const observer = new MutationObserver(check);
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    document.addEventListener('focusin', check, true);
    document.addEventListener('focusout', check, true);
    function check() {
      if (finished) return;
      const found = ${locatorScript(locator)};
      if (${Boolean(options.absent)} ? !found : found && (!${Boolean(options.enabled)} || !found.disabled)) {
        finished = true;
        delete globalThis.__imnotaSmokeWaitDiagnostic;
        observer.disconnect();
        document.removeEventListener('focusin', check, true);
        document.removeEventListener('focusout', check, true);
        if (frame !== undefined) cancelAnimationFrame(frame);
        resolve(found ?? { x: 0, y: 0, width: 0, height: 0, text: '', disabled: false });
        return;
      }
      if (frame === undefined) frame = requestAnimationFrame(() => { frame = undefined; check(); });
    }
    check();
  })`;
}

// Post-failure sampling only: this never participates in readiness or retries a wait.
export const SMOKE_RENDERER_DIAGNOSTIC = `(async () => {
  const started = performance.now();
  await new Promise(resolve => setTimeout(resolve, 0));
  return {
    sampledAt: new Date().toISOString(), eventLoopLagMs: performance.now() - started,
    wait: globalThis.__imnotaSmokeWaitDiagnostic?.(),
    text: document.body.innerText.slice(-12000),
    active: document.activeElement?.outerHTML.slice(0, 1000),
    documentHasFocus: document.hasFocus(),
    pointerTrace: window.__imnotaPointerTrace, pointerGeometry: window.__imnotaPointerGeometry
  };
})()`;

const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function isTransientLocatorExecutionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes('Script failed to execute') ||
    message.includes('Execution context was destroyed') ||
    message.includes('Render frame was disposed')
  );
}

/** Arm before input; persistent attempt IDs also cover completion within a single React render. */
export function onboardingCopyObservationScript(action: string): string {
  return `(() => {
    const dialog = document.querySelector('[data-testid="onboarding-dialog"]');
    if (!dialog || dialog.dataset.copyState === 'pending') throw new Error('Onboarding copy is not idle.');
    const expected = Number(dialog.dataset.copyAttempt) + 1;
    let finish;
    const ready = new Promise(resolve => { finish = resolve; });
    const observer = new MutationObserver(check);
    function complete(result) { observer.disconnect(); finish(result); }
    function check() {
      const attempt = Number(dialog.dataset.copyAttempt);
      if (attempt < expected) return;
      if (attempt !== expected || dialog.dataset.copyAction !== ${JSON.stringify(action)})
        return complete({ error: 'Unexpected onboarding copy attempt or action.' });
      if (dialog.dataset.copyState === 'failed')
        return complete({ error: 'The new onboarding copy attempt failed.' });
      if (dialog.dataset.copyState === 'succeeded') return complete({ attempt });
    }
    observer.observe(dialog, { attributes: true, attributeFilter: ['data-copy-attempt', 'data-copy-action', 'data-copy-state'] });
    window.__imnotaSmokeCopy = { ready, dispose() { complete({ error: 'Copy observation disposed.' }); } };
  })()`;
}

export class NativeUiDriver {
  constructor(
    private window: BrowserWindow,
    private readonly defaultTimeoutMs = 15_000,
  ) {}

  setWindow(window: BrowserWindow): void {
    this.window = window;
  }

  get browserWindow(): BrowserWindow {
    return this.window;
  }

  async evaluate<T>(source: string, timeoutMs = this.defaultTimeoutMs): Promise<T> {
    try {
      return (await withSmokeDeadline(
        () => this.window.webContents.executeJavaScript(source, true),
        timeoutMs,
        'Renderer evaluation',
      )) as T;
    } catch (error) {
      const summary = source.replace(/\s+/g, ' ').trim().slice(0, 180);
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Renderer evaluation failed near ${JSON.stringify(summary)}: ${message}`, {
        cause: error,
      });
    }
  }

  async bounds(
    locator: SmokeLocator,
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<(Rectangle & { text: string; disabled: boolean }) | null> {
    try {
      return await this.evaluate(locatorScript(locator), timeoutMs);
    } catch (error) {
      if (isTransientLocatorExecutionError(error)) return null;
      throw error;
    }
  }

  async waitFor(
    locator: SmokeLocator,
    options: { timeoutMs?: number; absent?: boolean; enabled?: boolean } = {},
  ): Promise<Rectangle & { text: string; disabled: boolean }> {
    const timeout = options.timeoutMs ?? this.defaultTimeoutMs;
    try {
      return await this.evaluate(locatorWaitScript(locator, options), timeout);
    } catch (error) {
      throw new Error(
        `Failed waiting for ${options.absent ? 'absence of ' : options.enabled ? 'enabled ' : ''}${JSON.stringify(locator)} within ${timeout}ms: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  async exists(locator: SmokeLocator): Promise<boolean> {
    return Boolean(await this.evaluate(locatorScript(locator)));
  }

  async waitForScreenshotCanvas(expected?: SmokeScreenshotCanvas): Promise<void> {
    try {
      await this.evaluate(canvasReadinessScript(expected, true));
    } catch (error) {
      throw new Error(
        `Selected screenshot ${expected?.id ?? 'canvas'} did not render within ${this.defaultTimeoutMs}ms: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  async click(locator: SmokeLocator, clickCount = 1): Promise<SmokePoint> {
    await this.waitFor(locator, { enabled: true });
    await this.evaluate(locatorScript(locator, true));
    // A DOM update or scroll can precede Chromium's native hit-test surface.
    // Present the new frame before deriving coordinates for the one trusted click.
    await this.evaluate(SMOKE_CAPTURE_PREPARATION);
    const frame = await withSmokeDeadline(
      () => this.window.webContents.capturePage(),
      this.defaultTimeoutMs,
      'Native click frame',
    );
    if (frame.isEmpty()) throw new Error('Native click frame is empty.');
    const bounds = await this.waitFor(locator, { enabled: true });
    const point = {
      x: Math.round(bounds.x + bounds.width / 2),
      y: Math.round(bounds.y + bounds.height / 2),
    };
    await this.clickPoint(point, clickCount);
    return point;
  }

  async clickOnboardingCopy(locator: SmokeLocator, action: string): Promise<number> {
    await this.evaluate(onboardingCopyObservationScript(action));
    try {
      await this.click(locator);
      const result = await this.evaluate<{ attempt?: number; error?: string }>(
        'window.__imnotaSmokeCopy.ready',
      );
      if (result.error || result.attempt === undefined)
        throw new Error(result.error ?? 'Onboarding copy completion was not observed.');
      return result.attempt;
    } finally {
      await this.evaluate(`(() => {
        window.__imnotaSmokeCopy?.dispose();
        delete window.__imnotaSmokeCopy;
      })()`);
    }
  }

  async clickAny(locators: readonly SmokeLocator[]): Promise<SmokePoint> {
    const started = Date.now();
    do {
      for (const locator of locators) {
        const found = await this.bounds(locator);
        if (found && !found.disabled) return this.click(locator);
      }
      await wait(50);
    } while (Date.now() - started < this.defaultTimeoutMs);
    throw new Error(`None of the smoke controls appeared: ${JSON.stringify(locators)}.`);
  }

  async clickPoint(point: SmokePoint, clickCount = 1): Promise<void> {
    const contents = this.window.webContents;
    contents.sendInputEvent({ type: 'mouseMove', ...point });
    contents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount });
    contents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount });
    await wait(40);
  }

  async fill(locator: SmokeLocator, value: string): Promise<void> {
    await this.click(locator);
    // macOS routes Cmd+A through the application menu, which synthetic renderer
    // key events do not invoke. Use Electron's native editing command instead.
    this.window.webContents.selectAll();
    await this.evaluate(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const check = () => {
        const field = document.activeElement;
        if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
            field.selectionStart === 0 && field.selectionEnd === field.value.length) return resolve(true);
        if (Date.now() >= deadline) return reject(new Error('Native Select All did not select the focused field.'));
        requestAnimationFrame(check);
      };
      check();
    })`);
    await this.window.webContents.insertText(value);
    await wait(40);
  }

  async typeText(value: string): Promise<void> {
    await this.window.webContents.insertText(value);
    await wait(40);
  }

  async press(keyCode: string, modifiers: Electron.InputEvent['modifiers'] = []): Promise<void> {
    this.window.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    // Chromium activates native buttons on Enter's character event. keyDown alone
    // exercises explicit key handlers, but not the browser's default activation.
    if (/^(?:enter|return)$/i.test(keyCode))
      this.window.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
    this.window.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await wait(40);
  }

  async drag(
    from: SmokePoint,
    to: SmokePoint,
    steps = 8,
    modifiers: Electron.InputEvent['modifiers'] = [],
  ): Promise<void> {
    const contents = this.window.webContents;
    await this.evaluate(`(() => {
      const target = ${JSON.stringify(to)};
      let finish;
      let frame;
      const ready = new Promise(resolve => { finish = resolve; });
      const moved = event => {
        if (!event.isTrusted || !(event.buttons & 1) || event.clientX !== target.x || event.clientY !== target.y) return;
        document.removeEventListener('pointermove', moved, true);
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => finish(true));
        });
      };
      document.addEventListener('pointermove', moved, true);
      window.__imnotaSmokeDrag = { ready, dispose() {
        document.removeEventListener('pointermove', moved, true);
        cancelAnimationFrame(frame);
        finish(false);
      } };
    })()`);
    try {
      contents.sendInputEvent({ type: 'mouseMove', ...from });
      contents.sendInputEvent({ type: 'mouseDown', ...from, button: 'left', clickCount: 1, modifiers });
      for (let index = 1; index <= steps; index += 1) {
        const point = {
          x: Math.round(from.x + ((to.x - from.x) * index) / steps),
          y: Math.round(from.y + ((to.y - from.y) * index) / steps),
        };
        contents.sendInputEvent({
          type: 'mouseMove',
          ...point,
          movementX: 1,
          movementY: 1,
          modifiers: ['leftbuttondown', ...modifiers],
        });
        await wait(16);
      }
      // Native moves may be coalesced or delivered after the process yields. Do not
      // commit the gesture until its endpoint has reached the renderer and painted.
      await this.evaluate('window.__imnotaSmokeDrag.ready');
    } finally {
      contents.sendInputEvent({ type: 'mouseUp', ...to, button: 'left', clickCount: 1, modifiers });
      await this.evaluate(`(() => {
        window.__imnotaSmokeDrag?.dispose();
        delete window.__imnotaSmokeDrag;
      })()`);
    }
    await wait(80);
  }

  async doubleClick(point: SmokePoint): Promise<void> {
    // Queue the complete native gesture before yielding: runner scheduling between
    // clicks can otherwise exceed Konva's 400ms pointer-double-click window.
    const contents = this.window.webContents;
    contents.sendInputEvent({ type: 'mouseMove', ...point });
    for (const clickCount of [1, 2]) {
      contents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount });
      contents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount });
    }
    await wait(40);
  }

  async wheel(point: SmokePoint, deltaX: number, deltaY: number): Promise<void> {
    this.window.webContents.sendInputEvent({
      type: 'mouseWheel',
      ...point,
      deltaX,
      deltaY,
      canScroll: true,
    });
    await wait(80);
  }

  async resize(viewport: SmokeViewport): Promise<void> {
    this.window.setContentSize(viewport.width, viewport.height, false);
    await wait(200);
    const actual = await this.evaluate<SmokeViewport>(
      `({ width: window.innerWidth, height: window.innerHeight })`,
    );
    if (actual.width !== viewport.width || actual.height !== viewport.height)
      throw new Error(
        `OS clamped the requested ${viewport.width}x${viewport.height} CSS viewport to ${actual.width}x${actual.height}. Use an isolated compatible display/window host; this matrix entry was not verified.`,
      );
  }

  async capture(
    directory: string,
    filename: string,
    requirement: SmokeScreenshotCanvas | 'annotation-canvas' | 'none',
  ): Promise<SmokeCapture> {
    let expected = typeof requirement === 'string' ? undefined : requirement;
    const target = safeArtifactPath(directory, filename);
    const deadline = Date.now() + this.defaultTimeoutMs;
    const readinessRestarts: NonNullable<SmokeCapture['readinessRestarts']> = { count: 0, reasons: {} };
    const remaining = () => {
      const timeout = deadline - Date.now();
      if (timeout <= 0)
        throw new Error(`Captured artifact ${filename} did not settle before the capture timeout.`);
      return timeout;
    };
    // 'none' adds no requirement; retain canvas inference when one is already present.
    let canvasRequired = requirement !== 'none';
    const prepareCanvas = async () => {
      try {
        const canvas = await this.evaluate<
          { required: boolean; expected?: SmokeScreenshotCanvas } | undefined
        >(canvasReadinessScript(expected, canvasRequired, true), remaining());
        canvasRequired ||= Boolean(canvas?.required);
        expected ??= canvas?.expected;
        await this.evaluate(SMOKE_CAPTURE_PREPARATION, remaining());
      } catch (error) {
        throw new Error(
          `Canvas readiness failed for ${filename} (screenshot ${expected?.id ?? 'canvas'}) within ${this.defaultTimeoutMs}ms: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    };
    let previous: Buffer | undefined;
    let stableFrames = 0;
    let image;
    let png: Buffer;
    try {
      await prepareCanvas();
      // DOM assertions and animation frames can precede Chromium's compositor update.
      // Accept only consecutive settled frames from one continuously loaded canvas.
      while (true) {
        image = await withSmokeDeadline(
          () => this.window.webContents.capturePage(),
          remaining(),
          `Page capture ${filename}`,
        );
        if (image.isEmpty()) throw new Error(`Captured artifact ${filename} is empty.`);
        png = image.toPNG();
        const readiness = canvasRequired
          ? await this.evaluate<{ valid: boolean; reasons: SmokeCanvasInvalidationReason[] }>(
              `(() => {
                const guard = window.__imnotaSmokeCanvasCapture;
                return { valid: guard?.valid() ?? false, reasons: guard?.reasons?.() ?? ['missing-canvas'] };
              })()`,
              remaining(),
            )
          : { valid: true, reasons: [] };
        if (!readiness.valid) {
          readinessRestarts.count += 1;
          for (const reason of readiness.reasons)
            readinessRestarts.reasons[reason] = (readinessRestarts.reasons[reason] ?? 0) + 1;
          // Discard every compared frame, wait for the original screenshot, then
          // start fresh. State invalidations share the original capture deadline.
          previous = undefined;
          stableFrames = 0;
          await this.evaluate('window.__imnotaSmokeCanvasCapture?.dispose()', remaining());
          await prepareCanvas();
          continue;
        }
        stableFrames = previous?.equals(png) ? stableFrames + 1 : 1;
        if (stableFrames >= 3) break;
        previous = png;
        await wait(Math.min(100, remaining()));
      }
    } catch (error) {
      const reasons = Object.entries(readinessRestarts.reasons)
        .map(([reason, count]) => `${reason}=${count}`)
        .join(', ');
      throw new Error(
        `${error instanceof Error ? error.message : String(error)} Readiness restarts: ${readinessRestarts.count}${reasons ? ` (${reasons})` : ''}.`,
        { cause: error },
      );
    } finally {
      await this.evaluate(
        'window.__imnotaSmokeCanvasCapture?.dispose(); delete window.__imnotaSmokeCanvasCapture',
        Math.max(1, deadline - Date.now()),
      ).catch(() => undefined);
    }
    await fs.writeFile(target, png, { flag: 'wx' });
    const metrics = await this.evaluate<{ cssViewport: SmokeViewport; devicePixelRatio: number }>(
      `({
        cssViewport: { width: window.innerWidth, height: window.innerHeight },
        devicePixelRatio: window.devicePixelRatio
      })`,
    );
    const pngSize = image.getSize();
    return {
      path: target,
      cssViewport: metrics.cssViewport,
      pngPixels: { width: pngSize.width, height: pngSize.height },
      devicePixelRatio: metrics.devicePixelRatio,
      ...(readinessRestarts.count ? { readinessRestarts } : {}),
    };
  }
}

export type SmokeWebContents = Pick<
  WebContents,
  'executeJavaScript' | 'sendInputEvent' | 'insertText' | 'capturePage'
>;
