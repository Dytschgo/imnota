import { renderEditingProject } from './__tests__/app-fixtures';
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ImnotaBridge } from '../shared/types';

describe('feedback controls', () => {
  it('shows prompt-open failures once in the sharing dialog without an App error toast', async () => {
    const loadScreenshotContent = vi.fn<ImnotaBridge['loadScreenshotContent']>(async () => ({
      image: { filename: 'screen.png', dataUrl: '', width: 100, height: 100 },
      annotations: [],
      description: 'Original note',
      contentRevision: 'a'.repeat(64),
    }));
    await renderEditingProject({ loadScreenshotContent });
    loadScreenshotContent.mockRejectedValue(new Error('IPC rejected D:/private/screenshot.png'));
    const trigger = screen.getByTestId('share-prompt-bundles');
    expect(trigger).toHaveAccessibleName('Bundles');
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(trigger);
    // The eager loading shell is replaced when the dialog chunk resolves. Observe
    // the error from the document, then assert its owner in the current dialog.
    const alert = await screen.findByRole('alert');
    const dialog = screen.getByRole('dialog', { name: 'Share bundles' });
    expect(within(dialog).getByRole('alert')).toBe(alert);
    expect(alert).toHaveTextContent('Rebuild bundles');
    expect(screen.queryByTestId('error-toast')).not.toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Rebuild bundles' })).toBeEnabled();
  });

  it('keeps prompt shortcut failures in the App toast when the sharing dialog is closed', async () => {
    const loadScreenshotContent = vi.fn<ImnotaBridge['loadScreenshotContent']>(async () => ({
      image: { filename: 'screen.png', dataUrl: '', width: 100, height: 100 },
      annotations: [],
      description: 'Original note',
      contentRevision: 'a'.repeat(64),
    }));
    await renderEditingProject({ loadScreenshotContent });
    loadScreenshotContent.mockRejectedValue(new Error('IPC rejected D:/private/screenshot.png'));
    fireEvent.keyDown(window, { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true });
    expect(await screen.findByTestId('error-toast')).toHaveTextContent('Rebuild bundles');
    expect(screen.queryByRole('dialog', { name: 'Share bundles' })).not.toBeInTheDocument();
  });
});
