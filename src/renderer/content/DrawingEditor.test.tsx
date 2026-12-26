import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ExcalidrawProps } from '@excalidraw/excalidraw/types';

const engine = vi.hoisted(() => ({ props: null as ExcalidrawProps | null, serialize: vi.fn() }));
vi.mock('@excalidraw/excalidraw', () => ({
  Excalidraw: (props: ExcalidrawProps) => {
    engine.props = props;
    return null;
  },
  getSceneVersion: (elements: Array<{ version: number }>) =>
    elements.reduce((sum, item) => sum + item.version, 0),
  serializeAsJSON: engine.serialize,
}));
import { DrawingEditor } from './DrawingEditor';
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('theme changes stay display-only and edits retain source background and shape colors', () => {
  const onChange = vi.fn();
  const elements = [{ type: 'ellipse', version: 1, strokeColor: '#123456', backgroundColor: '#fedcba' }];
  const source = JSON.stringify({ elements, appState: { viewBackgroundColor: '#f0e0d0' } });
  const { rerender } = render(<DrawingEditor source={source} theme="dark" onChange={onChange} />);
  expect(engine.props?.initialData).toMatchObject({
    elements,
    appState: { viewBackgroundColor: 'transparent' },
  });
  const appState = {
    activeTool: { type: 'selection' },
    currentItemRoundness: 'sharp',
    viewBackgroundColor: 'transparent',
  };
  const emit = (scene: typeof elements) =>
    act(() =>
      engine.props?.onChange?.(
        scene as unknown as Parameters<NonNullable<ExcalidrawProps['onChange']>>[0],
        appState as Parameters<NonNullable<ExcalidrawProps['onChange']>>[1],
        {},
      ),
    );
  emit(elements);
  rerender(<DrawingEditor source={source} theme="light" onChange={onChange} />);
  emit(elements);
  expect(onChange).not.toHaveBeenCalled();
  expect(engine.serialize).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByTestId('drawing-editor-canvas'), { key: 'ArrowRight' });
  const edited = [{ ...elements[0], version: 2 }];
  engine.serialize.mockReturnValue('saved edit');
  emit(edited);
  expect(engine.serialize).toHaveBeenCalledWith(
    edited,
    expect.objectContaining({ viewBackgroundColor: '#f0e0d0' }),
    {},
    'local',
  );
  expect(onChange).toHaveBeenCalledWith('saved edit');
  rerender(<DrawingEditor source="saved edit" theme="dark" onChange={onChange} />);
  emit(edited);
  expect(onChange).toHaveBeenCalledTimes(1);
});

test('the group hint names only this platform’s shortcut', () => {
  // jsdom reports no macOS platform, so the hint uses Ctrl like Windows and Linux.
  render(
    <DrawingEditor source={JSON.stringify({ elements: [], appState: {} })} theme="dark" onChange={vi.fn()} />,
  );
  const hint = screen.getByText('Group: Ctrl + G');
  expect(hint).toHaveAttribute('title', 'Select shapes and press Ctrl + G to group');
  expect(hint.textContent).not.toContain('⌘');
});

test('drawing tools wait for the engine and the first enabled click reaches it', () => {
  render(
    <DrawingEditor source={JSON.stringify({ elements: [], appState: {} })} theme="dark" onChange={vi.fn()} />,
  );
  const rectangle = screen.getByRole('button', { name: 'Rectangle' });
  expect(rectangle).toBeDisabled();
  const api = { updateScene: vi.fn(), setActiveTool: vi.fn() };
  fireEvent.click(rectangle);
  expect(api.setActiveTool).not.toHaveBeenCalled();
  act(() => {
    const receiveApi = engine.props?.excalidrawAPI;
    if (typeof receiveApi !== 'function') throw new Error('Missing drawing engine callback');
    receiveApi(api as unknown as Parameters<typeof receiveApi>[0]);
  });
  expect(rectangle).toBeEnabled();
  fireEvent.click(rectangle);
  expect(api.setActiveTool).toHaveBeenCalledExactlyOnceWith({ type: 'rectangle' });
  act(() =>
    engine.props?.onChange?.(
      [],
      { activeTool: { type: 'rectangle' }, currentItemRoundness: 'sharp' } as Parameters<
        NonNullable<ExcalidrawProps['onChange']>
      >[1],
      {},
    ),
  );
  expect(rectangle).toHaveAttribute('aria-pressed', 'true');
  const rounded = screen.getByRole('button', { name: 'Rounded rectangle' });
  expect(rounded).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(rounded);
  act(() =>
    engine.props?.onChange?.(
      [],
      { activeTool: { type: 'rectangle' }, currentItemRoundness: 'round' } as Parameters<
        NonNullable<ExcalidrawProps['onChange']>
      >[1],
      {},
    ),
  );
  expect(rounded).toHaveAttribute('aria-pressed', 'true');
  expect(rectangle).toHaveAttribute('aria-pressed', 'false');
});

test('a corrupt drawing keeps its title and inspector restore action available', () => {
  const onShowInspector = vi.fn();
  render(
    <DrawingEditor
      source="{corrupt"
      theme="dark"
      title="Diagram"
      onChange={vi.fn()}
      showInspector
      onShowInspector={onShowInspector}
    />,
  );

  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.getByTitle('Diagram')).toHaveTextContent('Diagram');
  const restore = screen.getByRole('button', { name: 'Expand inspector' });
  restore.focus();
  expect(restore).toHaveFocus();
  fireEvent.click(restore);
  expect(onShowInspector).toHaveBeenCalledExactlyOnceWith(restore);
});

test('Line has a distinct line icon', () => {
  render(
    <DrawingEditor source={JSON.stringify({ elements: [], appState: {} })} theme="dark" onChange={vi.fn()} />,
  );
  expect(screen.getByRole('button', { name: 'Line' }).querySelector('.lucide-minus')).not.toBeNull();
});

test('element hyperlinks never reach saved drawing source and later edits still save', () => {
  const onChange = vi.fn();
  const elements = [{ type: 'rectangle', version: 1, link: null }];
  render(
    <DrawingEditor source={JSON.stringify({ elements, appState: {} })} theme="dark" onChange={onChange} />,
  );
  const appState = { activeTool: { type: 'selection' }, currentItemRoundness: 'sharp' };
  const emit = (scene: Array<{ type: string; version: number; link: string | null }>) =>
    act(() =>
      engine.props?.onChange?.(
        scene as unknown as Parameters<NonNullable<ExcalidrawProps['onChange']>>[0],
        appState as Parameters<NonNullable<ExcalidrawProps['onChange']>>[1],
        {},
      ),
    );
  emit(elements);
  fireEvent.keyDown(screen.getByTestId('drawing-editor-canvas'), { key: 'k', metaKey: true });
  engine.serialize.mockImplementation((scene) => JSON.stringify(scene));
  emit([{ ...elements[0], version: 2, link: 'https://example.com' }]);
  expect(JSON.parse(onChange.mock.lastCall![0])[0].link).toBeNull();
  emit([{ ...elements[0], version: 3, link: 'https://example.com' }]);
  expect(onChange).toHaveBeenCalledTimes(2);
  expect(JSON.parse(onChange.mock.lastCall![0])[0].link).toBeNull();
});
