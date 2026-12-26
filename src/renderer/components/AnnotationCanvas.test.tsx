import { useState } from 'react';
import Konva from 'konva';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Annotation } from '../../shared/types';
import { dispatchCanvasCommand } from '../canvas/commands';
import { zoomAt } from '../viewport';
import { AnnotationCanvas } from './AnnotationCanvas';
import type { ToolChoice } from './Toolbar';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const context = new Proxy({} as Record<PropertyKey, unknown>, {
    get(target, property) {
      if (property in target) return target[property];
      if (property === 'measureText') return (text: string) => ({ width: text.length * 8 });
      if (property === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
      return () => undefined;
    },
    set(target, property, value) {
      target[property] = value;
      return true;
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountCanvas(
  initialTool: ToolChoice = 'rectangle',
  initialAnnotations: Annotation[] = [],
  revealAnnotationId?: string,
  initialSelectedId: string | null = null,
) {
  const image = document.createElement('img');
  Object.defineProperties(image, { naturalWidth: { value: 900 }, naturalHeight: { value: 600 } });
  vi.spyOn(window, 'Image').mockImplementation(function () {
    return image;
  });
  const stageRef = { current: null as Konva.Stage | null };
  let saved: Annotation[] = initialAnnotations;
  let selection: string | null = null;
  function Harness() {
    const [annotations, setAnnotations] = useState<Annotation[]>(initialAnnotations);
    const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
    const [tool, setTool] = useState(initialTool);
    return (
      <AnnotationCanvas
        image={{ filename: 'fixture.png', dataUrl: 'data:image/png;base64,fixture', width: 900, height: 600 }}
        annotations={annotations}
        selectedId={selectedId}
        tool={tool}
        onChange={(next) => {
          saved = next;
          setAnnotations(next);
        }}
        onSelect={(id) => {
          selection = id;
          setSelectedId(id);
        }}
        onTool={setTool}
        stageRef={stageRef}
        revealAnnotationId={revealAnnotationId}
        theme="dark"
      />
    );
  }
  const { unmount } = render(<Harness />);
  fireEvent.load(image);
  const stage = stageRef.current!;
  const captured = new Set<number>();
  Object.defineProperties(stage.content, {
    setPointerCapture: { value: (id: number) => captured.add(id) },
    hasPointerCapture: { value: (id: number) => captured.has(id) },
    releasePointerCapture: { value: (id: number) => captured.delete(id) },
  });
  const canvas = screen.getByTestId('annotation-canvas');
  function pointer(type: string, x: number, y: number, shiftKey = false, pointerType = 'mouse') {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: x,
      clientY: y,
      shiftKey,
    });
    Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: pointerType } });
    act(() => stage.content.dispatchEvent(event));
    return event;
  }
  function touch(type: 'touchstart' | 'touchend' | 'touchcancel', x: number, y: number) {
    const contact = { identifier: 7, clientX: x, clientY: y };
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      touches: { value: type === 'touchstart' ? [contact] : [] },
      changedTouches: { value: [contact] },
    });
    act(() => stage.content.dispatchEvent(event));
    return event;
  }
  return {
    stage,
    canvas,
    image,
    unmount,
    pointer,
    touch,
    captured,
    saved: () => saved,
    selected: () => selection,
  };
}

test('a search target that appears on a later frame is revealed in the viewport', () => {
  let frame: FrameRequestCallback | undefined;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frame = callback;
    return 42;
  });
  const { stage } = mountCanvas('select', [{ ...existingRectangle, x: 1800 }], existingRectangle.id);
  const node = stage.findOne(`#${existingRectangle.id}`) as Konva.Shape;
  const parent = node.getParent()!;
  expect(node.getClientRect().x).toBeGreaterThan(stage.width());
  node.remove();
  const firstFrame = frame!;
  frame = undefined;
  act(() => firstFrame(0));
  expect(frame).toBeDefined();
  parent.add(node);
  act(() => frame!(16));
  const rect = node.getClientRect();
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(stage.width());
  expect(rect.y + rect.height).toBeLessThanOrEqual(stage.height());
});

