import { useDecodedImage } from '../canvas/useDecodedImage';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Arrow,
  Ellipse,
  Group,
  Image as KonvaImage,
  Layer,
  Line,
  Rect,
  Stage,
  Text,
  Transformer,
} from 'react-konva';
import type Konva from 'konva';
import { exportBounds } from '../../shared/crop';
import { textAnnotationNoteNumbers } from '../../shared/annotation-order';
import {
  NOTE_BADGE_GAP,
  NOTE_BADGE_HEIGHT,
  noteBadgeWidth,
  normalizeAnnotationBounds,
  textAnnotationLayout,
} from '../../shared/annotation-geometry';
import type { Annotation, AnnotationKind, ImagePayload } from '../../shared/types';
import { createId } from '../../shared/utils';
import {
  committedTextAnnotationSize,
  createBrowserTextMeasurer,
  edgePanVelocity,
  liveTextColor,
  semanticAnnotationColor,
  sourceSizeFromEditorResize,
  textEditorPresentationSize,
  type AnnotationEditorResize,
  type CanvasTheme,
} from '../canvas/annotation-layout';
import {
  captureContentPointer,
  finalizeAnnotationDrag,
  releaseContentPointer,
  type ActiveAnnotationDrag,
} from '../canvas/pointer-interaction';
import { CANVAS_COMMAND_EVENT, canvasCommandFromEvent, viewportForCanvasCommand } from '../canvas/commands';
import { constrainDraftDelta } from '../canvas/constrain';
import {
  describeSelectedAnnotation,
  nextKeyboardSelection,
  nudgeAnnotation,
  nudgeDeltaForKey,
} from '../canvas/keyboard';
import {
  nextNudgeBurst,
  nudgeBurstKey,
  type AnnotationChangeOptions,
  type NudgeBurst,
} from '../canvas/undo-coalescing';
import { createPixelationCache } from '../canvas/pixelation-cache';
import { viewportForLayoutChange, zoomAt, type Viewport, type ViewportSize } from '../viewport';
import { viewportToReveal } from '../canvas/reveal';
import { CanvasLoadState } from '../canvas/CanvasLoadState';
import type { ToolChoice } from './Toolbar';
import './annotation-canvas.css';
import './canvas-surface.css';

type ThemePreference = CanvasTheme | 'system';

interface EditingText {
  id: string;
  text: string;
  isNew: boolean;
  /** A new note stays out of the document until its text is committed, so creating it is one undo step. */
  pending?: Annotation;
}

export interface AnnotationCanvasProps {
  image: ImagePayload | null;
  /** The screenshot could not be loaded. Without an image, the canvas otherwise reports loading. */
  loadFailed?: boolean;
  onRetryLoad?: () => void;
  annotations: Annotation[];
  selectedId: string | null;
  revealAnnotationId?: string | null;
  tool: ToolChoice;
  onChange: (annotations: Annotation[], options?: AnnotationChangeOptions) => void;
  onSelect: (id: string | null) => void;
  onMessage?: (message: string) => void;
  stageRef: MutableRefObject<Konva.Stage | null>;
  onTool?: (tool: ToolChoice) => void;
  /** Pass the resolved app setting for immediate theme updates; DOM theme detection is the fallback. */
  theme?: ThemePreference;
  /** Optional current palette color for newly created annotations. */
  annotationColor?: string;
}

