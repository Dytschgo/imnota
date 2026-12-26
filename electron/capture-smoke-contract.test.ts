// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { CaptureDisplay } from '../src/shared/capture.js';
import {
  captureRectangleDrag,
  waitForCapturedRectangle,
  planCrossDisplaySmokeSelection,
  syntheticCaptureColor,
} from './capture-smoke-contract.js';

const display = (id: number, x: number, y: number, width: number, height: number): CaptureDisplay => ({
  id,
  bounds: { x, y, width, height },
  scaleFactor: 1,
});

describe('capture smoke contract', () => {
  it('plans a bounded selection across a negative-coordinate vertical seam', () => {
    const left = display(2, -3440, 0, 3440, 1440);
    const right = display(1, 0, 0, 3440, 1440);
    const plan = planCrossDisplaySmokeSelection([right, left]);

    expect(plan).toMatchObject({
      origin: left,
      destination: right,
      selection: { x: -160, y: 640, width: 320, height: 160 },
    });
    expect(plan!.start.x).toBeLessThan(0);
    expect(plan!.end.x).toBeGreaterThan(0);
  });

  it('supports a horizontal seam and rejects disconnected layouts', () => {
    const top = display(1, 0, -1080, 1920, 1080);
    const bottom = display(2, 0, 0, 1920, 1080);
    expect(planCrossDisplaySmokeSelection([top, bottom])).toMatchObject({
      origin: top,
      destination: bottom,
      selection: { x: 880, y: -160, width: 160, height: 320 },
    });
    expect(planCrossDisplaySmokeSelection([top, display(3, 2500, 0, 1920, 1080)])).toBeNull();
  });

  it('uses distinct opaque colors for adjacent synthetic displays', () => {
    expect(syntheticCaptureColor(0)).not.toEqual(syntheticCaptureColor(1));
    expect(syntheticCaptureColor(0)).not.toEqual(syntheticCaptureColor(4));
    expect(syntheticCaptureColor(0).alpha).toBe(255);
    expect(syntheticCaptureColor(216)).toEqual(syntheticCaptureColor(0));
  });

  it('distinguishes equal-sized crops shifted within the same synthetic display', () => {
    const crop = (left: number, top: number) =>
      Array.from({ length: 16 * 16 }, (_, pixel) =>
        syntheticCaptureColor(0, left + (pixel % 16), top + Math.floor(pixel / 16)),
      );
    const original = crop(40, 60);
    for (const [x, y] of [
      [41, 60],
      [40, 61],
      [296, 60],
      [40, 316],
    ])
      expect(crop(x, y)).not.toEqual(original);
    expect(crop(40, 60)).toEqual(original);
  });
});

describe('synthetic capture annotation', () => {
  it('draws inside the fitted image even when the drag would start in the gutter', () => {
    const stage = { x: 400, y: 100, width: 364, height: 742 };
    const image = { x: 432, y: 414.5, width: 300, height: 113, scale: 300 / 1720 };
    const { from, to } = captureRectangleDrag({ stage, image });
    expect(from.x).toBeGreaterThan(image.x);
    expect(from.y).toBeGreaterThan(image.y);
    expect(to.x).toBeLessThan(image.x + image.width);
    expect(to.y).toBeLessThan(image.y + image.height);
    expect(to.x - from.x).toBeGreaterThan(10);
    expect(to.y - from.y).toBeGreaterThan(10);
  });

  it('rejects a missing visible image instead of dragging outside the stage', () => {
    const stage = { x: 420, y: 210, width: 300, height: 460 };
    expect(() => captureRectangleDrag({ stage, image: { ...stage, x: 0, scale: 1 } })).toThrow(/visible/);
  });

  it('requires an actual rectangle to be saved even when the UI already says Saved', async () => {
    const rectangle = { id: 'r', kind: 'rectangle', x: 10, y: 10, width: 30, height: 40, zIndex: 0 };
    const read = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([rectangle]);
    await waitForCapturedRectangle(read);
    expect(read).toHaveBeenCalledTimes(2);
    for (const invalid of [
      { ...rectangle, kind: 'arrow' },
      { ...rectangle, height: 0 },
    ]) {
      await expect(waitForCapturedRectangle(async () => [invalid])).rejects.toThrow(/rectangle/);
    }
  });

  it('fails if the new capture never acquires an annotation', async () => {
    vi.useFakeTimers();
    try {
      const failure = expect(waitForCapturedRectangle(async () => [])).rejects.toThrow(/rectangle/);
      await vi.advanceTimersByTimeAsync(10000);
      await failure;
    } finally {
      vi.useRealTimers();
    }
  });
});