test('wheel input waits for one frame and replays pan and zoom in order with per-event clamps', () => {
  const { stage, canvas } = mountCanvas();
  let frame: FrameRequestCallback | undefined;
  const request = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frame = callback;
    return 42;
  });
  const initial = {
    x: Number(canvas.dataset.imageX),
    y: Number(canvas.dataset.imageY),
    scale: Number(canvas.dataset.imageScale),
  };
  let expected = initial;
  const wheel = (options: WheelEventInit) => {
    expected =
      options.ctrlKey || options.metaKey
        ? zoomAt(
            expected,
            { x: options.clientX ?? 0, y: options.clientY ?? 0 },
            Math.exp(-(options.deltaY ?? 0) * 0.01),
          )
        : { ...expected, x: expected.x - (options.deltaX ?? 0), y: expected.y - (options.deltaY ?? 0) };
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...options });
    act(() => stage.content.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
  };
  wheel({ deltaX: 5, deltaY: 10 });
  wheel({ ctrlKey: true, deltaY: -10, clientX: 100, clientY: 150 });
  wheel({ deltaX: 7, deltaY: 20 });
  wheel({ metaKey: true, deltaY: -20, clientX: 300, clientY: 250 });
  wheel({ ctrlKey: true, deltaY: -1000, clientX: 200, clientY: 100 });
  expect(expected.scale).toBe(8);
  wheel({ ctrlKey: true, deltaY: -Math.log(2) * 100, clientX: 250, clientY: 150 });
  wheel({ ctrlKey: true, deltaY: Math.log(2) * 100, clientX: 350, clientY: 200 });
  expect(expected.scale).toBe(4);
  expect(request).toHaveBeenCalledTimes(1);
  expect(Number(canvas.dataset.imageX)).toBe(initial.x);
  expect(Number(canvas.dataset.imageY)).toBe(initial.y);
  expect(Number(canvas.dataset.imageScale)).toBe(initial.scale);
  act(() => frame!(0));
  expect(Number(canvas.dataset.imageScale)).toBeCloseTo(expected.scale);
  expect(Number(canvas.dataset.imageX)).toBeCloseTo(expected.x);
  expect(Number(canvas.dataset.imageY)).toBeCloseTo(expected.y);
});

test('a real Konva stage click following React pointerup keeps the new square selected for immediate nudges', () => {
  const { stage, canvas, pointer, saved } = mountCanvas();
  const events: { type: string; event: Event; target: Konva.Node }[] = [];
  stage.on('pointerup.regression pointerclick.regression', (event) => {
    events.push({ type: event.type, event: event.evt, target: event.target });
  });
  pointer('pointerdown', 200, 200);
  pointer('pointermove', 270, 220, true);
  const up = pointer('pointerup', 270, 220, true);
  expect(events.map((event) => event.type)).toEqual(['pointerup', 'pointerclick']);
  expect(events.every((event) => event.event === up && event.target === stage)).toBe(true);
  const rectangle = saved()[0];
  expect(rectangle.width).toBe(rectangle.height);
  expect(screen.getByTestId('annotation-canvas-status')).toHaveTextContent('selected, 1 of');
  fireEvent.keyDown(canvas, { key: 'ArrowRight' });
  fireEvent.keyDown(canvas, { key: 'ArrowDown', shiftKey: true });
  expect(saved()[0]).toMatchObject({ x: rectangle.x + 1, y: rectangle.y + 10 });
  // This is a subsequent single click, outside Konva's double-click window.
  vi.advanceTimersByTime(Konva.dblClickWindow + 1);
  pointer('pointerdown', 600, 400);
  pointer('pointerup', 600, 400);
  expect(screen.getByTestId('annotation-canvas-status')).toBeEmptyDOMElement();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.keyDown(canvas, { key: 'ArrowRight' });
  expect(saved()[0]).toMatchObject({ x: rectangle.x + 1, y: rectangle.y + 10 });
  // Hit testing is the only canvas-raster operation substituted in jsdom. The node's real click bubbles.
  vi.spyOn(stage, 'getIntersection').mockReturnValue(stage.findOne(`#${rectangle.id}`) as Konva.Shape);
  vi.advanceTimersByTime(Konva.dblClickWindow + 1);
  pointer('pointerdown', 240, 240);
  pointer('pointerup', 240, 240);
  expect(screen.getByTestId('annotation-canvas-status')).toHaveTextContent('selected, 1 of');
});

test.each(['ellipse', 'arrow', 'pen'] as const)(
  '%s creation retains selection and moves the saved whole mark',
  (tool) => {
    const { canvas, pointer, saved } = mountCanvas(tool);
    pointer('pointerdown', 200, 200);
    pointer('pointermove', 270, 230, true);
    pointer('pointerup', 270, 230, true);
    const mark = saved()[0];
    expect(screen.getByTestId('annotation-canvas-status')).toHaveTextContent('selected, 1 of');
    fireEvent.keyDown(canvas, { key: 'ArrowLeft', shiftKey: true });
    expect(saved()[0]).toMatchObject({ x: mark.x - 10, y: mark.y });
    expect(saved()[0].points).toEqual(mark.points);
  },
);

test('pointer cancellation with lost native capture abandons the draft before the next gesture', async () => {
  const { pointer, saved } = mountCanvas();
  pointer('pointerdown', 200, 200);
  pointer('pointermove', 270, 230);
  pointer('pointercancel', 270, 230);
  pointer('lostpointercapture', 270, 230);
  await act(async () => {
    await Promise.resolve();
  });
  pointer('pointerup', 270, 230);
  expect(saved()).toEqual([]);
  pointer('pointerdown', 200, 200);
  pointer('pointermove', 270, 230);
  pointer('pointerup', 270, 230);
  expect(saved()).toHaveLength(1);
  expect(screen.getByTestId('annotation-canvas-status')).toHaveTextContent('selected, 1 of');
});

