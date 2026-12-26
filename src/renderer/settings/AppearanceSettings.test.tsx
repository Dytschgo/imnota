import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { savedBackgrounds, saveBackground } from './background-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_IMAGE_MAX_BYTES, DEFAULT_APPEARANCE } from '../../shared/preferences';
import { AppearanceSettings } from './AppearanceSettings';
vi.mock('./background-library', () => ({
  savedBackgrounds: vi.fn(async () => []),
  saveBackground: vi.fn(async () => {}),
  removeBackground: vi.fn(async () => {}),
}));

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void; reject(reason?: unknown): void };

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  return { promise: new Promise<T>((next, fail) => ((resolve = next), (reject = fail))), resolve, reject };
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | null = null;
  onload: ((event: ProgressEvent<FileReader>) => void) | null = null;
  onerror: ((event: ProgressEvent<FileReader>) => void) | null = null;

  readAsDataURL() {
    MockFileReader.instances.push(this);
  }

  complete(value: string) {
    this.result = value;
    this.onload?.({} as ProgressEvent<FileReader>);
  }
}

const imageDecodes: Array<Deferred<void>> = [];

class MockImage {
  decoding = 'async';
  naturalWidth = 1280;
  naturalHeight = 720;
  src = '';

  decode() {
    const next = deferred<void>();
    imageDecodes.push(next);
    return next.promise;
  }
}

function renderSettings(onChange = vi.fn(), backgroundImage = '') {
  return render(
    <AppearanceSettings value={{ ...DEFAULT_APPEARANCE, backgroundImage }} onChange={onChange} />,
  );
}

function upload(file: File) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  vi.stubGlobal('FileReader', MockFileReader);
  vi.stubGlobal('Image', MockImage);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AA==');
});

