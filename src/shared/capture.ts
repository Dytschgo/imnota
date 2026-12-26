/** CSS/DIP rectangle relative to one display. */
export interface CaptureRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptureDisplay {
  id: number;
  bounds: CaptureRectangle;
  scaleFactor: number;
}

/** Seconds the capture start path waits so hover menus and tooltips can appear. */
export const CAPTURE_DELAY_SECONDS = [3, 5] as const;
export type CaptureDelaySeconds = (typeof CAPTURE_DELAY_SECONDS)[number];

export const CAPTURE_OVERLAY_MODES = ['region', 'window', 'display'] as const;
export type CaptureOverlayMode = (typeof CAPTURE_OVERLAY_MODES)[number];

export interface CaptureSelectionState {
  selection: CaptureRectangle | null;
  complete: boolean;
  actionsDisplayId: number | null;
  mode: CaptureOverlayMode;
  windowTitle: string | null;
  windowMessage: string | null;
}

export interface CaptureOverlayPayload {
  displayId: number;
  displayBounds: CaptureRectangle;
  imageDataUrl: string;
  lastRegion: CaptureRectangle | null;
  lastRegionAvailable: boolean;
  quickAccess?: boolean;
}

/** macOS denies screen access; ad-hoc signed updates lose the earlier grant. */
export const MAC_CAPTURE_PERMISSION_MESSAGE =
  'Imnota is not allowed to record the screen. macOS resets this permission after each Imnota update. Choose Fix permission, or use Import or Paste.';

export const WINDOW_CAPTURE_UNAVAILABLE_MESSAGE =
  'Imnota could not identify windows on this device. Choose Area to select manually.';

/** Last successful region from this app session in global DIP coordinates. */
export interface LastCaptureRegion {
  bounds: CaptureRectangle;
  displays: CaptureDisplay[];
}

export const LAST_CAPTURE_REGION_UNAVAILABLE_MESSAGE =
  'Capture an area first. Repeat last area uses the last successful area from this session.';

export const LAST_CAPTURE_REGION_DISPLAY_GONE_MESSAGE =
  'The display layout used for the last area is no longer available. Capture a new area, or reconnect the displays.';

export const LAST_CAPTURE_REGION_INVALID_MESSAGE =
  'The last captured area no longer fits that display. Capture a new area.';

export const MAX_CAPTURE_DIMENSION = 16_384;
/** 8K fits; prohibit decoded images that would require excessive native memory. */
export const MAX_CAPTURE_PIXELS = 64_000_000;

export function normalizeCaptureRectangle(
  raw: CaptureRectangle,
  displaySize: Pick<CaptureRectangle, 'width' | 'height'>,
): CaptureRectangle | null {
  if (![raw.x, raw.y, raw.width, raw.height, displaySize.width, displaySize.height].every(Number.isFinite))
    return null;
  if (displaySize.width <= 0 || displaySize.height <= 0 || raw.width <= 0 || raw.height <= 0) return null;
  const left = Math.min(Math.max(raw.x, 0), displaySize.width);
  const top = Math.min(Math.max(raw.y, 0), displaySize.height);
  const right = Math.min(Math.max(raw.x + raw.width, 0), displaySize.width);
  const bottom = Math.min(Math.max(raw.y + raw.height, 0), displaySize.height);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Map DIP selection coordinates through the actual native thumbnail dimensions. */
export function captureRectangleToImagePixels(
  selection: CaptureRectangle,
  displaySize: Pick<CaptureRectangle, 'width' | 'height'>,
  imageSize: Pick<CaptureRectangle, 'width' | 'height'>,
): CaptureRectangle | null {
  const normalized = normalizeCaptureRectangle(selection, displaySize);
  if (
    !normalized ||
    !Number.isFinite(imageSize.width) ||
    !Number.isFinite(imageSize.height) ||
    imageSize.width < 1 ||
    imageSize.height < 1 ||
    imageSize.width > MAX_CAPTURE_DIMENSION ||
    imageSize.height > MAX_CAPTURE_DIMENSION ||
    imageSize.width * imageSize.height > MAX_CAPTURE_PIXELS
  )
    return null;
  const scaleX = imageSize.width / displaySize.width;
  const scaleY = imageSize.height / displaySize.height;
  const left = Math.floor(normalized.x * scaleX);
  const top = Math.floor(normalized.y * scaleY);
  const right = Math.ceil((normalized.x + normalized.width) * scaleX);
  const bottom = Math.ceil((normalized.y + normalized.height) * scaleY);
  const x = Math.min(Math.max(left, 0), imageSize.width);
  const y = Math.min(Math.max(top, 0), imageSize.height);
  const clampedRight = Math.min(Math.max(right, 0), imageSize.width);
  const clampedBottom = Math.min(Math.max(bottom, 0), imageSize.height);
  if (clampedRight <= x || clampedBottom <= y) return null;
  return { x, y, width: clampedRight - x, height: clampedBottom - y };
}