test.each(['text', 'callout'] as const)(
  '%s keeps its pending editor through the pointer click and cancellation saves no empty note',
  (tool) => {
    const { pointer, saved } = mountCanvas(tool);
    pointer('pointerdown', 200, 200);
    pointer('pointerup', 200, 200);
    const editor = screen.getByRole('textbox', { name: 'Edit annotation text' });
    expect(document.activeElement).toBe(editor);
    expect(saved()).toEqual([]);
    fireEvent.keyDown(editor, { key: 'ArrowRight' });
    expect(saved()).toEqual([]);
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Edit annotation text' })).not.toBeInTheDocument();
    expect(saved()).toEqual([]);
  },
);

test('crop completion keeps a preview and waits for Apply rather than selecting a saved mark', () => {
  const { pointer, saved } = mountCanvas('crop');
  pointer('pointerdown', 200, 200);
  pointer('pointermove', 270, 230, true);
  pointer('pointerup', 270, 230, true);
  expect(saved()).toEqual([]);
  expect(screen.getByTestId('annotation-canvas-status')).toBeEmptyDOMElement();
  fireEvent.click(screen.getByRole('button', { name: 'Apply crop' }));
  expect(saved()[0]).toMatchObject({ kind: 'crop' });
  expect(screen.getByTestId('annotation-canvas-status')).toBeEmptyDOMElement();
});

const existingRectangle: Annotation = {
  id: 'existing-rect',
  kind: 'rectangle',
  x: 100,
  y: 100,
  width: 400,
  height: 300,
  fill: 'transparent',
  zIndex: 0,
};

// jsdom has no hit raster. Substitute only the known rectangle/ellipse geometry;
// real Konva DOM dispatch still decides down/up targets and click/tap bubbling.
function rectangleAndEllipseHits(stage: Konva.Stage) {
  const rectangle = stage.findOne('#existing-rect') as Konva.Rect;
  return vi.spyOn(stage, 'getIntersection').mockImplementation((position) => {
    const ellipse = stage.findOne('Ellipse') as Konva.Ellipse | undefined;
    if (ellipse) {
      const point = ellipse.getAbsoluteTransform().copy().invert().point(position);
      const radius = ellipse.radiusX(); // These fixtures draw circles with Shift.
      if (Math.abs(Math.hypot(point.x, point.y) - radius) <= ellipse.strokeWidth() / 2) return ellipse;
    }
    const point = rectangle.getAbsoluteTransform().copy().invert().point(position);
    return point.x >= 0 && point.x <= rectangle.width() && point.y >= 0 && point.y <= rectangle.height()
      ? rectangle
      : null;
  });
}

test.each(['mouse', 'touch'] as const)(
  'ellipse completion over an existing shape keeps the new selection through %s duplicates and later clicks',
  (input) => {
    const f = mountCanvas('ellipse', [existingRectangle]);
    rectangleAndEllipseHits(f.stage);
    const events: { type: string; native: Event; target: Konva.Node }[] = [];
    f.stage.on(
      'pointerdown.regression pointerup.regression pointerclick.regression tap.regression',
      (event) => {
        events.push({ type: event.type, native: event.evt, target: event.target });
      },
    );
    // Pair compatibility starts in one dispatch turn, before React mounts the draft.
    act(() => {
      f.pointer('pointerdown', 200, 200, false, input);
      if (input === 'mouse') f.pointer('mousedown', 200, 200);
      else f.touch('touchstart', 200, 200);
    });
    f.pointer('pointermove', 270, 270, true, input);
    const ellipse = f.stage.findOne('Ellipse') as Konva.Ellipse;
    const corner = ellipse.getAbsoluteTransform().copy().invert().point({ x: 270, y: 270 });
    expect(Math.hypot(corner.x, corner.y) - ellipse.radiusX()).toBeGreaterThan(ellipse.strokeWidth() / 2);
    const up = f.pointer('pointerup', 270, 270, true, input);
    if (input === 'mouse') {
      f.pointer('mouseup', 270, 270);
      f.pointer('click', 270, 270);
    } else f.touch('touchend', 270, 270);
    expect(events.filter((event) => event.type.startsWith('pointer')).map((event) => event.type)).toEqual([
      'pointerdown',
      'pointerup',
      'pointerclick',
    ]);
    expect(events.every((event) => event.target.id() === existingRectangle.id)).toBe(true);
    expect(events.find((event) => event.type === 'pointerclick')?.native).toBe(up);
    if (input === 'touch') expect(events.some((event) => event.type === 'tap')).toBe(true);
    const mark = f.saved()[1];
    expect(mark.kind).toBe('ellipse');
    expect(f.selected()).toBe(mark.id);
    fireEvent.keyDown(f.canvas, { key: 'ArrowRight' });
    expect(f.saved()[1].x).toBe(mark.x + 1);
    expect(f.saved()[0]).toEqual(existingRectangle);

    // A new pointerdown ends the guard even if completion's click never arrived.
    vi.advanceTimersByTime(Konva.dblClickWindow + 1);
    f.pointer('pointerdown', 600, 400, false, input);
    f.pointer('pointerup', 600, 400, false, input);
    expect(f.selected()).toBeNull();
    vi.advanceTimersByTime(Konva.dblClickWindow + 1);
    f.pointer('pointerdown', 180, 200, false, input);
    if (input === 'touch') f.touch('touchstart', 180, 200);
    f.pointer('pointerup', 180, 200, false, input);
    if (input === 'touch') f.touch('touchend', 180, 200);
    expect(f.selected()).toBe(existingRectangle.id);
  },
);

