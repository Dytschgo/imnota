import type { NativeUiDriver } from './smoke-native-driver.js';

export interface CanvasGeometry {
  stage: { x: number; y: number; width: number; height: number };
  image: { x: number; y: number; width: number; height: number; scale: number };
}

export async function sampleCanvasGeometry(
  driver: NativeUiDriver,
  expectedScreenshot?: { id: string; width: number; height: number },
): Promise<CanvasGeometry | null> {
  const expectedSelector = expectedScreenshot
    ? `.shot-item.active [data-testid="screenshot-${expectedScreenshot.id}"]`
    : null;
  return driver.evaluate<CanvasGeometry | null>(`(() => {
    const wrap = document.querySelector('[data-testid="annotation-canvas"], .canvas-wrap');
    const stage = wrap?.querySelector('.konvajs-content');
    if (!wrap || !stage) return null;
    const expectedSelector = ${JSON.stringify(expectedSelector)};
    if (expectedSelector && !document.querySelector(expectedSelector)) return null;
    const bounds = stage.getBoundingClientRect();
    const scale = Number(wrap.dataset.imageScale);
    const x = bounds.x + Number(wrap.dataset.imageX) + Number(wrap.dataset.sourceX ?? 0) * scale;
    const y = bounds.y + Number(wrap.dataset.imageY) + Number(wrap.dataset.sourceY ?? 0) * scale;
    const meta = wrap.querySelector('.canvas-meta > span:first-child')?.textContent ?? '';
    const dimensions = meta.match(/(\\d+)\\s*[×x]\\s*(\\d+)/);
    if (!dimensions || !Number.isFinite(scale) || scale <= 0 || bounds.width <= 0 || bounds.height <= 0)
      return null;
    const expectedWidth = ${expectedScreenshot?.width ?? 'null'};
    const expectedHeight = ${expectedScreenshot?.height ?? 'null'};
    if (expectedWidth !== null && (Number(dimensions[1]) !== expectedWidth || Number(dimensions[2]) !== expectedHeight))
      return null;
    return {
      stage: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      image: { x, y, width: Number(wrap.dataset.sourceWidth ?? dimensions[1]) * scale, height: Number(wrap.dataset.sourceHeight ?? dimensions[2]) * scale, scale }
    };
  })()`);
}

export async function waitForStableCanvasSample<T>(
  sample: () => Promise<T | null>,
  wait: (ms: number) => Promise<void>,
  timeoutMs = 10_000,
  stableMs = 400,
): Promise<T> {
  const started = Date.now();
  let previous = '';
  let unchangedSince = started;
  while (Date.now() - started < timeoutMs) {
    const current = await sample();
    if (current === null) {
      previous = '';
      unchangedSince = Date.now();
    } else {
      const serialized = JSON.stringify(current);
      if (serialized !== previous) {
        previous = serialized;
        unchangedSince = Date.now();
      } else if (Date.now() - unchangedSince >= stableMs) {
        return current;
      }
    }
    await wait(50);
  }
  throw new Error('Canvas layout did not settle before native interaction.');
}
