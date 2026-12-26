import { annotationSchema } from '../src/shared/schema.js';
import type { CanvasGeometry } from './stable-canvas.js';
import type { CaptureDisplay, CaptureRectangle } from '../src/shared/capture.js';

export interface SyntheticCaptureColor {
  blue: number;
  green: number;
  red: number;
  alpha: number;
}

export function syntheticCaptureColor(displayIndex: number, x = 0, y = 0): SyntheticCaptureColor {
  const value = ((displayIndex % 216) + 216) % 216;
  // Coordinate texture exposes shifted crops while staying within display-color sample tolerances.
  let texture = Math.imul(x, 0x45d9f3b) ^ Math.imul(y, 0x27d4eb2d);
  texture = Math.imul(texture ^ (texture >>> 16), 0x45d9f3b);
  texture ^= texture >>> 16;
  return {
    blue: 40 + (value % 6) * 40 + (texture & 1),
    green: 40 + (Math.floor(value / 6) % 6) * 40 + ((texture >>> 1) & 1),
    red: 40 + (Math.floor(value / 36) % 6) * 40 + ((texture >>> 2) & 1),
    alpha: 255,
  };
}
export interface CrossDisplaySmokeSelection {
  origin: CaptureDisplay;
  destination: CaptureDisplay;
  start: { x: number; y: number };
  end: { x: number; y: number };
  selection: CaptureRectangle;
}

function selectionBetween(start: { x: number; y: number }, end: { x: number; y: number }) {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

/** Choose a small deterministic rectangle spanning one real display seam. */
export function planCrossDisplaySmokeSelection(
  displays: readonly CaptureDisplay[],
): CrossDisplaySmokeSelection | null {
  for (let leftIndex = 0; leftIndex < displays.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < displays.length; rightIndex += 1) {
      const first = displays[leftIndex]!;
      const second = displays[rightIndex]!;
      const verticalCandidates: Array<[CaptureDisplay, CaptureDisplay, number]> = [];
      if (first.bounds.x + first.bounds.width === second.bounds.x)
        verticalCandidates.push([first, second, second.bounds.x]);
      if (second.bounds.x + second.bounds.width === first.bounds.x)
        verticalCandidates.push([second, first, first.bounds.x]);
      for (const [left, right, seam] of verticalCandidates) {
        const overlapStart = Math.max(left.bounds.y, right.bounds.y);
        const overlapEnd = Math.min(left.bounds.y + left.bounds.height, right.bounds.y + right.bounds.height);
        if (overlapEnd - overlapStart < 40) continue;
        const halfWidth = Math.max(
          10,
          Math.floor(Math.min(160, left.bounds.width / 4, right.bounds.width / 4)),
        );
        const halfHeight = Math.max(10, Math.floor(Math.min(80, (overlapEnd - overlapStart) / 4)));
        const centerY = Math.floor((overlapStart + overlapEnd) / 2);
        const start = { x: seam - halfWidth, y: centerY - halfHeight };
        const end = { x: seam + halfWidth, y: centerY + halfHeight };
        return { origin: left, destination: right, start, end, selection: selectionBetween(start, end) };
      }

      const horizontalCandidates: Array<[CaptureDisplay, CaptureDisplay, number]> = [];
      if (first.bounds.y + first.bounds.height === second.bounds.y)
        horizontalCandidates.push([first, second, second.bounds.y]);
      if (second.bounds.y + second.bounds.height === first.bounds.y)
        horizontalCandidates.push([second, first, first.bounds.y]);
      for (const [top, bottom, seam] of horizontalCandidates) {
        const overlapStart = Math.max(top.bounds.x, bottom.bounds.x);
        const overlapEnd = Math.min(top.bounds.x + top.bounds.width, bottom.bounds.x + bottom.bounds.width);
        if (overlapEnd - overlapStart < 40) continue;
        const halfWidth = Math.max(10, Math.floor(Math.min(80, (overlapEnd - overlapStart) / 4)));
        const halfHeight = Math.max(
          10,
          Math.floor(Math.min(160, top.bounds.height / 4, bottom.bounds.height / 4)),
        );
        const centerX = Math.floor((overlapStart + overlapEnd) / 2);
        const start = { x: centerX - halfWidth, y: seam - halfHeight };
        const end = { x: centerX + halfWidth, y: seam + halfHeight };
        return { origin: top, destination: bottom, start, end, selection: selectionBetween(start, end) };
      }
    }
  }
  return null;
}

/** The canvas can have large gutters or a partially visible, panned image. */
export function captureRectangleDrag({ stage, image }: CanvasGeometry) {
  const left = Math.max(stage.x, image.x);
  const top = Math.max(stage.y, image.y);
  const width = Math.min(stage.x + stage.width, image.x + image.width) - left;
  const height = Math.min(stage.y + stage.height, image.y + image.height) - top;
  if (!(width >= 32 && height >= 32))
    throw new Error(`Not enough visible capture for a rectangle: ${JSON.stringify({ stage, image })}`);
  const point = (fraction: number) => ({
    x: Math.round(left + width * fraction),
    y: Math.round(top + height * fraction),
  });
  return { from: point(0.3), to: point(0.7) };
}

/** A newly captured image starts with an empty sidecar. Saved alone can predate the gesture. */
export async function waitForCapturedRectangle(read: () => Promise<unknown>): Promise<void> {
  const started = Date.now();
  do {
    const annotations = annotationSchema.array().parse(await read());
    if (annotations.length) {
      const [shape] = annotations;
      if (
        annotations.length === 1 &&
        shape?.kind === 'rectangle' &&
        (shape.width ?? 0) > 0 &&
        (shape.height ?? 0) > 0
      )
        return;
      throw new Error('Expected exactly one non-empty rectangle on the saved capture.');
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() - started < 10_000);
  throw new Error('The captured screenshot never saved its rectangle annotation.');
}