test.each(['pointercancel', 'touchcancel'] as const)(
  'native %s hitting the owned draft emits Konva pointerup but saves nothing, even after lost capture',
  async (cancelType) => {
    const f = mountCanvas();
    f.pointer('pointerdown', 200, 200);
    f.pointer('pointermove', 270, 230);
    const draft = f.stage.find('Rect').find((node) => node.id().startsWith('ann_')) as Konva.Rect;
    expect(draft).toBeDefined();
    expect(f.captured.has(7)).toBe(true);
    // The release point is the filled rectangle's corner, a real listening hit.
    const hit = vi.spyOn(f.stage, 'getIntersection').mockReturnValue(draft);
    const nativeTypes: string[] = [];
    f.stage.on('pointerup.regression', (event) => nativeTypes.push(event.evt.type));
    if (cancelType === 'pointercancel') f.pointer(cancelType, 270, 230);
    else f.touch(cancelType, 270, 230);
    expect(nativeTypes).toEqual([cancelType]);
    expect(f.saved()).toEqual([]); // Abort precedes the later native lost-capture notification.
    f.pointer('lostpointercapture', 270, 230);
    await act(async () => {
      await Promise.resolve();
    });
    hit.mockRestore();
    f.pointer('pointerup', 270, 230);
    expect(f.saved()).toEqual([]);
    expect(f.selected()).toBeNull();
    expect(f.stage.findOne(`#${draft.id()}`)).toBeUndefined();
    f.pointer('pointerdown', 200, 200);
    f.pointer('pointermove', 270, 230);
    f.pointer('pointerup', 270, 230);
    expect(f.saved()).toHaveLength(1);
    expect(f.selected()).toBe(f.saved()[0].id);
  },
);

