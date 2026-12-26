import { exportBounds, type ImageBounds } from './crop.js';
import type { Annotation } from './types.js';

export function screenshotHasRedaction(
  annotations: readonly Pick<Annotation, 'kind'>[] | undefined,
): boolean {
  return (annotations ?? []).some(
    (annotation) => annotation.kind === 'blur' || annotation.kind === 'pixelate',
  );
}

/** Last crop wins. Omit when the crop is the full source so IPC stays smaller. */
function visibleTextCropRect(
  width: number | undefined,
  height: number | undefined,
  annotations: readonly Pick<Annotation, 'kind'>[] | undefined,
): ImageBounds | undefined {
  if (!width || !height || !annotations) return undefined;
  const bounds = exportBounds(width, height, annotations as Annotation[]);
  if (bounds.x === 0 && bounds.y === 0 && bounds.width === width && bounds.height === height)
    return undefined;
  return bounds;
}

/** Best-effort OCR for export Markdown. Never throws; never writes into project files. */
export async function recognisedScreenshotText(input: {
  includeRecognisedText: boolean;
  annotations?: readonly Annotation[];
  pngDataUrl: string;
  screenshotId: string;
  nativeWidth?: number;
  nativeHeight?: number;
  recognizer?(input: {
    pngDataUrl: string;
    screenshotId: string;
    crop?: ImageBounds;
  }): Promise<string | null | undefined>;
  /** Export-wide cancellation or time budget. The native request may finish later but is ignored. */
  signal?: AbortSignal;
}): Promise<string | undefined> {
  if (!input.includeRecognisedText || !input.recognizer) return undefined;
  if (screenshotHasRedaction(input.annotations)) return undefined;
  if (input.signal?.aborted) return undefined;
  const crop = visibleTextCropRect(input.nativeWidth, input.nativeHeight, input.annotations);
  try {
    const recognition = input.recognizer({
      pngDataUrl: input.pngDataUrl,
      screenshotId: input.screenshotId,
      ...(crop ? { crop } : {}),
    });
    const text = input.signal
      ? await Promise.race([
          recognition,
          new Promise<undefined>((resolve) =>
            input.signal!.addEventListener('abort', () => resolve(undefined), { once: true }),
          ),
        ])
      : await recognition;
    const trimmed = text?.replace(/\r\n?/g, '\n').trim();
    return trimmed || undefined;
  } catch {
    return undefined;
  }
}