afterEach(() => {
  cleanup();
  MockFileReader.instances = [];
  imageDecodes.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AppearanceSettings backdrop upload ownership', () => {
  it('keeps opacity enabled during a save and commits the adjustment made while saving', async () => {
    const saves = [deferred<void>(), deferred<void>()];
    const onChange = vi.fn(async () => undefined);
    function Settings() {
      const [value, setValue] = useState({
        ...DEFAULT_APPEARANCE,
        glassLevel: 'balanced' as const,
        backgroundImage: 'preset:mist-light',
      });
      const [saving, setSaving] = useState(false);
      return (
        <AppearanceSettings
          value={value}
          disabled={saving}
          onChange={async (next) => {
            const index = onChange.mock.calls.length;
            onChange();
            setSaving(true);
            await saves[index].promise;
            setValue(next as typeof value);
            setSaving(false);
          }}
        />
      );
    }
    render(<Settings />);
    const slider = screen.getByRole('slider', { name: /Background opacity/ });
    slider.focus();
    fireEvent.change(slider, { target: { value: '0.4' } });
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(slider).toBeEnabled();
    expect(slider).toHaveFocus();
    fireEvent.change(slider, { target: { value: '0.22' } });
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    await act(async () => saves[0].resolve());
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    await act(async () => saves[1].resolve());
    expect(slider).toHaveValue('0.22');
    expect(slider).toHaveFocus();
  });

  it.each(['theme', 'accent', 'glass'] as const)(
    'preserves an upload while changing %s during library storage',
    async (control) => {
      const stored = deferred<void>();
      vi.mocked(saveBackground).mockImplementationOnce(() => stored.promise);
      const image = 'data:image/jpeg;base64,AA==';
      const onChange = vi.fn();
      let value = { ...DEFAULT_APPEARANCE };
      const view = render(<AppearanceSettings value={value} onChange={onChange} />);
      upload(new File(['image'], 'upload.png', { type: 'image/png' }));
      await act(async () => MockFileReader.instances[0].complete('data:image/png;base64,AA=='));
      await act(async () => imageDecodes[0].resolve());
      expect(saveBackground).toHaveBeenCalledWith('upload.png', image);
      fireEvent.click(
        screen.getByRole(control === 'glass' ? 'checkbox' : 'radio', {
          name: control === 'theme' ? 'Dark' : control === 'accent' ? 'Amber' : /Glass surfaces/,
        }),
      );
      await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
      value = onChange.mock.calls[0][0];
      view.rerender(<AppearanceSettings value={value} onChange={onChange} />);
      vi.mocked(savedBackgrounds).mockResolvedValueOnce([
        { id: 'uploaded', name: 'upload.png', dataUrl: image, addedAt: 1 },
      ]);
      await act(async () => stored.resolve());
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(onChange.mock.calls[1][0]).toMatchObject({
        ...value,
        backgroundImage: image,
        glassLevel: 'balanced',
      });
      expect(
        within(screen.getByRole('group', { name: 'Uploaded backdrops' })).getByRole('button', {
          name: 'upload.png',
        }),
      ).toBeInTheDocument();
    },
  );

  it('applies a completed upload after an unrelated appearance save finishes', async () => {
    const saving = deferred<void>();
    const image = 'data:image/jpeg;base64,AA==';
    const changes: Array<typeof DEFAULT_APPEARANCE> = [];
    function Settings() {
      const [value, setValue] = useState({ ...DEFAULT_APPEARANCE });
      const [disabled, setDisabled] = useState(false);
      return (
        <AppearanceSettings
          value={value}
          disabled={disabled}
          onChange={async (next) => {
            changes.push(next);
            setDisabled(true);
            if (changes.length === 1) await saving.promise;
            setValue(next);
            setDisabled(false);
          }}
        />
      );
    }
    render(<Settings />);
    upload(new File(['image'], 'upload.png', { type: 'image/png' }));
    await act(async () => MockFileReader.instances[0].complete('data:image/png;base64,AA=='));
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    await act(async () => imageDecodes[0].resolve());
    expect(changes).toHaveLength(1);
    await act(async () => saving.resolve());
    expect(changes).toHaveLength(2);
    expect(changes[1]).toMatchObject({ mode: 'dark', backgroundImage: image });
  });

  it('shows the opacity slider only while glass shows a backdrop, and ignores stored desktop glass', () => {
    const value = {
      ...DEFAULT_APPEARANCE,
      glassLevel: 'balanced' as const,
      desktopGlass: true,
      backgroundImage: 'preset:mist-light',
    };
    const { rerender } = render(<AppearanceSettings value={value} onChange={vi.fn()} />);
    expect(screen.getByRole('slider', { name: /Background opacity/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Desktop glass/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'No image' })).not.toBeInTheDocument();

    rerender(<AppearanceSettings value={{ ...value, glassLevel: 'off' }} onChange={vi.fn()} />);
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    rerender(<AppearanceSettings value={{ ...value, backgroundImage: '' }} onChange={vi.fn()} />);
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  });

  it('keeps the opacity slider responsive and saves only the final value', async () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn(async () => undefined);
      render(
        <AppearanceSettings
          value={{ ...DEFAULT_APPEARANCE, glassLevel: 'balanced', backgroundImage: 'preset:mist-light' }}
          onChange={onChange}
        />,
      );
      const slider = screen.getByRole('slider', { name: /Background opacity/ });
      for (const next of ['0.4', '0.3', '0.22']) fireEvent.change(slider, { target: { value: next } });
      expect(slider).toHaveValue('0.22');
      expect(slider).toBeEnabled();
      expect(document.documentElement.style.getPropertyValue('--imnota-background-opacity')).toBe('0.22');
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.pointerUp(slider);
      await act(async () => undefined);
      expect(onChange).toHaveBeenCalledOnce();
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ backgroundOpacity: 0.22 }));
      await act(async () => vi.advanceTimersByTime(500));
      expect(onChange).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('turns glass on when a backdrop is chosen while glass is off', async () => {
    const onChange = vi.fn();
    render(<AppearanceSettings value={DEFAULT_APPEARANCE} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mist light' }));
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ backgroundImage: 'preset:mist-light', glassLevel: 'balanced' }),
      ),
    );
  });

  it('keeps the selected character and offers generic artwork as explicit choices', async () => {
    const onChange = vi.fn();
    renderSettings(onChange, 'preset:emerald');
    const characters = screen.getByRole('group', { name: 'Characters backdrops' });
    const generic = screen.getByRole('group', { name: 'Generic backdrops' });
    expect(within(characters).getAllByRole('button')).toHaveLength(4);
    expect(within(characters).getByRole('button', { name: 'Emerald' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(generic).getAllByRole('button')).toHaveLength(4);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(generic).getByRole('button', { name: 'Mist light' }));
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ backgroundImage: 'preset:mist-light' }),
      ),
    );
  });

  it('does not let a delayed FileReader completion overwrite a later bundled preset', async () => {
    const onChange = vi.fn();
    renderSettings(onChange);
    upload(new File(['image'], 'upload.png', { type: 'image/png' }));

    fireEvent.click(screen.getByTestId('backdrop-preset-emerald'));
    await act(async () => {
      MockFileReader.instances[0].complete('data:image/png;base64,AA==');
      await Promise.resolve();
    });

    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ backgroundImage: 'preset:emerald' }));
    expect(imageDecodes).toHaveLength(0);
  });

  it('does not let a delayed upload restore a removed backdrop', async () => {
    const onChange = vi.fn();
    renderSettings(onChange, 'preset:graphite');
    upload(new File(['image'], 'upload.png', { type: 'image/png' }));

    await act(async () => {
      MockFileReader.instances[0].complete('data:image/png;base64,AA==');
      await Promise.resolve();
    });
    fireEvent.click(screen.getByTestId('backdrop-remove'));
    await act(async () => {
      imageDecodes[0].resolve();
      await Promise.resolve();
    });

    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ backgroundImage: '' }));
  });

  it('reports a decode failure without saving a backdrop', async () => {
    const onChange = vi.fn();
    renderSettings(onChange);
    upload(new File(['image'], 'broken.png', { type: 'image/png' }));

    await act(async () => {
      MockFileReader.instances[0].complete('data:image/png;base64,AA==');
      await Promise.resolve();
      imageDecodes[0].reject(new Error('decode failed'));
      await Promise.resolve();
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('could not be normalized');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('accepts a file exactly at the 5.5 MB allowance', () => {
    renderSettings();
    upload(new File([new Uint8Array(BACKGROUND_IMAGE_MAX_BYTES)], 'limit.png', { type: 'image/png' }));
    expect(MockFileReader.instances).toHaveLength(1);
  });
});