test.each(['text', 'callout'] as const)(
  '%s stays selected after the creation click and Enter commit',
  (tool) => {
    const f = mountCanvas(tool);
    f.pointer('pointerdown', 200, 200);
    f.pointer('pointerup', 200, 200);
    const editor = screen.getByRole('textbox', { name: 'Edit annotation text' });
    expect(document.activeElement).toBe(editor);
    expect(f.saved()).toEqual([]);
    const pendingId = f.selected();
    expect(pendingId).not.toBeNull();
    fireEvent.change(editor, { target: { value: 'Keep this note selected' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(f.saved()).toHaveLength(1);
    expect(f.saved()[0].text).toBe('Keep this note selected');
    expect(f.saved()[0].id).toBe(pendingId);
    expect(f.selected()).toBe(f.saved()[0].id);
    expect(screen.getByTestId('annotation-canvas-status')).toHaveTextContent('selected, 1 of');
    const beforeNudge = f.saved()[0].y;
    fireEvent.keyDown(f.canvas, { key: 'ArrowDown', shiftKey: true });
    expect(f.saved()[0].y).toBe(beforeNudge + 10);
  },
);

test('a missing completion click does not swallow the next legitimate shape click', () => {
  const f = mountCanvas('ellipse', [existingRectangle]);
  rectangleAndEllipseHits(f.stage);
  const clicks: Event[] = [];
  f.stage.on('pointerclick.regression', (event) => clicks.push(event.evt));
  // Start outside the existing rectangle and end over it: Konva emits no click.
  f.pointer('pointerdown', 100, 100);
  f.pointer('pointermove', 270, 270, true);
  f.pointer('pointerup', 270, 270, true);
  expect(clicks).toEqual([]);
  expect(f.selected()).toBe(f.saved()[1].id);
  vi.advanceTimersByTime(Konva.dblClickWindow + 1);
  f.pointer('pointerdown', 180, 200);
  f.pointer('pointerup', 180, 200);
  expect(clicks).toHaveLength(1);
  expect(f.selected()).toBe(existingRectangle.id);
});

test('the next touch-only tap on an existing mark is not a completion duplicate', () => {
  const f = mountCanvas('ellipse', [existingRectangle]);
  rectangleAndEllipseHits(f.stage);
  f.pointer('pointerdown', 200, 200, false, 'touch');
  f.pointer('pointermove', 270, 270, true, 'touch');
  f.pointer('pointerup', 270, 270, true, 'touch');
  expect(f.selected()).toBe(f.saved()[1].id);
  vi.advanceTimersByTime(Konva.dblClickWindow + 1);
  f.touch('touchstart', 180, 200);
  f.touch('touchend', 180, 200);
  expect(f.selected()).toBe(existingRectangle.id);
});

test.each(['text', 'callout'] as const)(
  '%s created over a mark stays selected through pointerclick, tap and Enter',
  (tool) => {
    const f = mountCanvas(tool, [existingRectangle]);
    rectangleAndEllipseHits(f.stage);
    act(() => {
      f.pointer('pointerdown', 200, 200, false, 'touch');
      f.touch('touchstart', 200, 200);
    });
    f.pointer('pointerup', 200, 200, false, 'touch');
    f.touch('touchend', 200, 200);
    const pendingId = f.selected();
    expect(pendingId).not.toBeNull();
    expect(pendingId).not.toBe(existingRectangle.id);
    const editor = screen.getByRole('textbox', { name: 'Edit annotation text' });
    expect(document.activeElement).toBe(editor);
    expect(f.saved()).toEqual([existingRectangle]);
    fireEvent.change(editor, { target: { value: 'New note over a mark' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(f.saved()[1]).toMatchObject({ id: pendingId, text: 'New note over a mark' });
    expect(f.selected()).toBe(pendingId);
    vi.advanceTimersByTime(Konva.dblClickWindow + 1);
    f.pointer('pointerdown', 600, 400);
    f.pointer('pointerup', 600, 400);
    expect(f.selected()).toBeNull();
  },
);

test('later double clicks still create text and reopen an existing editor for Enter or Escape', () => {
  const f = mountCanvas('select');
  for (let click = 0; click < 2; click++) {
    f.pointer('pointerdown', 200, 200);
    f.pointer('pointerup', 200, 200);
  }
  let editor = screen.getByRole('textbox', { name: 'Edit annotation text' });
  fireEvent.change(editor, { target: { value: 'Original text' } });
  fireEvent.keyDown(editor, { key: 'Enter' });
  const note = f.saved()[0];
  expect(f.selected()).toBe(note.id);
  // Target the note's actual text child; its commonProps handlers live on the parent Group.
  const group = f.stage.findOne(`#${note.id}`) as Konva.Group;
  vi.spyOn(f.stage, 'getIntersection').mockReturnValue(group.findOne('Text') as Konva.Text);
  for (const key of ['Escape', 'Enter']) {
    vi.advanceTimersByTime(Konva.dblClickWindow + 1);
    for (let click = 0; click < 2; click++) {
      f.pointer('pointerdown', 200, 200);
      f.pointer('pointerup', 200, 200);
    }
    editor = screen.getByRole('textbox', { name: 'Edit annotation text' });
    fireEvent.change(editor, { target: { value: 'Edited text' } });
    fireEvent.keyDown(editor, { key });
    expect(f.saved()).toHaveLength(1);
    expect(f.saved()[0].text).toBe(key === 'Escape' ? 'Original text' : 'Edited text');
  }
});

/** Queues animation frames so a test decides when each one runs. */
function controlFrames() {
  let next = 1;
  const pending = new Map<number, FrameRequestCallback>();
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    pending.set(next, callback);
    return next++;
  });
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    pending.delete(id);
  });
  return {
    pending: () => [...pending.keys()],
    cancel,
    run() {
      const callbacks = [...pending.values()];
      pending.clear();
      act(() => callbacks.forEach((callback) => callback(performance.now())));
    },
  };
}

function viewportOf(canvas: HTMLElement) {
  return { x: Number(canvas.dataset.imageX), y: Number(canvas.dataset.imageY) };
}

function draftNode(stage: Konva.Stage, type: string) {
  return stage.find(type).find((node) => node.id().startsWith('ann_'));
}

test('pen moves within one frame render once and pointerup keeps every point', () => {
  const f = mountCanvas('pen');
  const frames = controlFrames();
  const scale = Number(f.canvas.dataset.imageScale);
  f.pointer('pointerdown', 200, 200);
  const moves = [
    [210, 205],
    [220, 215],
    [235, 220],
    [250, 240],
  ];
  for (const [x, y] of moves) f.pointer('pointermove', x, y);
  expect(frames.pending()).toHaveLength(1);
  // The initial draft stays on screen until the frame renders.
  expect((draftNode(f.stage, 'Line') as Konva.Line).points()).toEqual([0, 0, 2, 2]);
  frames.run();
  expect((draftNode(f.stage, 'Line') as Konva.Line).points()).toHaveLength(2 + moves.length * 2);
  // pointerup commits a last move that is still waiting for its frame.
  f.pointer('pointermove', 270, 250);
  f.pointer('pointerup', 270, 250);
  expect(frames.pending()).toEqual([]);
  const points = f.saved()[0].points!;
  expect(points).toHaveLength(2 + (moves.length + 1) * 2);
  expect(points.at(-2)).toBeCloseTo(70 / scale);
  expect(points.at(-1)).toBeCloseTo(50 / scale);
  // The committed stroke does not alias the buffer that the next stroke appends to.
  const committed = [...points];
  f.pointer('pointerdown', 300, 300);
  f.pointer('pointermove', 320, 320);
  frames.run();
  expect(f.saved()[0].points).toEqual(committed);
});

test('pointer pan commits once per frame and pointerup applies the last movement', () => {
  const f = mountCanvas('select');
  const frames = controlFrames();
  const start = viewportOf(f.canvas);
  f.pointer('pointerdown', 600, 400);
  for (let move = 1; move <= 60; move++) f.pointer('pointermove', 600 + move, 400 + move / 2);
  expect(frames.pending()).toHaveLength(1);
  expect(viewportOf(f.canvas)).toEqual(start);
  frames.run();
  expect(viewportOf(f.canvas)).toEqual({ x: start.x + 60, y: start.y + 30 });
  f.pointer('pointermove', 700, 450);
  f.pointer('pointerup', 700, 450);
  expect(frames.pending()).toEqual([]);
  expect(viewportOf(f.canvas)).toEqual({ x: start.x + 100, y: start.y + 50 });
});

test.each([
  ['draft', 'rectangle'],
  ['pan', 'select'],
] as const)('unmounting mid-gesture cancels the pending %s frame', (_, tool) => {
  const f = mountCanvas(tool);
  const frames = controlFrames();
  f.pointer('pointerdown', 600, 400);
  f.pointer('pointermove', 640, 420);
  const [frame] = frames.pending();
  expect(frame).toBeDefined();
  f.unmount();
  expect(frames.cancel).toHaveBeenCalledWith(frame);
});

test('the screenshot, saved marks and the draft with transformers draw on separate layers', () => {
  const f = mountCanvas('rectangle', [existingRectangle]);
  const layers = f.stage.getLayers();
  expect(layers).toHaveLength(3);
  const [screenshot, saved, draft] = layers;
  expect(screenshot.listening()).toBe(false);
  expect(screenshot.find('Image').map((node) => (node as Konva.Image).image())).toEqual([f.image]);
  // Native smoke checks sample the first stage canvas for screenshot pixels.
  expect(f.stage.content.querySelector('canvas')).toBe(screenshot.getNativeCanvasElement());
  expect(f.stage.findOne(`#${existingRectangle.id}`)?.getLayer()).toBe(saved);
  expect(draft.find('Transformer')).toHaveLength(1);
  const frames = controlFrames();
  f.pointer('pointerdown', 600, 450);
  f.pointer('pointermove', 660, 500);
  frames.run();
  expect(draftNode(f.stage, 'Rect')?.getLayer()).toBe(draft);
  // A draft frame invalidates only its own layer, never the full-resolution screenshot.
  const redraws = vi.spyOn(Konva.Layer.prototype, 'batchDraw');
  f.pointer('pointermove', 700, 520);
  frames.run();
  expect(redraws.mock.contexts.length).toBeGreaterThan(0);
  expect(new Set(redraws.mock.contexts)).toEqual(new Set([draft]));
});

const pixelations: Annotation[] = [0, 1, 2].map((index) => ({
  id: `pixels-${index}`,
  kind: 'pixelate',
  x: 50 + index * 250,
  y: 400,
  width: 200,
  height: 150,
  blurIntensity: 14,
  zIndex: index,
}));

function pixelRegions(stage: Konva.Stage, annotations: Annotation[]) {
  return annotations.map(
    (annotation) => (stage.findOne(`#${annotation.id}`) as Konva.Image).image() as HTMLCanvasElement,
  );
}

function expectSameRegions(actual: HTMLCanvasElement[], expected: HTMLCanvasElement[]) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((canvas, index) => expect(canvas).toBe(expected[index]));
}

function drawGesture(f: ReturnType<typeof mountCanvas>, frames: ReturnType<typeof controlFrames>) {
  f.pointer('pointerdown', 300, 100);
  for (let move = 1; move <= 12; move++) {
    f.pointer('pointermove', 300 + move * 5, 100 + move * 3);
    if (move % 3 === 0) frames.run();
  }
  f.pointer('pointerup', 360, 136);
}

test('drawing a rectangle over pixelations rebuilds no pixelation region', () => {
  const f = mountCanvas('rectangle', pixelations);
  const before = pixelRegions(f.stage, pixelations);
  expect(before.map((canvas) => [canvas.width, canvas.height])).toEqual([
    [200, 150],
    [200, 150],
    [200, 150],
  ]);
  const frames = controlFrames();
  const created = vi.spyOn(document, 'createElement');
  drawGesture(f, frames);
  expect(f.saved()).toHaveLength(4);
  expect(created.mock.calls.filter(([tag]) => String(tag) === 'canvas')).toEqual([]);
  expectSameRegions(pixelRegions(f.stage, pixelations), before);
});

test('a pixelate draft rebuilds only its own region per frame and releases the regions it replaces', () => {
  const f = mountCanvas('pixelate', pixelations);
  const before = pixelRegions(f.stage, pixelations);
  const frames = controlFrames();
  const created = vi.spyOn(document, 'createElement');
  const canvases = () =>
    created.mock.results
      .map((result) => result.value as HTMLElement)
      .filter((element): element is HTMLCanvasElement => element instanceof HTMLCanvasElement);
  drawGesture(f, frames);
  // The initial draft and four rendered frames each build one sample and one output canvas.
  // Committing reuses the last region.
  expect(canvases()).toHaveLength(5 * 2);
  const committed = f.saved()[3];
  expect(committed.kind).toBe('pixelate');
  const region = pixelRegions(f.stage, [committed])[0];
  expect(region.width * region.height).toBeGreaterThan(0);
  // Every superseded draft region is released; the existing regions were never rebuilt.
  const live = canvases().filter((canvas) => canvas.width || canvas.height);
  expect(live).toHaveLength(1);
  expect(live[0]).toBe(region);
  expectSameRegions(pixelRegions(f.stage, pixelations), before);
  expect(before.every((canvas) => canvas.width === 200 && canvas.height === 150)).toBe(true);
});

function transformedNodes(stage: Konva.Stage) {
  return stage.find('Transformer').flatMap((node) => (node as Konva.Transformer).nodes());
}

test('the select tool attaches no transformer while nothing is selected', () => {
  // The onboarding Annotate step mounts this same canvas with the select tool and no selection.
  const f = mountCanvas('select', [existingRectangle]);
  expect(f.stage.find('Transformer')).toHaveLength(1);
  expect(transformedNodes(f.stage)).toEqual([]);
  vi.spyOn(f.stage, 'getIntersection').mockReturnValue(
    f.stage.findOne(`#${existingRectangle.id}`) as Konva.Shape,
  );
  f.pointer('pointerdown', 240, 240);
  f.pointer('pointerup', 240, 240);
  expect(f.selected()).toBe(existingRectangle.id);
  expect(transformedNodes(f.stage).map((node) => node.id())).toEqual([existingRectangle.id]);
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(f.selected()).toBeNull();
  expect(transformedNodes(f.stage)).toEqual([]);
});

function viewportState(canvas: HTMLElement) {
  return { ...viewportOf(canvas), scale: Number(canvas.dataset.imageScale) };
}

test('actual size during a pending pan frame keeps 100% and later movement pans from it', () => {
  const f = mountCanvas('select');
  const frames = controlFrames();
  expect(viewportState(f.canvas).scale).not.toBe(1);
  f.pointer('pointerdown', 600, 400);
  f.pointer('pointermove', 620, 410);
  act(() => dispatchCanvasCommand(f.stage, 'actual-size'));
  const actual = viewportState(f.canvas);
  expect(actual.scale).toBe(1);
  frames.run();
  expect(viewportState(f.canvas)).toEqual(actual);
  f.pointer('pointermove', 650, 430);
  frames.run();
  expect(viewportState(f.canvas)).toEqual({ x: actual.x + 30, y: actual.y + 20, scale: 1 });
  f.pointer('pointerup', 650, 430);
  expect(frames.pending()).toEqual([]);
});

test('zooming in during a pending pan frame zooms the panned view', () => {
  const f = mountCanvas('select');
  const frames = controlFrames();
  const start = viewportState(f.canvas);
  f.pointer('pointerdown', 600, 400);
  f.pointer('pointermove', 620, 410);
  act(() => dispatchCanvasCommand(f.stage, 'zoom-in'));
  frames.run();
  const expected = zoomAt({ ...start, x: start.x + 20, y: start.y + 10 }, { x: 450, y: 300 }, 1.1);
  const actual = viewportState(f.canvas);
  expect(actual.scale).toBeCloseTo(expected.scale);
  expect(actual.x).toBeCloseTo(expected.x);
  expect(actual.y).toBeCloseTo(expected.y);
});

test('a ctrl-wheel zoom queued before a pan move in the same frame is kept', () => {
  const f = mountCanvas('select');
  const frames = controlFrames();
  const start = viewportState(f.canvas);
  f.pointer('pointerdown', 600, 400);
  act(() => {
    f.stage.content.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: -10,
        clientX: 100,
        clientY: 150,
      }),
    );
  });
  f.pointer('pointermove', 620, 410);
  frames.run();
  const zoomed = zoomAt(start, { x: 100, y: 150 }, Math.exp(0.1));
  const actual = viewportState(f.canvas);
  expect(actual.scale).toBeCloseTo(zoomed.scale);
  expect(actual.x).toBeCloseTo(zoomed.x + 20);
  expect(actual.y).toBeCloseTo(zoomed.y + 10);
  f.pointer('pointerup', 620, 410);
  expect(viewportState(f.canvas)).toEqual(actual);
});

