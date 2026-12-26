import type { Annotation } from '../shared/types';
import { exportBounds } from '../shared/crop';
import { normalizeAnnotationBounds } from '../shared/annotation-geometry';

/** The editor's size for a mask whose saved record omits one. Export must cover the same pixels. */
const DEFAULT_MASK_SIZE = 20;

/**
 * Every source pixel a saved opaque mask covers. The editor paints it from its stored origin with
 * absolute dimensions, so a stored negative size must not move it. A pixelation differs: the editor
 * draws it as an image, which extends left or up from the origin when a size is negative.
 */
export function maskBounds(width: number, height: number, mask: Annotation) {
  return exportBounds(width, height, [
    {
      ...mask,
      width: Math.abs(mask.width ?? DEFAULT_MASK_SIZE),
      height: Math.abs(mask.height ?? DEFAULT_MASK_SIZE),
      kind: 'crop',
    },
  ]);
}

/** The source pixels and block size a pixelation samples; equal samples produce identical output. */
export function pixelationSample(
  image: Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>,
  annotation: Annotation,
) {
  const bounds = exportBounds(image.naturalWidth, image.naturalHeight, [
    // A pixelation is always a rectangle, even when a saved record carries points.
    normalizeAnnotationBounds({
      ...annotation,
      kind: 'crop',
      points: undefined,
      width: annotation.width ?? DEFAULT_MASK_SIZE,
      height: annotation.height ?? DEFAULT_MASK_SIZE,
    }),
  ]);
  const block = Math.max(4, Math.min(100, annotation.blurIntensity ?? 14));
  return { bounds, block };
}

export function pixelatedRegion(image: HTMLImageElement, annotation: Annotation): HTMLCanvasElement {
  const { bounds, block } = pixelationSample(image, annotation);
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.ceil(bounds.width / block));
  small.height = Math.max(1, Math.ceil(bounds.height / block));
  const result = document.createElement('canvas');
  try {
    const context = small.getContext('2d');
    if (!context) throw new Error('Image processing is unavailable. Use an opaque mask instead.');
    context.drawImage(
      image,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      0,
      0,
      small.width,
      small.height,
    );
    result.width = bounds.width;
    result.height = bounds.height;
    const output = result.getContext('2d');
    if (!output) throw new Error('Image processing is unavailable.');
    output.imageSmoothingEnabled = false;
    output.drawImage(small, 0, 0, result.width, result.height);
    return result;
  } catch (error) {
    result.width = 0;
    result.height = 0;
    throw error;
  } finally {
    small.width = 0;
    small.height = 0;
  }
}
