import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Annotation, ScreenshotRecord } from '../../shared/types';
import { ScreenshotInspector } from './ScreenshotInspector';

afterEach(cleanup);

const shot: ScreenshotRecord = {
  collectionId: '001-collection',
  id: 'shot',
  originalFilename: 'shot.png',
  storedFilename: 'shot.png',
  title: 'Shot',
  description: '',
  position: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  priority: 'medium',
  annotationFile: 'shot.annotations.json',
  descriptionFile: 'shot.md',
  originalWidth: 100,
  originalHeight: 100,
  includeInExport: true,
};

function baseProps() {
  return {
    selectedAnnotation: null,
    onUpdateShot: vi.fn(),
    onDescriptionChange: vi.fn(),
    onUndoDescription: vi.fn(),
    canUndoDescription: false,
    onChangeAnnotation: vi.fn(),
    onDeleteAnnotation: vi.fn(),
    onDuplicate: vi.fn(),
  };
}

function renderInspector(selectedAnnotation: Annotation | null, onDeleteAnnotation = vi.fn()) {
  render(
    <ScreenshotInspector
      {...baseProps()}
      onDeleteAnnotation={onDeleteAnnotation}
      shot={shot}
      selectedAnnotation={selectedAnnotation}
    />,
  );
  return onDeleteAnnotation;
}

it('deletes the selected annotation with the mouse, including retired kinds', () => {
  // Callouts can no longer be created but older projects still contain them.
  const onDelete = renderInspector({
    id: 'a',
    kind: 'callout',
    x: 1,
    y: 2,
    width: 30,
    height: 20,
    zIndex: 0,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Delete annotation' }));
  expect(onDelete).toHaveBeenCalledOnce();
});

it('groups Duplicate under Actions rather than an Export region', () => {
  renderInspector(null);
  expect(
    within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', {
      name: 'Duplicate screenshot',
    }),
  ).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Export' })).not.toBeInTheDocument();
});

it('offers deletion only while an annotation is selected', () => {
  renderInspector(null);
  expect(screen.queryByRole('button', { name: 'Delete annotation' })).not.toBeInTheDocument();
});

it('edits and removes recorded source info, and explains when it is off', () => {
  const onUpdateShot = vi.fn();
  const source = {
    via: 'capture' as const,
    capturedAt: '2026-10-10T10:15:00.000Z',
    app: 'Visual Studio Code',
    windowTitle: 'C:\\Users\\Dylan\\App.tsx - Visual Studio Code',
  };
  const props = { ...baseProps(), onUpdateShot };
  const { rerender } = render(
    <ScreenshotInspector {...props} shot={{ ...shot, source }} sourceContextEnabled />,
  );
  expect(screen.getByLabelText('Window title')).toHaveValue('C:\\Users\\Dylan\\App.tsx - Visual Studio Code');
  expect(screen.getByText(/Written into exported Markdown/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://shop.example' } });
  fireEvent.blur(screen.getByLabelText('URL'));
  expect(onUpdateShot).toHaveBeenLastCalledWith({ source: { ...source, url: 'https://shop.example/' } });
  fireEvent.change(screen.getByLabelText('App'), { target: { value: '' } });
  fireEvent.blur(screen.getByLabelText('App'));
  expect(onUpdateShot).toHaveBeenLastCalledWith({
    source: { via: 'capture', capturedAt: source.capturedAt, windowTitle: source.windowTitle },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Remove source info' }));
  expect(onUpdateShot).toHaveBeenLastCalledWith({ source: undefined });

  rerender(<ScreenshotInspector {...props} shot={{ ...shot, source }} sourceContextEnabled={false} />);
  expect(screen.getByText(/Not exported while source info is off/)).toBeInTheDocument();
  // Off is the default.
  rerender(<ScreenshotInspector {...props} shot={shot} />);
  expect(screen.getByText(/Source info is off/)).toBeInTheDocument();
  expect(screen.queryByLabelText('Window title')).not.toBeInTheDocument();
});

function numericInspector(kind: Annotation['kind']) {
  const onChange = vi.fn();
  const original: Annotation = {
    id: 'numeric',
    kind,
    x: 1,
    y: 2,
    zIndex: 0,
    fontSize: 24,
    blurIntensity: 14,
    opacity: 0.5,
    strokeWidth: 4,
    stepNumber: 2,
  };
  function Harness() {
    const [annotation, setAnnotation] = useState(original);
    return (
      <>
        <button onClick={() => setAnnotation(original)}>Undo</button>
        <ScreenshotInspector
          {...baseProps()}
          shot={shot}
          selectedAnnotation={annotation}
          onChangeAnnotation={(patch) => {
            onChange(patch);
            setAnnotation((previous) => ({ ...previous, ...patch }));
          }}
        />
      </>
    );
  }
  render(<Harness />);
  return onChange;
}

it.each([
  ['text', 'Font size', 'fontSize', '24', 24, '2'],
  ['pixelate', 'Pixel block size', 'blurIntensity', '20', 20, '2'],
] as const)(
  'buffers multi-digit %s input until blur or Enter and tracks Undo',
  (kind, label, property, text, number, prefix) => {
    const onChange = numericInspector(kind);
    const field = screen.getByLabelText(label);
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: prefix } });
    expect(field).toHaveValue(Number(prefix));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: text } });
    fireEvent.keyDown(field, { key: 'Enter' });
    if (property === 'fontSize') expect(onChange).not.toHaveBeenCalled();
    else expect(onChange).toHaveBeenLastCalledWith({ [property]: number });
    fireEvent.change(field, { target: { value: '32' } });
    fireEvent.blur(field);
    expect(onChange).toHaveBeenLastCalledWith({ [property]: 32 });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(field).toHaveValue(property === 'fontSize' ? 24 : 14);
    fireEvent.change(field, { target: { value: '' } });
    expect(field).toHaveValue(null);
    fireEvent.blur(field);
    expect(field).toHaveValue(property === 'fontSize' ? 24 : 14);
  },
);