test('a search reveal queued before a pan frame centres the match in the stage', () => {
  const frames = controlFrames();
  const f = mountCanvas('select', [{ ...existingRectangle, x: 1800 }], existingRectangle.id);
  expect(frames.pending()).not.toEqual([]);
  f.pointer('pointerdown', 600, 400);
  f.pointer('pointermove', 900, 550);
  frames.run();
  f.pointer('pointerup', 900, 550);
  const rect = (f.stage.findOne(`#${existingRectangle.id}`) as Konva.Shape).getClientRect();
  expect(rect.x + rect.width / 2).toBeCloseTo(f.stage.width() / 2);
  expect(rect.y + rect.height / 2).toBeCloseTo(f.stage.height() / 2);
});

test('a newly drawn mask stays above a surviving annotation with a larger layer index', () => {
  const f = mountCanvas('blur', [{ ...existingRectangle, zIndex: 9 }]);
  f.pointer('pointerdown', 200, 200);
  f.pointer('pointermove', 270, 230);
  f.pointer('pointerup', 270, 230);
  expect(f.saved()[1].zIndex).toBe(10);
});

test.each([
  [[{ ...existingRectangle, zIndex: 3 }], 1],
  [[{ ...existingRectangle, kind: 'step' as const, zIndex: 3 }], 2],
  [[{ ...existingRectangle, kind: 'step' as const, stepNumber: 4, zIndex: 3 }], 5],
])('new step numbers follow existing steps independently of other marks (%s)', (annotations, next) => {
  const f = mountCanvas('step', annotations);
  f.pointer('pointerdown', 200, 200);
  f.pointer('pointerup', 200, 200);
  expect(f.saved().at(-1)?.stepNumber).toBe(next);
});

