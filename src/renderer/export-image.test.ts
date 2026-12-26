import { describe, expect, test, vi } from 'vitest';
import Konva from 'konva';
import {
  ANNOTATED_IMAGE_RENDER_LIMITS,
  AnnotatedImageRenderLimitError,
  assertAnnotatedImageRenderBounds,
  renderAnnotatedImageWithDimensions,
} from './export-image';

describe('annotated image render limits', () => {
  test('keeps export and translucent-shape buffers at native scale on a high-DPI display', async () => {
    const ratio = Konva.pixelRatio;
    Konva.pixelRatio = 2;
    const sizes: Array<[number, number]> = [];
    const bitmap = { src: '', naturalWidth: 500, naturalHeight: 300, decode: async () => undefined };
    vi.stubGlobal(
      'Image',
      class {
        constructor() {
          return bitmap;
        }
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return new Proxy(
        { canvas: this },
        {
          get(target, property) {
            if (property === 'canvas') return target.canvas;
            if (property === 'measureText') return () => ({ width: 10 });
            if (property === 'getLineDash') return () => [];
            if (property === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
            return () => {
              sizes.push([target.canvas.width, target.canvas.height]);
            };
          },
        },
      ) as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
      sizes.push([this.width, this.height]);
      return 'data:image/png;base64,rendered';
    });
    try {
      const rendered = await renderAnnotatedImageWithDimensions(
        { filename: 'source.png', dataUrl: 'source', width: 500, height: 300 },
        [
          {
            id: 'alpha',
            kind: 'rectangle',
            x: 10,
            y: 10,
            width: 40,
            height: 40,
            fill: '#ff0000',
            stroke: '#ffffff',
            strokeWidth: 2,
            opacity: 0.5,
            zIndex: 0,
          },
        ],
      );
      expect(rendered.dataUrl).toBe('data:image/png;base64,rendered');
      expect(sizes.some(([width, height]) => width === rendered.width && height === rendered.height)).toBe(
        true,
      );
      expect(sizes.every(([width, height]) => width <= rendered.width && height <= rendered.height)).toBe(
        true,
      );
      expect(bitmap.src).toBe('');
    } finally {
      Konva.pixelRatio = ratio;
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  test('releases the source when decoding fails without masking the original error', async () => {
    const failure = new Error('decode failed');
    const bitmap = { src: '', decode: vi.fn().mockRejectedValue(failure) };
    vi.stubGlobal(
      'Image',
      class {
        constructor() {
          return bitmap;
        }
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    try {
      await expect(
        renderAnnotatedImageWithDimensions(
          { filename: 'source.png', dataUrl: 'private image bytes', width: 100, height: 100 },
          [],
        ),
      ).rejects.toBe(failure);
      expect(bitmap.src).toBe('');
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  test('accepts ordinary screenshot output bounds', () => {
    expect(() =>
      assertAnnotatedImageRenderBounds({ x: -32, y: -32, width: 3904, height: 2224 }),
    ).not.toThrow();
  });

  test('rejects an oversized side before stage allocation with actionable dimensions', () => {
    expect(() =>
      assertAnnotatedImageRenderBounds({
        x: 0,
        y: 0,
        width: ANNOTATED_IMAGE_RENDER_LIMITS.maxDimension + 1,
        height: 100,
      }),
    ).toThrowError(AnnotatedImageRenderLimitError);
    expect(() =>
      assertAnnotatedImageRenderBounds({
        x: 0,
        y: 0,
        width: ANNOTATED_IMAGE_RENDER_LIMITS.maxDimension + 1,
        height: 100,
      }),
    ).toThrow(/Move distant annotations closer/);
  });

  test('rejects non-finite geometry', () => {
    expect(() => assertAnnotatedImageRenderBounds({ x: Number.NaN, y: 0, width: 100, height: 100 })).toThrow(
      /invalid or non-finite geometry/,
    );
  });

  test('rejects an extreme font before decoding an image or allocating a stage', async () => {
    await expect(
      renderAnnotatedImageWithDimensions(
        { filename: 'safe.png', dataUrl: 'not-decoded', width: 100, height: 100 },
        [
          {
            id: 'huge-text',
            kind: 'text',
            x: 0,
            y: 0,
            text: 'Too large',
            fontSize: ANNOTATED_IMAGE_RENDER_LIMITS.maxFontSize + 1,
            zIndex: 0,
          },
        ],
      ),
    ).rejects.toThrow(/Reduce that font size before rendering/);
  });
});

describe('exported privacy masks', () => {
  test.each([
    ['pixelate', 10.9, 12.9, 20.9, 10.9, { x: 10, y: 12, width: 22, height: 12 }],
    ['pixelate', 10.9, 12.9, -20.9, -10.9, { x: 0, y: 2, width: 11, height: 11 }],
    ['blur', 50, 10, -20, 10, { x: 50, y: 10, width: 20, height: 10 }],
    ['blur', 10.9, 12.9, -20.9, -10.9, { x: 10, y: 12, width: 22, height: 12 }],
    ['pixelate', -3.2, 95.2, 10.4, 20.4, { x: 0, y: 95, width: 8, height: 5 }],
    ['blur', 10.9, 12.9, 20.9, 10.9, { x: 10, y: 12, width: 22, height: 12 }],
    ['blur', -3.2, 95.2, 10.4, 20.4, { x: 0, y: 95, width: 8, height: 5 }],
  ] as const)(
    'renders %s over every editor-covered source pixel (%s, %s, %s, %s)',
    async (kind, x, y, width, height, expected) => {
      const bitmap = { src: '', naturalWidth: 100, naturalHeight: 100, decode: async () => undefined };
      vi.stubGlobal(
        'Image',
        class {
          constructor() {
            return bitmap;
          }
        },
      );
      const samples: unknown[][] = [];
      const painted: Array<{ x: number; y: number; width: number; height: number }> = [];
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
        this: HTMLCanvasElement,
      ) {
        return new Proxy(
          { canvas: this },
          {
            get(target, property) {
              if (property === 'canvas') return target.canvas;
              if (property === 'measureText') return () => ({ width: 10 });
              if (property === 'getLineDash') return () => [];
              if (property === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
              if (property === 'drawImage')
                return (...args: unknown[]) => {
                  if (args[0] === bitmap && args.length === 9) samples.push(args);
                };
              return () => undefined;
            },
          },
        ) as unknown as CanvasRenderingContext2D;
      });
      const capture = (shape: Konva.Shape) => {
        const point = shape.getAbsolutePosition();
        painted.push({ ...point, width: shape.width(), height: shape.height() });
      };
      const drawImage = Konva.Image.prototype._sceneFunc;
      vi.spyOn(Konva.Image.prototype, '_sceneFunc').mockImplementation(function (this: Konva.Image, context) {
        if (this.image() instanceof HTMLCanvasElement) capture(this);
        drawImage.call(this, context);
      });
      const drawRect = Konva.Rect.prototype._sceneFunc;
      vi.spyOn(Konva.Rect.prototype, '_sceneFunc').mockImplementation(function (this: Konva.Rect, context) {
        if (this.fill() === '#0b0d12') capture(this);
        drawRect.call(this, context);
      });
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,masked');
      try {
        const output = await renderAnnotatedImageWithDimensions(
          { filename: 'private.png', dataUrl: 'source', width: 100, height: 100 },
          [{ id: 'mask', kind, x, y, width, height, strokeWidth: 0, zIndex: 0, points: [] }],
        );
        expect(output.dataUrl).toBe('data:image/png;base64,masked');
        expect(painted.length).toBeGreaterThan(0);
        for (const mask of painted) {
          expect({ ...mask, x: mask.x + output.bounds.x, y: mask.y + output.bounds.y }).toEqual(expected);
        }
        if (kind === 'pixelate') {
          expect(samples.length).toBeGreaterThan(0);
          for (const sample of samples)
            expect(sample.slice(1, 5)).toEqual([expected.x, expected.y, expected.width, expected.height]);
        }
      } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    },
  );
});