it.each([
  ['rectangle', 'Opacity', 'opacity', '5', 1],
  ['rectangle', 'Stroke width', 'strokeWidth', '-1', 1],
  ['step', 'Step number', 'stepNumber', '1.5', 2],
  ['step', 'Step number', 'stepNumber', '1e30', 2],
] as const)(
  'commits valid %s numeric values and lets Undo restore them',
  (kind, label, property, input, expected) => {
    const onChange = numericInspector(kind);
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value: input } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(field);
    expect(field).toHaveValue(expected);
    for (const [patch] of onChange.mock.calls) expect(patch[property]).toBe(expected);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(field).toHaveValue(property === 'opacity' ? 0.5 : property === 'strokeWidth' ? 4 : 2);
  },
);

it('saves source fields while typing, before the field loses focus', () => {
  const source = { via: 'import' as const, capturedAt: '2026-10-10T10:15:00.000Z' };
  const onUpdateShot = vi.fn();
  const props = { ...baseProps(), onUpdateShot };
  const { rerender } = render(<ScreenshotInspector {...props} shot={{ ...shot, source }} />);
  const app = screen.getByLabelText('App');
  fireEvent.change(app, { target: { value: 'Visual ' } });
  expect(onUpdateShot).toHaveBeenLastCalledWith({ source: { ...source, app: 'Visual' } });
  rerender(<ScreenshotInspector {...props} shot={{ ...shot, source: { ...source, app: 'Visual' } }} />);
  expect(app).toHaveValue('Visual ');
  fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://example.com/source' } });
  expect(onUpdateShot).toHaveBeenLastCalledWith({
    source: { ...source, app: 'Visual', url: 'https://example.com/source' },
  });
  // A value changed elsewhere, such as by undo, replaces the draft.
  rerender(<ScreenshotInspector {...props} shot={{ ...shot, source: { ...source, app: 'Slack' } }} />);
  expect(app).toHaveValue('Slack');
});

it('preserves unfinished source fields through autosave rerenders and tidies them on blur', () => {
  const source = { via: 'capture' as const, capturedAt: '2026-10-10T10:15:00.000Z', app: 'Visual' };
  const onUpdateShot = vi.fn();
  const props = { ...baseProps(), onUpdateShot };
  const { rerender } = render(<ScreenshotInspector {...props} shot={{ ...shot, source }} />);
  const app = screen.getByLabelText('App');
  fireEvent.focus(app);
  fireEvent.change(app, { target: { value: 'Visual ' } });
  rerender(<ScreenshotInspector {...props} shot={{ ...shot, source: { ...source } }} />);
  expect(app).toHaveValue('Visual ');
  expect(onUpdateShot).not.toHaveBeenCalled();
  fireEvent.change(app, { target: { value: 'Visual Studio' } });
  fireEvent.blur(app);
  expect(onUpdateShot).toHaveBeenLastCalledWith({ source: { ...source, app: 'Visual Studio' } });
  onUpdateShot.mockClear();
  const url = screen.getByLabelText('URL');
  fireEvent.change(url, { target: { value: 'https' } });
  rerender(<ScreenshotInspector {...props} shot={{ ...shot, source: { ...source } }} />);
  expect(url).toHaveValue('https');
  fireEvent.blur(url);
  expect(onUpdateShot).not.toHaveBeenCalled();
  expect(url).toHaveValue('https');
  expect(url).toHaveAttribute('aria-invalid', 'true');
  fireEvent.change(url, { target: { value: 'https://example.com' } });
  fireEvent.keyDown(url, { key: 'Enter' });
  expect(onUpdateShot).toHaveBeenLastCalledWith({ source: { ...source, url: 'https://example.com/' } });
});

it.each([
  ['text', 'Font size', '2', 8, '999', 200],
  ['pixelate', 'Pixel block size', '2', 4, '999', 100],
] as const)(
  'normalizes %s limits on commit, preserves empty drafts, and restores Undo',
  (kind, label, below, minimum, above, maximum) => {
    numericInspector(kind);
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value: below } });
    expect(field).toHaveValue(Number(below));
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveValue(minimum);
    fireEvent.change(field, { target: { value: above } });
    expect(field).toHaveValue(Number(above));
    fireEvent.blur(field);
    expect(field).toHaveValue(maximum);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(field).toHaveValue(kind === 'text' ? 24 : 14);
    fireEvent.change(field, { target: { value: '' } });
    expect(field).toHaveValue(null);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveValue(kind === 'text' ? 24 : 14);
  },
);