test('crop shortcuts preserve Enter activation on buttons and modal controls', () => {
  const f = mountCanvas('crop');
  f.pointer('pointerdown', 200, 200);
  f.pointer('pointermove', 270, 230);
  f.pointer('pointerup', 270, 230);
  const cancel = screen.getByRole('button', { name: 'Cancel crop' });
  expect(fireEvent.keyDown(cancel, { key: 'Enter' })).toBe(true);
  expect(f.saved()).toEqual([]);
  render(
    <div role="dialog">
      <button>Dialog action</button>
    </div>,
  );
  expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Dialog action' }), { key: 'Enter' })).toBe(
    true,
  );
  fireEvent.click(cancel);
  expect(f.saved()).toEqual([]);
});

test('Space preserves native button activation while a canvas is mounted', () => {
  mountCanvas();
  render(<button>Toolbar action</button>);
  expect(
    fireEvent.keyDown(screen.getByRole('button', { name: 'Toolbar action' }), { key: ' ', code: 'Space' }),
  ).toBe(true);
});

test('selection handles attach when the selected image finishes decoding', () => {
  const f = mountCanvas('select', [existingRectangle], undefined, existingRectangle.id);
  expect(transformedNodes(f.stage).map((node) => node.id())).toEqual([existingRectangle.id]);
});