function systemTheme(): CanvasTheme {
  if (typeof window === 'undefined') return 'dark';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function domTheme(preference?: ThemePreference): CanvasTheme {
  if (preference && preference !== 'system') return preference;
  const attribute = document.documentElement.dataset.theme;
  if (attribute === 'light' || attribute === 'dark') return attribute;
  return systemTheme();
}

function useCanvasTheme(preference?: ThemePreference): CanvasTheme {
  const [theme, setTheme] = useState<CanvasTheme>(() => domTheme(preference));
  useEffect(() => {
    const update = () => setTheme(domTheme(preference));
    update();
    if (preference && preference !== 'system') return;
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener('change', update);
    return () => {
      observer.disconnect();
      media?.removeEventListener('change', update);
    };
  }, [preference]);
  return theme;
}

export function createDefaultAnnotation(
  kind: AnnotationKind,
  x: number,
  y: number,
  x2: number,
  y2: number,
  annotations: readonly Annotation[],
  theme: CanvasTheme,
  color?: string,
): Annotation {
  const semanticColor = color ?? semanticAnnotationColor(kind, theme);
  const base = {
    id: createId('ann'),
    kind,
    x,
    y,
    width: Math.max(2, x2 - x),
    height: Math.max(2, y2 - y),
    rotation: 0,
    stroke: semanticColor,
    fill: 'transparent',
    strokeWidth: 4,
    opacity: 1,
    zIndex: annotations.reduce((maximum, annotation) => Math.max(maximum, annotation.zIndex), -1) + 1,
  };
  if (kind === 'highlight')
    return { ...base, fill: semanticColor, opacity: 0.26, stroke: semanticColor, strokeWidth: 2 };
  if (kind === 'step')
    return {
      ...base,
      width: 48,
      height: 48,
      fill: semanticColor,
      stroke: '#ffffff',
      strokeWidth: 2,
      stepNumber:
        annotations.reduce(
          (maximum, annotation) =>
            Math.max(maximum, annotation.kind === 'step' ? (annotation.stepNumber ?? 1) : 0),
          0,
        ) + 1,
    };
  if (kind === 'text')
    return {
      ...base,
      text: '',
      fill: semanticColor,
      stroke: semanticColor,
      fontSize: 24,
      width: 260,
      height: 42,
    };
  if (kind === 'callout')
    return {
      ...base,
      text: '',
      fill: semanticColor,
      stroke: semanticColor,
      fontSize: 18,
      width: 240,
      height: 58,
    };
  if (kind === 'blur')
    return { ...base, fill: '#0b0d12', stroke: '#ffffff', opacity: 1, strokeWidth: 1, blurIntensity: 14 };
  return base;
}

/** Copies a pen draft's mutable point buffer so rendered and committed strokes never alias it. */
function snapshotDraft(draft: Annotation | null): Annotation | null {
  return draft?.kind === 'pen' && draft.points ? { ...draft, points: draft.points.slice() } : draft;
}

export function AnnotationCanvas({
  image,
  loadFailed,
  onRetryLoad,
  annotations,
  selectedId,
  revealAnnotationId,
  tool,
  onChange,
  onSelect,
  onMessage,
  stageRef,
  onTool,
  theme: themePreference,
  annotationColor,
}: AnnotationCanvasProps) {
  const theme = useCanvasTheme(themePreference);
  const measureText = useMemo(() => createBrowserTextMeasurer(), []);
  const wrapRef = useRef<HTMLDivElement>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const revealedMatch = useRef<string | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });
  const [draft, setDraft] = useState<Annotation | null>(null);
  /**
   * The latest draft, ahead of `draft` while a frame is pending. Pointer input reads and writes this;
   * React state follows once per animation frame. A pen draft's `points` here is a mutable buffer.
   */
  const draftRef = useRef<Annotation | null>(null);
  const draftFrame = useRef<number | null>(null);
  const penPoints = useRef<number[] | null>(null);
  const [cropBox, setCropBox] = useState<Annotation | null>(null);
  const cropTransformerRef = useRef<Konva.Transformer>(null);
  const cropping = tool === 'crop';
  const sourceBounds = image
    ? exportBounds(image.width, image.height, cropping ? [] : annotations)
    : { x: 0, y: 0, width: 1, height: 1 };
  const cropBounds =
    image && (draft?.kind === 'crop' || cropBox)
      ? exportBounds(image.width, image.height, [
          normalizeAnnotationBounds(draft?.kind === 'crop' ? draft : cropBox!),
        ])
      : sourceBounds;
  const { imageObj, decodeFailed, retryDecode } = useDecodedImage(image?.dataUrl);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, scale: 1 });
  /**
   * The latest viewport, ahead of `viewport` while a frame is pending. Every pan, wheel, command,
   * fit and reveal reads and writes this, so operations compose in the order they arrive.
   */
  const viewportRef = useRef(viewport);
  /** Pointer pan and wheel input render at most once per animation frame. */
  const viewportFrame = useRef<number | null>(null);
  /** True once the user pans or zooms; a resize then preserves their view instead of refitting. */
  const userAdjustedViewport = useRef(false);
  const viewportLayout = useRef<{ filename: string; dataUrl: string; size: ViewportSize } | null>(null);
  const nudgeBurst = useRef<NudgeBurst | null>(null);
  const keyboardHelpId = useId();
  const [spaceHeld, setSpaceHeld] = useState(false);
  /** The pointer position a pan last applied; each move pans the latest viewport by the difference. */
  const pan = useRef<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<EditingText | null>(null);
  const capturedPointer = useRef<number | null>(null);
  // Completion can emit both a shape/stage pointerclick and a compatibility tap.
  // Keep them together until the next gesture starts, rather than consuming only the first click.
  const createdInPointerGesture = useRef(false);
  const pointerPosition = useRef<{ x: number; y: number } | null>(null);
  const dragging = useRef<ActiveAnnotationDrag | null>(null);
  const edgePanFrame = useRef<number | null>(null);
  const edgePanTime = useRef<number | null>(null);
  const finalizePointerInteractionRef = useRef<(event?: Event) => void>(() => undefined);
  const explicitEditorResize = useRef<{ id: string; size: AnnotationEditorResize } | null>(null);
  const editorResizeListenerCleanup = useRef<(() => void) | null>(null);

  /** Replaces the draft immediately, dropping any frame-pending pointer update. */
  const replaceDraft = useCallback((next: Annotation | null) => {
    if (draftFrame.current !== null) cancelAnimationFrame(draftFrame.current);
    draftFrame.current = null;
    penPoints.current = null;
    draftRef.current = next;
    setDraft(next);
  }, []);

  /** Records pointer input now and renders it at most once per animation frame. */
  const scheduleDraft = useCallback((next: Annotation) => {
    draftRef.current = next;
    if (draftFrame.current !== null) return;
    draftFrame.current = requestAnimationFrame(() => {
      draftFrame.current = null;
      setDraft(snapshotDraft(draftRef.current));
    });
  }, []);

  /** Records the latest viewport now and renders it at most once per animation frame. */
  const scheduleViewport = useCallback((next: Viewport) => {
    viewportRef.current = next;
    if (viewportFrame.current !== null) return;
    viewportFrame.current = requestAnimationFrame(() => {
      viewportFrame.current = null;
      setViewport(viewportRef.current);
    });
  }, []);

  /** Renders a viewport now. Derive it from `viewportRef` so it includes input still waiting for its frame. */
  const commitViewport = useCallback((next: Viewport) => {
    if (viewportFrame.current !== null) cancelAnimationFrame(viewportFrame.current);
    viewportFrame.current = null;
    viewportRef.current = next;
    setViewport(next);
  }, []);

  /** Renders frame-pending pan or wheel input now, so a gesture's last movement is never dropped. */
  const flushViewportFrame = useCallback(() => {
    if (viewportFrame.current !== null) commitViewport(viewportRef.current);
  }, [commitViewport]);

  useEffect(
    () => () => {
      if (draftFrame.current !== null) cancelAnimationFrame(draftFrame.current);
      if (viewportFrame.current !== null) cancelAnimationFrame(viewportFrame.current);
      draftFrame.current = null;
      viewportFrame.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!cropping || !image) {
      setCropBox(null);
      replaceDraft(null);
      return;
    }
    const bounds = exportBounds(image.width, image.height, annotations);
    setCropBox(
      annotations.some((annotation) => annotation.kind === 'crop')
        ? { id: 'crop-preview', kind: 'crop', ...bounds, zIndex: annotations.length }
        : null,
    );
    onSelect(null);
    // A crop session snapshots the current bounds; edits are committed only by Apply.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cropping, image?.dataUrl]);

  function finishCrop(apply: boolean) {
    if (apply && image && cropBox) {
      onChange([
        ...annotations.filter((annotation) => annotation.kind !== 'crop'),
        { ...cropBox, ...cropBounds, id: createId(), kind: 'crop', rotation: 0 },
      ]);
      onMessage?.('Crop applied. The original image is preserved; Undo restores the previous crop.');
    }
    setCropBox(null);
    replaceDraft(null);
    onTool?.('select');
    onSelect(null);
  }

  const finishCropRef = useRef(finishCrop);
  finishCropRef.current = finishCrop;

  useEffect(() => {
    if (!cropping) return;
    const key = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.closest('input, textarea, select, [role="dialog"]') ||
          (event.key === 'Enter' && event.target.closest('button, a[href], [role="button"]')))
      )
        return;
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        finishCropRef.current(event.key === 'Enter');
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [cropping]);

  useEffect(() => {
    const transformer = cropTransformerRef.current;
    const node = transformer?.getStage()?.findOne('#crop-preview');
    transformer?.nodes(node && !draft ? [node] : []);
    transformer?.getLayer()?.batchDraw();
  }, [cropping, cropBox, draft, imageObj]);

  useLayoutEffect(
    () => () => {
      // Input for the previous screenshot is dropped; the layout effect below refits the next one.
      if (viewportFrame.current !== null) cancelAnimationFrame(viewportFrame.current);
      viewportFrame.current = null;
    },
    [image?.filename, image?.dataUrl],
  );

  const stopEdgePan = useCallback(() => {
    if (edgePanFrame.current !== null) cancelAnimationFrame(edgePanFrame.current);
    edgePanFrame.current = null;
    edgePanTime.current = null;
  }, []);

  const runEdgePan = useCallback(
    (time: number) => {
      const active = dragging.current;
      const pointer = pointerPosition.current;
      if (!active || !pointer) {
        stopEdgePan();
        return;
      }
      const elapsed = edgePanTime.current === null ? 16.67 : Math.min(34, time - edgePanTime.current);
      edgePanTime.current = time;
      const velocity = edgePanVelocity(pointer, size);
      const frameScale = elapsed / 16.67;
      const shiftX = velocity.x * frameScale;
      const shiftY = velocity.y * frameScale;
      if (shiftX || shiftY) {
        userAdjustedViewport.current = true;
        const scale = viewportRef.current.scale;
        commitViewport({
          ...viewportRef.current,
          x: viewportRef.current.x - shiftX,
          y: viewportRef.current.y - shiftY,
        });
        active.node.position({
          x: active.node.x() + shiftX / scale,
          y: active.node.y() + shiftY / scale,
        });
        active.node.getLayer()?.batchDraw();
      }
      edgePanFrame.current = requestAnimationFrame(runEdgePan);
    },
    [commitViewport, size, stopEdgePan],
  );

  const startEdgePan = useCallback(() => {
    if (edgePanFrame.current === null) edgePanFrame.current = requestAnimationFrame(runEdgePan);
  }, [runEdgePan]);

  useEffect(() => stopEdgePan, [stopEdgePan]);
  useEffect(
    () => () => {
      editorResizeListenerCleanup.current?.();
    },
    [],
  );

  const editingId = editing?.id;
  useEffect(() => {
    if (!editingId) return;
    editorRef.current?.focus();
    if (!editing?.isNew) editorRef.current?.select();
  }, [editingId, editing?.isNew]);

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.closest('input, textarea, select, [role="dialog"]') ||
          (event.code === 'Space' && event.target.closest('button, a[href], [role="button"]')))
      )
        return;
      if (event.code === 'Space') {
        event.preventDefault();
        setSpaceHeld(true);
      }
      if (event.key === 'Escape') {
        replaceDraft(null);
        pan.current = null;
        onSelect(null);
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      setSpaceHeld(false);
      pan.current = null;
    };
    const blur = (event: FocusEvent) => {
      setSpaceHeld(false);
      pan.current = null;
      replaceDraft(null);
      finalizePointerInteractionRef.current(event);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [onSelect, replaceDraft]);

  useEffect(() => {
    const resizeObserver = new ResizeObserver(() => {
      if (wrapRef.current) {
        const next = { width: wrapRef.current.clientWidth, height: wrapRef.current.clientHeight };
        setSize((current) =>
          current.width === next.width && current.height === next.height ? current : next,
        );
      }
    });
    if (wrapRef.current) resizeObserver.observe(wrapRef.current);
    return () => resizeObserver.disconnect();
  }, []);

  useEffect(() => {
    if (!image) {
      viewportLayout.current = null;
      userAdjustedViewport.current = false;
      return;
    }
    const previous = viewportLayout.current;
    const sameImage = previous?.filename === image.filename && previous.dataUrl === image.dataUrl;
    if (!sameImage) userAdjustedViewport.current = false;
    // Refit for a new screenshot or an untouched view; otherwise keep the user's zoom and centre.
    const next = viewportForLayoutChange(
      viewportRef.current,
      previous?.size ?? null,
      size,
      { x: sourceBounds.x, y: sourceBounds.y, width: sourceBounds.width, height: sourceBounds.height },
      sameImage && userAdjustedViewport.current,
    );
    viewportLayout.current = { filename: image.filename, dataUrl: image.dataUrl, size };
    commitViewport(next);
  }, [commitViewport, image, size, sourceBounds.x, sourceBounds.y, sourceBounds.width, sourceBounds.height]);

  useEffect(() => {
    const container = stageRef.current?.container();
    if (!container || !imageObj || !image) return;
    const handleCommand = (event: Event) => {
      const command = canvasCommandFromEvent(event);
      if (!command) return;
      userAdjustedViewport.current = command !== 'fit';
      // Start from the latest viewport, including a pan or wheel frame still waiting to render.
      const next = viewportForCanvasCommand(viewportRef.current, command, size, {
        width: sourceBounds.width,
        height: sourceBounds.height,
      });
      commitViewport(
        command === 'fit' || command === 'actual-size'
          ? { ...next, x: next.x - sourceBounds.x * next.scale, y: next.y - sourceBounds.y * next.scale }
          : next,
      );
    };
    container.addEventListener(CANVAS_COMMAND_EVENT, handleCommand);
    return () => container.removeEventListener(CANVAS_COMMAND_EVENT, handleCommand);
  }, [
    commitViewport,
    image,
    imageObj,
    size,
    stageRef,
    sourceBounds.x,
    sourceBounds.y,
    sourceBounds.width,
    sourceBounds.height,
  ]);

  useEffect(() => {
    if (!revealAnnotationId) {
      revealedMatch.current = null;
      return;
    }
    if (!image || !imageObj) return;
    const key = `${image.filename}:${revealAnnotationId}:${size.width}:${size.height}`;
    if (revealedMatch.current === key) return;
    let frame: number;
    let attempts = 0;
    const reveal = () => {
      attempts++;
      const stage = stageRef.current;
      const node = stage?.findOne((candidate: Konva.Node) => candidate.id() === revealAnnotationId);
      if (!stage || !node) {
        if (attempts < 120) frame = requestAnimationFrame(reveal);
        return;
      }
      // Measure in image coordinates, relative to the layer's view-transform group, so the bounds do not
      // depend on whichever viewport was last drawn while newer pan or wheel input waits for its frame.
      const layer = node.getLayer();
      let view: Konva.Node = node;
      while (view.getParent() && view.getParent() !== layer) view = view.getParent()!;
      revealedMatch.current = key;
      commitViewport(viewportToReveal(node.getClientRect({ relativeTo: view as Konva.Container }), size));
    };
    frame = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(frame);
  }, [commitViewport, revealAnnotationId, annotations, image, imageObj, size, stageRef]);

  const [pixelationCache] = useState(createPixelationCache);
  // Only a region whose image, bounds or block size changed is rebuilt; drawing a draft rebuilds just its own.
  const pixelated = useMemo(
    () =>
      imageObj
        ? pixelationCache.regions(imageObj, draft ? [...annotations, draft] : annotations)
        : new Map<string, HTMLCanvasElement>(),
    [annotations, draft, imageObj, pixelationCache],
  );
  // Release replaced and removed regions only after the canvases that replace them are committed.
  useEffect(() => pixelationCache.retain(pixelated), [pixelated, pixelationCache]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Strict Mode remounts at once; release the regions only when the canvas is really gone.
      queueMicrotask(() => {
        if (!mounted.current) pixelationCache.clear();
      });
    };
  }, [pixelationCache]);
  const noteNumbers = useMemo(() => textAnnotationNoteNumbers(annotations), [annotations]);

  useEffect(() => {
    const transformer = transformerRef.current;
    if (!transformer) return;
    // A bare `#` selector would match every node without an id, starting with the screenshot layer.
    const selected = selectedId
      ? transformer.getStage()?.findOne((node: Konva.Node) => node.id() === selectedId)
      : undefined;
    transformer.nodes(selected ? [selected] : []);
    transformer.getLayer()?.batchDraw();
  }, [annotations, selectedId, imageObj]);

  function localPointer(event: PointerEvent | MouseEvent | DragEvent): { x: number; y: number } | null {
    const bounds = wrapRef.current?.getBoundingClientRect();
    if (!bounds || !('clientX' in event)) return null;
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  function imagePoint(event: PointerEvent | MouseEvent): { x: number; y: number } | null {
    const pointer = localPointer(event);
    if (!pointer) return null;
    return {
      x: (pointer.x - viewportRef.current.x) / viewportRef.current.scale,
      y: (pointer.y - viewportRef.current.y) / viewportRef.current.scale,
    };
  }

  function pointerIsOnImage(point: { x: number; y: number }): boolean {
    return Boolean(
      image &&
      point.x >= sourceBounds.x &&
      point.y >= sourceBounds.y &&
      point.x <= sourceBounds.x + sourceBounds.width &&
      point.y <= sourceBounds.y + sourceBounds.height,
    );
  }

  function capturePointer(event: Konva.KonvaEventObject<PointerEvent>) {
    const content = event.target.getStage()?.content;
    if (!content) return;
    try {
      capturedPointer.current = captureContentPointer(content, event.evt.pointerId)
        ? event.evt.pointerId
        : null;
    } catch {
      capturedPointer.current = null;
    }
  }

  function releasePointer() {
    const pointerId = capturedPointer.current;
    if (pointerId === null) return;
    capturedPointer.current = null;
    const content = stageRef.current?.content;
    if (!content) return;
    try {
      releaseContentPointer(content, pointerId);
    } catch {
      // Capture may already have been released by the browser after cancellation.
    }
  }

  function beginTextEditing(annotation: Annotation, isNew: boolean) {
    editorResizeListenerCleanup.current?.();
    explicitEditorResize.current = null;
    onSelect(annotation.id);
    onTool?.('text');
    setEditing({
      id: annotation.id,
      text: annotation.text ?? '',
      isNew,
      pending: isNew ? annotation : undefined,
    });
  }

  function createTextAt(point: { x: number; y: number }) {
    if (!pointerIsOnImage(point)) return;
    const annotation = createDefaultAnnotation(
      'text',
      point.x,
      point.y,
      point.x + 2,
      point.y + 2,
      annotations,
      theme,
      annotationColor,
    );
    createdInPointerGesture.current = true;
    beginTextEditing(annotation, true);
  }

  function update(id: string, patch: Partial<Annotation>) {
    onChange(annotations.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function finalizePointerInteraction(event?: Event) {
    const active = dragging.current;
    if (active) finalizeAnnotationDrag(active, (id, position) => update(id, position), event);
    dragging.current = null;
    pointerPosition.current = null;
    stopEdgePan();
    releasePointer();
  }

  function abortPointerInteraction(event?: Event) {
    finalizePointerInteraction(event);
    pan.current = null;
    flushViewportFrame();
    replaceDraft(null);
  }

  finalizePointerInteractionRef.current = abortPointerInteraction;

  function finishEditing(commit: boolean) {
    if (!editing) return;
    editorResizeListenerCleanup.current?.();
    const annotation = editing.pending ?? annotations.find((item) => item.id === editing.id);
    if (!annotation) {
      explicitEditorResize.current = null;
      setEditing(null);
      onTool?.('select');
      return;
    }
    if (!commit) {
      if (editing.isNew) onSelect(null);
      explicitEditorResize.current = null;
      setEditing(null);
      onTool?.('select');
      return;
    }
    const nextText = editing.text;
    if (editing.isNew && !nextText.trim()) {
      onSelect(null);
    } else {
      const resized =
        explicitEditorResize.current?.id === annotation.id ? explicitEditorResize.current.size : undefined;
      const committedSize = committedTextAnnotationSize(annotation, nextText, measureText, resized);
      const committed = { text: nextText, width: committedSize.width, height: committedSize.height };
      if (editing.pending) onChange([...annotations, { ...editing.pending, ...committed }]);
      else update(annotation.id, committed);
      onMessage?.(editing.isNew ? 'Text note added' : 'Text note updated');
    }
    explicitEditorResize.current = null;
    setEditing(null);
    onTool?.('select');
  }

  function observeExplicitEditorResize(event: ReactPointerEvent<HTMLTextAreaElement>) {
    if (!editing) return;
    const editor = event.currentTarget;
    const activeEditingId = editing.id;
    const pointerId = event.pointerId;
    const initial = { width: editor.offsetWidth, height: editor.offsetHeight };
    const scale = viewportRef.current.scale;
    editorResizeListenerCleanup.current?.();
    const cleanup = () => {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      editorResizeListenerCleanup.current = null;
    };
    const finish = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return;
      const size = sourceSizeFromEditorResize(
        initial,
        { width: editor.offsetWidth, height: editor.offsetHeight },
        scale,
      );
      if (size.width !== undefined || size.height !== undefined) {
        const previous =
          explicitEditorResize.current?.id === activeEditingId ? explicitEditorResize.current.size : {};
        explicitEditorResize.current = { id: activeEditingId, size: { ...previous, ...size } };
      }
      cleanup();
    };
    editorResizeListenerCleanup.current = cleanup;
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  function beginPointer(event: Konva.KonvaEventObject<PointerEvent>) {
    createdInPointerGesture.current = false;
    if (
      cropping &&
      (event.target.id() === 'crop-preview' || event.target.getParent()?.className === 'Transformer')
    )
      return;
    capturePointer(event);
    const pointer = localPointer(event.evt);
    if (pointer) pointerPosition.current = pointer;
    if (editing) return;
    const stage = event.target.getStage();
    if (event.evt.button === 1 || spaceHeld || (tool === 'select' && event.target === stage)) {
      event.evt.preventDefault();
      if (pointer) pan.current = pointer;
      return;
    }
    if (event.evt.button !== 0 || event.target.getParent()?.className === 'Transformer') return;
    if (tool === 'select') return;
    const point = imagePoint(event.evt);
    if (!point || !pointerIsOnImage(point)) return;
    if (tool === 'text') {
      createTextAt(point);
      return;
    }
    replaceDraft(
      createDefaultAnnotation(
        tool,
        point.x,
        point.y,
        point.x + 2,
        point.y + 2,
        annotations,
        theme,
        annotationColor,
      ),
    );
  }

  function movePointer(event: Konva.KonvaEventObject<PointerEvent>) {
    const pointer = localPointer(event.evt);
    if (pointer) pointerPosition.current = pointer;
    if (pan.current && pointer) {
      const latest = viewportRef.current;
      const from = pan.current;
      pan.current = pointer;
      userAdjustedViewport.current = true;
      scheduleViewport({ ...latest, x: latest.x + pointer.x - from.x, y: latest.y + pointer.y - from.y });
      return;
    }
    const current = draftRef.current;
    if (!current || ['callout', 'step'].includes(current.kind)) return;
    const point = imagePoint(event.evt);
    if (!point) return;
    // Shift snaps lines and arrows to 45° steps and makes boxes square; without it the delta is untouched.
    const delta = constrainDraftDelta(
      current.kind,
      { x: point.x - current.x, y: point.y - current.y },
      event.evt.shiftKey,
    );
    if (current.kind === 'pen') {
      // Append to one buffer instead of copying the whole stroke on every move.
      let points = penPoints.current;
      if (!points || current.points !== points) points = penPoints.current = [...(current.points ?? [0, 0])];
      points.push(delta.x, delta.y);
      scheduleDraft({
        ...current,
        points,
        width: Math.max(4, Math.abs(delta.x)),
        height: Math.max(4, Math.abs(delta.y)),
      });
    } else if (current.kind === 'arrow' || current.kind === 'line')
      scheduleDraft({
        ...current,
        points: [0, 0, delta.x, delta.y],
        width: Math.abs(delta.x),
        height: Math.abs(delta.y),
      });
    else scheduleDraft({ ...current, width: delta.x, height: delta.y });
  }

  function endPointer(event: Konva.KonvaEventObject<PointerEvent>) {
    // Konva turns native cancellation over a listening shape into pointerup.
    // Inspect the native event before releasing capture or committing the draft.
    if (event.evt.type === 'pointercancel' || event.evt.type === 'touchcancel') {
      abortPointerInteraction(event.evt);
      return;
    }
    const wasDragging = dragging.current !== null;
    finalizePointerInteraction(event.evt);
    if (wasDragging) return;
    if (pan.current) {
      pan.current = null;
      flushViewportFrame();
      return;
    }
    // The latest pointer input, including any move still waiting for its frame.
    const current = snapshotDraft(draftRef.current);
    if (!current) return;
    if (
      Math.abs(current.width ?? 0) < 4 &&
      Math.abs(current.height ?? 0) < 4 &&
      !['callout', 'step'].includes(current.kind)
    ) {
      replaceDraft(null);
      return;
    }
    const completed = normalizeAnnotationBounds(current);
    if (completed.kind === 'crop') {
      setCropBox({ ...completed, id: 'crop-preview' });
      replaceDraft(null);
      return;
    }
    // The completion click can hit the stage or an older shape under the new mark.
    createdInPointerGesture.current = true;
    if (completed.kind === 'callout') beginTextEditing(completed, true);
    else {
      onChange([...annotations, completed]);
      onSelect(completed.id);
      onTool?.('select');
    }
    replaceDraft(null);
  }

  function handleCanvasKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    // Only keys pressed on the focused canvas itself: the text editor and crop buttons keep their own keys.
    if (event.target !== event.currentTarget || event.defaultPrevented || event.nativeEvent.isComposing)
      return;
    if (!image || !imageObj || editing || cropping || draft || event.altKey || event.ctrlKey || event.metaKey)
      return;
    if (event.key === 'Tab') {
      const next = nextKeyboardSelection(annotations, selectedId, event.shiftKey ? -1 : 1);
      if (next === null && selectedId === null) return;
      onSelect(next);
      // Past either end the selection clears and Tab moves focus on, so the canvas never traps focus.
      if (next !== null) event.preventDefault();
      return;
    }
    const delta = nudgeDeltaForKey(event.key, event.shiftKey);
    if (!delta || !selectedId) return;
    const next = nudgeAnnotation(annotations, selectedId, delta);
    if (next === annotations) return;
    event.preventDefault();
    event.stopPropagation();
    nudgeBurst.current = nextNudgeBurst(nudgeBurst.current, selectedId, Date.now());
    onChange(next, { coalesce: nudgeBurstKey(nudgeBurst.current) });
  }

  useEffect(() => {
    nudgeBurst.current = null;
  }, [selectedId, tool, image?.filename, image?.dataUrl]);

  function cancelPointer(event: Konva.KonvaEventObject<PointerEvent>) {
    abortPointerInteraction(event.evt);
  }

  function dragPointer(event: Konva.KonvaEventObject<DragEvent>) {
    const pointer = localPointer(event.evt);
    if (pointer) pointerPosition.current = pointer;
  }

  function startAnnotationDrag(annotation: Annotation, event: Konva.KonvaEventObject<DragEvent>) {
    dragging.current = {
      id: annotation.id,
      kind: annotation.kind,
      width: Math.abs(annotation.width ?? 0),
      height: Math.abs(annotation.height ?? 0),
      node: event.target,
      finalized: false,
    };
    dragPointer(event);
    startEdgePan();
  }

  function endAnnotationDrag(event: Konva.KonvaEventObject<DragEvent>) {
    finalizePointerInteraction(event.evt);
  }

  function commonProps(annotation: Annotation) {
    return {
      key: annotation.id,
      id: annotation.id,
      x: annotation.x,
      y: annotation.y,
      rotation: annotation.rotation,
      opacity: annotation.kind === 'blur' ? 1 : annotation.opacity,
      draggable: tool === 'select' && !spaceHeld && !editing,
      visible: editing?.id !== annotation.id,
      onPointerDblClick: () => {
        if (createdInPointerGesture.current) return;
        if (annotation.kind === 'text' || annotation.kind === 'callout') beginTextEditing(annotation, false);
      },
      onDblTap: () => {
        if (createdInPointerGesture.current) return;
        if (annotation.kind === 'text' || annotation.kind === 'callout') beginTextEditing(annotation, false);
      },
      onPointerClick: () => {
        if (!createdInPointerGesture.current) onSelect(annotation.id);
      },
      onTap: () => {
        if (!createdInPointerGesture.current) onSelect(annotation.id);
      },
      onDragStart: (event: Konva.KonvaEventObject<DragEvent>) => startAnnotationDrag(annotation, event),
      onDragMove: dragPointer,
      onDragEnd: endAnnotationDrag,
    };
  }

  function renderAnnotation(annotation: Annotation) {
    const common = commonProps(annotation);
    const stroke = annotation.stroke ?? '#ef4444';
    const strokeWidth = annotation.strokeWidth ?? 4;
    if (annotation.kind === 'pixelate')
      return (
        <KonvaImage
          {...common}
          image={pixelated.get(annotation.id)}
          width={annotation.width ?? 20}
          height={annotation.height ?? 20}
          imageSmoothingEnabled={false}
          opacity={1}
          rotation={0}
        />
      );
    if (annotation.kind === 'arrow')
      return (
        <Arrow
          {...common}
          points={annotation.points ?? [0, 0, annotation.width ?? 10, annotation.height ?? 10]}
          stroke={stroke}
          strokeWidth={strokeWidth}
          fill={stroke}
          pointerLength={12}
          pointerWidth={10}
          pointerAtEnding={annotation.arrowhead !== false}
        />
      );
    if (annotation.kind === 'line' || annotation.kind === 'pen')
      return (
        <Line
          {...common}
          points={annotation.points ?? [0, 0, annotation.width ?? 10, annotation.height ?? 10]}
          stroke={stroke}
          strokeWidth={strokeWidth}
          lineCap="round"
          lineJoin="round"
        />
      );
    if (annotation.kind === 'ellipse')
      return (
        <Ellipse
          {...common}
          radiusX={Math.abs((annotation.width ?? 20) / 2)}
          radiusY={Math.abs((annotation.height ?? 20) / 2)}
          x={annotation.x + (annotation.width ?? 0) / 2}
          y={annotation.y + (annotation.height ?? 0) / 2}
          stroke={stroke}
          strokeWidth={strokeWidth}
          fill={annotation.fill === 'transparent' ? undefined : annotation.fill}
        />
      );
    if (annotation.kind === 'text') {
      const layout = textAnnotationLayout(annotation, measureText);
      const noteNumber = noteNumbers.get(annotation.id);
      const badgeWidth = noteNumber ? noteBadgeWidth(noteNumber) : 0;
      return (
        <Group {...common} width={layout.width} height={layout.height}>
          <Text
            text={layout.wrappedText}
            fontSize={layout.fontSize}
            fontFamily={annotation.fontFamily ?? 'Arial'}
            fontStyle={annotation.fontStyle}
            align={annotation.align}
            fill={liveTextColor(
              annotation.fill === 'transparent' ? annotation.stroke : (annotation.fill ?? annotation.stroke),
              theme,
            )}
            width={layout.width}
            height={layout.height}
            padding={layout.padding}
            lineHeight={1.25}
            wrap="none"
          />
          {noteNumber && (
            <Group x={layout.width + NOTE_BADGE_GAP} y={0} listening={false}>
              <Rect
                width={badgeWidth}
                height={NOTE_BADGE_HEIGHT}
                fill="#111827"
                stroke="#ffffff"
                strokeWidth={1}
                cornerRadius={5}
              />
              <Text
                text={`Note ${noteNumber}`}
                width={badgeWidth}
                height={NOTE_BADGE_HEIGHT}
                fill="#ffffff"
                fontSize={11}
                fontStyle="bold"
                align="center"
                verticalAlign="middle"
              />
            </Group>
          )}
        </Group>
      );
    }
    if (annotation.kind === 'callout') {
      const layout = textAnnotationLayout(annotation, measureText);
      const noteNumber = noteNumbers.get(annotation.id);
      const badgeWidth = noteNumber ? noteBadgeWidth(noteNumber) : 0;
      return (
        <Group {...common} width={layout.width} height={layout.height}>
          <Rect
            width={layout.width}
            height={layout.height}
            fill={annotation.fill ?? '#6857f5'}
            cornerRadius={8}
          />
          <Text
            text={layout.wrappedText}
            fill="#ffffff"
            fontSize={layout.fontSize}
            fontFamily={annotation.fontFamily ?? 'Arial'}
            fontStyle={annotation.fontStyle}
            align={annotation.align}
            width={layout.width}
            height={layout.height}
            padding={layout.padding}
            lineHeight={1.25}
            wrap="none"
            verticalAlign="middle"
          />
          {noteNumber && (
            <Group x={layout.width + NOTE_BADGE_GAP} y={0} listening={false}>
              <Rect
                width={badgeWidth}
                height={NOTE_BADGE_HEIGHT}
                fill="#111827"
                stroke="#ffffff"
                strokeWidth={1}
                cornerRadius={5}
              />
              <Text
                text={`Note ${noteNumber}`}
                width={badgeWidth}
                height={NOTE_BADGE_HEIGHT}
                fill="#ffffff"
                fontSize={11}
                fontStyle="bold"
                align="center"
                verticalAlign="middle"
              />
            </Group>
          )}
        </Group>
      );
    }
    if (annotation.kind === 'step')
      return (
        <Group {...common}>
          <Ellipse
            radiusX={(annotation.width ?? 48) / 2}
            radiusY={(annotation.height ?? 48) / 2}
            fill={annotation.fill ?? '#6857f5'}
            stroke={annotation.stroke ?? '#ffffff'}
            strokeWidth={2}
            x={(annotation.width ?? 48) / 2}
            y={(annotation.height ?? 48) / 2}
          />
          <Text
            text={String(annotation.stepNumber ?? 1)}
            fill="#ffffff"
            fontSize={Math.min(annotation.width ?? 48, annotation.height ?? 48) * 0.46}
            fontStyle="bold"
            width={annotation.width ?? 48}
            height={annotation.height ?? 48}
            align="center"
            verticalAlign="middle"
          />
        </Group>
      );
    return (
      <Rect
        {...common}
        width={Math.abs(annotation.width ?? 20)}
        height={Math.abs(annotation.height ?? 20)}
        stroke={stroke}
        strokeWidth={strokeWidth}
        fill={
          annotation.kind === 'blur'
            ? '#0b0d12'
            : annotation.fill === 'transparent'
              ? undefined
              : annotation.fill
        }
        cornerRadius={annotation.kind === 'rounded-rectangle' ? 8 : 0}
        dash={annotation.kind === 'crop' ? [8, 6] : undefined}
      />
    );
  }

  useEffect(() => {
    if (!imageObj) return;
    const content = stageRef.current?.content;
    if (!content) return;
    const lostPointerCapture = (event: PointerEvent) => {
      queueMicrotask(() => {
        if (capturedPointer.current === event.pointerId) finalizePointerInteractionRef.current(event);
      });
    };
    content.addEventListener('lostpointercapture', lostPointerCapture);
    return () => content.removeEventListener('lostpointercapture', lostPointerCapture);
  }, [imageObj, stageRef]);

  const editedAnnotation = editing
    ? (editing.pending ?? annotations.find((annotation) => annotation.id === editing.id))
    : null;
  const editedLayout = editedAnnotation
    ? textAnnotationLayout({ ...editedAnnotation, text: editing?.text ?? editedAnnotation.text }, measureText)
    : null;
  const editorPresentation = editedLayout ? textEditorPresentationSize(editedLayout, viewport.scale) : null;
  const viewTransform = { x: viewport.x, y: viewport.y, scaleX: viewport.scale, scaleY: viewport.scale };
  const sortedAnnotations = annotations
    .filter((annotation) => annotation.kind !== 'crop')
    .sort((left, right) => left.zIndex - right.zIndex);

  return (
    <div
      className="canvas-wrap annotation-canvas canvas-workspace-surface"
      tabIndex={0}
      role="application"
      aria-label="Annotation canvas"
      aria-describedby={keyboardHelpId}
      onKeyDown={handleCanvasKeyDown}
      onBlur={() => {
        nudgeBurst.current = null;
      }}
      data-testid="annotation-canvas"
      style={{ cursor: spaceHeld || pan.current ? 'grabbing' : tool === 'select' ? 'default' : 'crosshair' }}
      ref={wrapRef}
      data-image-x={viewport.x}
      data-image-y={viewport.y}
      data-image-scale={viewport.scale}
      data-source-x={sourceBounds.x}
      data-source-y={sourceBounds.y}
      data-source-width={sourceBounds.width}
      data-source-height={sourceBounds.height}
    >
      <div className="canvas-meta">
        <span>
          {image ? `${image.width} × ${image.height}` : loadFailed ? 'Screenshot unavailable' : 'Loading…'}
        </span>
        <span>
          {Math.round(viewport.scale * 100)}% · {tool === 'select' ? 'Select and move' : `Tool: ${tool}`}
        </span>
      </div>
      {imageObj ? (
        <Stage
          ref={stageRef}
          width={size.width}
          height={size.height}
          className="konva-stage"
          onPointerDown={beginPointer}
          onTouchStart={() => {
            // A later touch-only tap also starts a new gesture. The compatibility
            // touchstart during our captured pointer gesture must retain its guard.
            if (capturedPointer.current === null) createdInPointerGesture.current = false;
          }}
          onPointerMove={movePointer}
          onPointerUp={endPointer}
          onPointerCancel={cancelPointer}
          onPointerDblClick={(event) => {
            if (
              createdInPointerGesture.current ||
              editing ||
              tool !== 'select' ||
              event.target !== event.target.getStage()
            )
              return;
            const point = imagePoint(event.evt);
            if (point) createTextAt(point);
          }}
          onWheel={(event) => {
            event.evt.preventDefault();
            // Each event applies, with its own zoom clamp, on top of the latest viewport.
            const latest = viewportRef.current;
            let next: Viewport;
            if (event.evt.ctrlKey || event.evt.metaKey) {
              const pointer = event.target.getStage()?.getPointerPosition();
              if (!pointer) return;
              next = zoomAt(latest, pointer, Math.exp(-event.evt.deltaY * 0.01));
            } else {
              next = { ...latest, x: latest.x - event.evt.deltaX, y: latest.y - event.evt.deltaY };
            }
            userAdjustedViewport.current = true;
            scheduleViewport(next);
          }}
          onPointerClick={(event) => {
            if (createdInPointerGesture.current) return;
            if (event.target === event.target.getStage()) onSelect(null);
          }}
        >
          {/*
            Three layers, bottom to top, so a draft frame redraws only the top canvas: the full-resolution
            screenshot (never hit-tested), saved annotations, then the draft, crop overlay and transformers.
            The screenshot stays the first stage canvas, which native smoke checks sample for image pixels.
          */}
          <Layer listening={false}>
            <Group {...viewTransform}>
              <KonvaImage image={imageObj} {...sourceBounds} crop={sourceBounds} listening={false} />
            </Group>
          </Layer>
          <Layer>
            <Group {...viewTransform} listening={!cropping}>
              {sortedAnnotations.map(renderAnnotation)}
            </Group>
          </Layer>
          <Layer>
            <Group {...viewTransform}>
              {draft && draft.kind !== 'crop' && renderAnnotation(normalizeAnnotationBounds(draft))}
              {cropping && image && (cropBox || draft?.kind === 'crop') && (
                <>
                  <Rect
                    x={0}
                    y={0}
                    width={image.width}
                    height={cropBounds.y}
                    fill="rgba(0,0,0,0.6)"
                    listening={false}
                  />
                  <Rect
                    x={0}
                    y={cropBounds.y + cropBounds.height}
                    width={image.width}
                    height={image.height - cropBounds.y - cropBounds.height}
                    fill="rgba(0,0,0,0.6)"
                    listening={false}
                  />
                  <Rect
                    x={0}
                    y={cropBounds.y}
                    width={cropBounds.x}
                    height={cropBounds.height}
                    fill="rgba(0,0,0,0.6)"
                    listening={false}
                  />
                  <Rect
                    x={cropBounds.x + cropBounds.width}
                    y={cropBounds.y}
                    width={image.width - cropBounds.x - cropBounds.width}
                    height={cropBounds.height}
                    fill="rgba(0,0,0,0.6)"
                    listening={false}
                  />
                  <Rect
                    id="crop-preview"
                    {...cropBounds}
                    stroke="#ffffff"
                    strokeWidth={1 / viewport.scale}
                    hitStrokeWidth={12 / viewport.scale}
                    draggable={!draft}
                    onDragEnd={(event) => {
                      const x = Math.max(0, Math.min(image.width - cropBounds.width, event.target.x()));
                      const y = Math.max(0, Math.min(image.height - cropBounds.height, event.target.y()));
                      event.target.position({ x, y });
                      setCropBox({
                        ...(cropBox ?? draft!),
                        x,
                        y,
                        width: cropBounds.width,
                        height: cropBounds.height,
                      });
                    }}
                    onTransformEnd={(event) => {
                      const node = event.target;
                      setCropBox({
                        ...(cropBox ?? draft!),
                        x: node.x(),
                        y: node.y(),
                        width: node.width() * node.scaleX(),
                        height: node.height() * node.scaleY(),
                      });
                      node.scale({ x: 1, y: 1 });
                    }}
                  />
                  {[1, 2].map((part) => (
                    <Group key={part} listening={false}>
                      <Line
                        points={[
                          cropBounds.x + (cropBounds.width * part) / 3,
                          cropBounds.y,
                          cropBounds.x + (cropBounds.width * part) / 3,
                          cropBounds.y + cropBounds.height,
                        ]}
                        stroke="rgba(255,255,255,0.45)"
                        strokeWidth={1 / viewport.scale}
                      />
                      <Line
                        points={[
                          cropBounds.x,
                          cropBounds.y + (cropBounds.height * part) / 3,
                          cropBounds.x + cropBounds.width,
                          cropBounds.y + (cropBounds.height * part) / 3,
                        ]}
                        stroke="rgba(255,255,255,0.45)"
                        strokeWidth={1 / viewport.scale}
                      />
                    </Group>
                  ))}
                  <Transformer
                    ref={cropTransformerRef}
                    rotateEnabled={false}
                    keepRatio={false}
                    flipEnabled={false}
                    anchorSize={10}
                    borderStroke="#ffffff"
                    boundBoxFunc={(previous, next) =>
                      next.width < 2 ||
                      next.height < 2 ||
                      next.x < viewport.x ||
                      next.y < viewport.y ||
                      next.x + next.width > viewport.x + image.width * viewport.scale ||
                      next.y + next.height > viewport.y + image.height * viewport.scale
                        ? previous
                        : next
                    }
                  />
                </>
              )}
              <Transformer
                ref={transformerRef}
                rotateEnabled={
                  !['crop', 'pixelate'].includes(
                    annotations.find((annotation) => annotation.id === selectedId)?.kind ?? '',
                  )
                }
                keepRatio={false}
                flipEnabled={false}
                borderStroke="#8e83ff"
                anchorStroke="#6857f5"
                anchorFill="#ffffff"
                anchorSize={10}
                onTransformEnd={() => {
                  const node = transformerRef.current?.nodes()[0];
                  if (!node || !selectedId) return;
                  const selected = annotations.find((annotation) => annotation.id === selectedId);
                  const width = Math.max(2, (selected?.width ?? node.width()) * node.scaleX());
                  const height = Math.max(2, (selected?.height ?? node.height()) * node.scaleY());
                  update(selectedId, {
                    x: node.x() - (selected?.kind === 'ellipse' ? width / 2 : 0),
                    y: node.y() - (selected?.kind === 'ellipse' ? height / 2 : 0),
                    rotation: node.rotation(),
                    width,
                    height,
                    ...(selected?.points
                      ? {
                          points: selected.points.map(
                            (point, index) => point * (index % 2 === 0 ? node.scaleX() : node.scaleY()),
                          ),
                        }
                      : {}),
                  });
                  node.scaleX(1);
                  node.scaleY(1);
                }}
              />
            </Group>
          </Layer>
        </Stage>
      ) : (
        <CanvasLoadState
          failed={decodeFailed || (!image && Boolean(loadFailed))}
          onRetry={() => {
            retryDecode();
            onRetryLoad?.();
          }}
        />
      )}
      {editing && editedAnnotation && editedLayout && editorPresentation && (
        <textarea
          ref={editorRef}
          aria-label="Edit annotation text"
          className="canvas-text-editor annotation-text-editor"
          placeholder="Type a note…"
          value={editing.text}
          style={{
            left: viewport.x + editedAnnotation.x * viewport.scale,
            top: viewport.y + editedAnnotation.y * viewport.scale,
            width: editorPresentation.width,
            minHeight: editorPresentation.height,
            fontSize: Math.max(12, editedLayout.fontSize * viewport.scale),
            color: liveTextColor(
              editedAnnotation.fill === 'transparent'
                ? editedAnnotation.stroke
                : (editedAnnotation.fill ?? editedAnnotation.stroke),
              theme,
            ),
            transform: `rotate(${editedAnnotation.rotation ?? 0}deg)`,
          }}
          onPointerDown={observeExplicitEditorResize}
          onChange={(event) => setEditing({ ...editing, text: event.target.value })}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Escape') {
              event.preventDefault();
              finishEditing(false);
            } else if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              finishEditing(true);
            }
          }}
          onBlur={() => finishEditing(true)}
        />
      )}
      {cropping && image && (
        <div className="crop-actions" role="group" aria-label="Crop controls">
          <span>
            {cropBounds.width} × {cropBounds.height}
          </span>
          <button
            type="button"
            onClick={() => {
              setCropBox(null);
              replaceDraft(null);
            }}
          >
            Draw new crop
          </button>
          <button
            type="button"
            onClick={() =>
              setCropBox({
                id: 'crop-preview',
                kind: 'crop',
                x: 0,
                y: 0,
                width: image.width,
                height: image.height,
                zIndex: 0,
              })
            }
          >
            Reset to full image
          </button>
          <button type="button" onClick={() => finishCrop(false)}>
            Cancel crop
          </button>
          <button type="button" disabled={!cropBox || Boolean(draft)} onClick={() => finishCrop(true)}>
            Apply crop
          </button>
        </div>
      )}
      <span id={keyboardHelpId} className="canvas-assistive-text">
        Tab selects the next annotation and Shift+Tab the previous one. Arrow keys move the selected
        annotation by 1 pixel, or 10 with Shift. Escape clears the selection.
      </span>
      <div className="canvas-assistive-text" aria-live="polite" data-testid="annotation-canvas-status">
        {describeSelectedAnnotation(annotations, selectedId)}
      </div>
      {/* Each tip stays on one line; narrow canvases keep only the two pointer tips. */}
      <div className="canvas-hint" hidden={cropping}>
        <span>Drag empty space to pan</span>
        <span>Double-click screenshot for text</span>
        <span className="canvas-hint-secondary">Shift+Enter for a new line</span>
        <span className="canvas-hint-secondary">0 fit · 1 actual size</span>
      </div>
    </div>
  );
}
