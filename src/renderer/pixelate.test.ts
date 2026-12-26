import { afterEach, describe, expect, it, vi } from 'vitest';
import { maskBounds, pixelatedRegion, pixelationSample } from './pixelate';

afterEach(() => vi.restoreAllMocks());

describe('pixelation sampling', () => {
  it.each([
    [-80, -30],
    [-80, 30],
    [80, -30],
    [80, 30],
  ])('samples the displayed region for signed drag %s, %s', (width, height) => {
    const sample = { drawImage: vi.fn() };
    const output = { drawImage: vi.fn(), imageSmoothingEnabled: true };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValueOnce(sample as unknown as CanvasRenderingContext2D)
      .mockReturnValueOnce(output as unknown as CanvasRenderingContext2D);
    const image = { naturalWidth: 200, naturalHeight: 200 } as HTMLImageElement;
    const result = pixelatedRegion(image, {
      id: 'draft',
      kind: 'pixelate',
      x: 100,
      y: 100,
      width,
      height,
      zIndex: 0,
    });
    expect(sample.drawImage).toHaveBeenCalledWith(
      image,
      width < 0 ? 20 : 100,
      height < 0 ? 70 : 100,
      80,
      30,
      0,
      0,
      6,
      3,
    );
    expect(result.width).toBe(80);
    expect(result.height).toBe(30);
    expect(output.imageSmoothingEnabled).toBe(false);
    const temporary = output.drawImage.mock.calls[0][0] as HTMLCanvasElement;
    expect([temporary.width, temporary.height]).toEqual([0, 0]);
  });

  it('covers the size the editor shows when a saved mask omits a dimension', () => {
    const mask = { id: 'mask', x: -8, y: 50, height: -20, zIndex: 0, points: [0, 0] };
    const small = { naturalWidth: 12, naturalHeight: 100 };
    expect(pixelationSample(small, { ...mask, kind: 'pixelate' }).bounds).toEqual({
      x: 0,
      y: 30,
      width: 12,
      height: 20,
    });
    expect(maskBounds(12, 100, { ...mask, kind: 'blur' })).toEqual({ x: 0, y: 50, width: 12, height: 20 });
    const noHeight = { id: 'mask', x: 5, y: 10, width: 30, zIndex: 0 };
    const expected = { x: 5, y: 10, width: 30, height: 20 };
    const normal = { naturalWidth: 100, naturalHeight: 100 };
    expect(pixelationSample(normal, { ...noHeight, kind: 'pixelate' }).bounds).toEqual(expected);
    expect(maskBounds(100, 100, { ...noHeight, kind: 'blur' })).toEqual(expected);
  });

  it('releases allocated canvases when the output context is unavailable', () => {
    const create = vi.spyOn(document, 'createElement');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValueOnce({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
      .mockReturnValueOnce(null);
    expect(() =>
      pixelatedRegion({ naturalWidth: 200, naturalHeight: 200 } as HTMLImageElement, {
        id: 'failed',
        kind: 'pixelate',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        zIndex: 0,
      }),
    ).toThrow('Image processing is unavailable');
    for (const result of create.mock.results) {
      const canvas = result.value as HTMLCanvasElement;
      expect([canvas.width, canvas.height]).toEqual([0, 0]);
    }
  });
});