test('dragging a full-image crop snaps the mutable outline back to its clamped bounds', () => {
  const f = mountCanvas('crop');
  fireEvent.click(screen.getByRole('button', { name: 'Reset to full image' }));
  const node = f.stage.findOne('#crop-preview')!;
  act(() => {
    node.position({ x: 50, y: 30 });
    node.fire('dragend', { target: node });
  });
  expect(node.position()).toEqual({ x: 0, y: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Apply crop' }));
  expect(f.saved()[0]).toMatchObject({ x: 0, y: 0, width: 900, height: 600 });
});

test('Escape still cancels a crop from a crop button and leaves modal Escape alone', () => {
  const f = mountCanvas('crop');
  f.pointer('pointerdown', 200, 200);
  f.pointer('pointermove', 270, 230);
  f.pointer('pointerup', 270, 230);
  render(
    <div role="dialog">
      <button>Dismiss dialog</button>
    </div>,
  );
  expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Dismiss dialog' }), { key: 'Escape' })).toBe(
    true,
  );
  const cancel = screen.getByRole('button', { name: 'Cancel crop' });
  fireEvent.keyDown(cancel, { key: 'Escape' });
  expect(screen.queryByRole('button', { name: 'Apply crop' })).not.toBeInTheDocument();
  expect(f.saved()).toEqual([]);
});
