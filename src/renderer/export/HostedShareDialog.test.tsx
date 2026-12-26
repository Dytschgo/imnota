import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImnotaBridge } from '../../shared/types';
import type { HostedShareRecord } from '../../shared/workflow-bridge';
import { HostedShareDialog } from './HostedShareDialog';
import { useAppStore } from '../store';

const active: HostedShareRecord = {
  id: 'active-share',
  url: 'https://app.imnota.xyz/s/activeabcdefghijklmnopq',
  title: 'Active prompt',
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2099-01-31T00:00:00.000Z',
  byteSize: 128,
};
const expired: HostedShareRecord = {
  ...active,
  id: 'expired-share',
  url: 'https://app.imnota.xyz/s/expiredabcdefghijklmnop',
  title: 'Expired prompt',
  expiresAt: '2020-01-31T00:00:00.000Z',
};
const revoked: HostedShareRecord = {
  ...active,
  id: 'revoked-share',
  url: 'https://app.imnota.xyz/s/revokedabcdefghijklmnop',
  title: 'Revoked prompt',
  revokedAt: '2026-01-02T00:00:00.000Z',
};

const artifacts = {
  title: 'Final prompt',
  sessionId: 'final-session',
  bundleNumbers: [1, 2],
  imageBundleNumbers: [1],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAppStore.setState({ settings: { ...useAppStore.getState().settings, sharingSenderName: undefined } });
});

const recoveryWarning = (message: string) => ({ id: `recovery:${'b'.repeat(64)}`, message });

function bridge(overrides: Partial<ImnotaBridge> = {}) {
  const value = {
    planHostedShare: vi.fn<ImnotaBridge['planHostedShare']>(async () => ({
      ok: true as const,
      value: {
        planId: 'plan-id',
        parts: [{ markdownBytes: 128, uploadBytes: 256, bundleNumbers: [1, 2], imageBundleNumbers: [1] }],
      },
    })),
    listHostedShares: vi.fn<ImnotaBridge['listHostedShares']>(async () => ({
      ok: true as const,
      value: { records: [], recoveryWarnings: [] },
    })),
    createHostedShare: vi.fn(async () => ({ ok: true as const, value: active })),
    cancelHostedShare: vi.fn(async () => ({ ok: true as const, value: undefined })),
    dismissHostedShareRecoveryWarning: vi.fn(async () => ({ ok: true as const, value: undefined })),
    revokeHostedShare: vi.fn(async () => ({
      ok: true as const,
      value: { ...active, revokedAt: '2026-01-02T00:00:00.000Z' },
    })),
    openHostedSharePairing: vi.fn(async () => ({ ok: true as const, value: undefined })),
    copyText: vi.fn(async () => undefined),
    setSettings: vi.fn(async (patch: Parameters<ImnotaBridge['setSettings']>[0]) => ({
      ...useAppStore.getState().settings,
      ...patch,
    })),
    ...overrides,
  } as unknown as ImnotaBridge;
  window.imnota = value;
  return value;
}

function approveAndPublish() {
  fireEvent.click(screen.getByRole('button', { name: 'Pairing code' }));
  fireEvent.change(screen.getByLabelText('Pairing code'), {
    target: { value: 'a'.repeat(43) },
  });
  fireEvent.click(screen.getByRole('switch', { name: 'I understand' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
}

describe('HostedShareDialog', () => {
  it.each(['revoke', 'retry', 'dismiss'] as const)(
    'keeps upload controls honest during history %s',
    async (operation) => {
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const warning = recoveryWarning('Earlier upload needs attention.');
      const listHostedShares = vi
        .fn<ImnotaBridge['listHostedShares']>()
        .mockResolvedValueOnce({ ok: true, value: { records: [active], recoveryWarnings: [warning] } })
        .mockImplementation(async () => {
          await gate;
          return { ok: true, value: { records: [active], recoveryWarnings: [] } };
        });
      bridge({
        listHostedShares,
        revokeHostedShare: vi.fn(async () => {
          await gate;
          return { ok: true as const, value: revoked };
        }),
        dismissHostedShareRecoveryWarning: vi.fn(async () => {
          await gate;
          return { ok: true as const, value: undefined };
        }),
      });
      render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
      await screen.findByText(warning.message);
      if (operation === 'revoke') {
        fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
        fireEvent.click(
          within(screen.getByRole('dialog', { name: 'Revoke this hosted link?' })).getByRole('button', {
            name: 'Revoke link',
          }),
        );
      } else
        fireEvent.click(
          screen.getByRole('button', { name: operation === 'retry' ? 'Retry recovery' : 'Dismiss' }),
        );
      expect(screen.queryByText('Creating your link…')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cancel upload' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Create link' })).toBeDisabled();
      await act(async () => finish());
    },
  );

  it.each(['forward', 'backward'] as const)(
    'wraps %s around collapsed shared-link history instead of targeting its hidden Revoke button',
    async (direction) => {
      bridge({
        listHostedShares: vi.fn(async () => ({
          ok: true as const,
          value: { records: [active], recoveryWarnings: [] },
        })),
      });
      render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
      const summary = await screen.findByText('Your shared links (1)');
      const details = summary.closest('details')!;
      const close = screen.getByRole('button', { name: 'Close' });
      const revoke = within(details).getByRole('button', { name: 'Revoke' });
      expect(details.open).toBe(false);
      expect(revoke).toBeEnabled();
      const from = direction === 'forward' ? summary : close;
      const to = direction === 'forward' ? close : summary;
      from.focus();
      // fireEvent does not navigate on Tab: cancellation and focus must both
      // come from the modal's actual first/last wrap handler.
      expect(fireEvent.keyDown(from, { key: 'Tab', shiftKey: direction === 'backward' })).toBe(false);
      expect(to).toHaveFocus();

      details.open = true;
      close.focus();
      expect(fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })).toBe(false);
      expect(revoke).toHaveFocus();
      expect(fireEvent.keyDown(revoke, { key: 'Tab' })).toBe(false);
      expect(close).toHaveFocus();
    },
  );

  it.each([false, true])(
    'locks the form while saving the name and honours cancellation (%s)',
    async (cancel) => {
      let finish!: (value: Awaited<ReturnType<ImnotaBridge['setSettings']>>) => void;
      const setSettings = vi.fn<ImnotaBridge['setSettings']>(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const native = bridge({ setSettings });
      render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
      await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
      fireEvent.change(screen.getByLabelText('Your name (optional)'), { target: { value: 'Dylan' } });
      fireEvent.click(screen.getByRole('switch', { name: 'I understand' }));
      fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
      await waitFor(() => expect(setSettings).toHaveBeenCalledOnce());
      expect(screen.getByRole('switch', { name: 'I understand' })).toBeDisabled();
      expect(screen.getByRole('radio', { name: '7 days' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Pairing code' })).toBeDisabled();
      expect(native.createHostedShare).not.toHaveBeenCalled();
      if (cancel) fireEvent.click(screen.getByRole('button', { name: /Cancel upload/i }));
      finish({ ...useAppStore.getState().settings, sharingSenderName: 'Dylan' });
      if (cancel) {
        await screen.findByText('Link creation cancelled.');
        expect(native.createHostedShare).not.toHaveBeenCalled();
        expect(native.cancelHostedShare).not.toHaveBeenCalled();
      } else {
        await screen.findByRole('heading', { name: 'Your link is ready' });
        expect(native.createHostedShare).toHaveBeenCalledOnce();
      }
    },
  );

  it('keeps pairing on the action row, removes owner controls, and always includes ZIP', async () => {
    const native = bridge();
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    const create = screen.getByRole('button', { name: 'Create link' });
    expect(screen.queryByRole('link', { name: /Site owner/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /ZIP/ })).not.toBeInTheDocument();
    expect(screen.getByText(/ZIP included/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Pairing code')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pairing code' }).closest('footer')).toBe(
      create.closest('footer'),
    );
    fireEvent.click(screen.getByRole('radio', { name: '7 days' }));
    expect(create).toBeDisabled();
    fireEvent.click(screen.getByRole('switch', { name: 'I understand' }));
    fireEvent.click(create);
    await screen.findByRole('heading', { name: 'Your link is ready' });
    expect(native.createHostedShare).toHaveBeenCalledWith(
      expect.objectContaining({ includeArchive: true, expiresInDays: 7 }),
    );
    expect(screen.queryByRole('link', { name: /Site owner/ })).not.toBeInTheDocument();
  });

  it('remembers the name after blur and reopen but never remembers sharing consent', async () => {
    const native = bridge();
    const view = render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    const input = screen.getByLabelText('Your name (optional)');
    fireEvent.change(input, { target: { value: ' Dylan ' } });
    fireEvent.blur(input);
    await waitFor(() => expect(useAppStore.getState().settings.sharingSenderName).toBe('Dylan'));
    fireEvent.click(screen.getByRole('switch', { name: 'I understand' }));
    view.unmount();
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Your name (optional)')).toHaveValue('Dylan');
    expect(screen.getByRole('switch', { name: 'I understand' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('button', { name: 'Create link' })).toBeDisabled();
    expect(native.createHostedShare).not.toHaveBeenCalled();
  });

  it('reports a failed name save without uploading, then lets the user retry', async () => {
    const setSettings = vi
      .fn<ImnotaBridge['setSettings']>()
      .mockRejectedValueOnce(new Error('disk unavailable'))
      .mockImplementation(async (patch) => ({ ...useAppStore.getState().settings, ...patch }));
    const native = bridge({ setSettings });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('Your name (optional)'), { target: { value: 'Dylan' } });
    fireEvent.click(screen.getByRole('switch', { name: 'I understand' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    await screen.findByRole('alert');
    expect(native.createHostedShare).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Your name (optional)')).toHaveValue('Dylan');
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    await screen.findByRole('heading', { name: 'Your link is ready' });
    expect(native.createHostedShare).toHaveBeenCalledOnce();
  });

  it('creates a one-day link with the sender name without requiring a pairing code', async () => {
    const native = bridge();
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    expect(screen.getByRole('radio', { name: '1 day' })).toBeChecked();
    fireEvent.change(screen.getByLabelText('Your name (optional)'), { target: { value: 'Dylan' } });
    fireEvent.click(screen.getByRole('switch', { name: 'I understand' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    await screen.findByRole('heading', { name: 'Your link is ready' });
    expect(native.createHostedShare).toHaveBeenCalledWith(
      expect.objectContaining({
        pairingToken: '',
        senderName: 'Dylan',
        expiresInDays: 1,
        includeArchive: true,
      }),
    );
  });

  it('waits for durable dismissal and only acknowledges the displayed warning IDs', async () => {
    const id = `recovery:${'a'.repeat(64)}`;
    let finish!: (result: Awaited<ReturnType<ImnotaBridge['dismissHostedShareRecoveryWarning']>>) => void;
    const dismiss = vi.fn<ImnotaBridge['dismissHostedShareRecoveryWarning']>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const native = bridge({
      dismissHostedShareRecoveryWarning: dismiss,
      planHostedShare: vi.fn<ImnotaBridge['planHostedShare']>(async () => ({
        ok: true as const,
        value: {
          planId: 'plan-id',
          parts: [{ markdownBytes: 128, uploadBytes: 256, bundleNumbers: [1, 2], imageBundleNumbers: [1] }],
        },
      })),
      listHostedShares: vi.fn<ImnotaBridge['listHostedShares']>(async () => ({
        ok: true as const,
        value: {
          records: [active],
          recoveryWarnings: [{ id, message: 'Earlier upload failed.' }],
        },
      })),
    });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    await screen.findByText('Earlier upload failed.');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(dismiss).toHaveBeenCalledWith({ id });
    expect(screen.getByText('Earlier upload failed.')).toBeInTheDocument();
    finish({ ok: true, value: undefined });
    await waitFor(() => expect(screen.queryByText('Earlier upload failed.')).not.toBeInTheDocument());
    expect(native.revokeHostedShare).not.toHaveBeenCalled();
  });

  it('requires explicit approval and never uploads artifacts on mount or pairing-code entry', async () => {
    const native = bridge();
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    await waitFor(() => expect(native.listHostedShares).toHaveBeenCalledOnce());

    const publish = screen.getByRole('button', { name: 'Create link' });
    expect(screen.getByText(/hosting provider may keep access logs/i)).toBeInTheDocument();
    expect(screen.getByText('prompt.md')).toBeInTheDocument();
    expect(screen.getByText('prompt-001.png')).toBeInTheDocument();
    expect(screen.queryByText(/prompt-002\.png/)).not.toBeInTheDocument();
    expect(screen.queryByText(/or text-only/i)).not.toBeInTheDocument();
    expect(publish).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Pairing code' }));
    fireEvent.change(screen.getByLabelText('Pairing code'), {
      target: { value: 'a'.repeat(43) },
    });
    expect(native.createHostedShare).not.toHaveBeenCalled();
    expect(publish).toBeDisabled();
    fireEvent.click(screen.getByRole('switch', { name: 'I understand' }));
    expect(publish).toBeEnabled();
    expect(native.createHostedShare).not.toHaveBeenCalled();
  });

  it('allocates a fresh request only after the service confirms the previous request did not commit', async () => {
    const createHostedShare = vi
      .fn<ImnotaBridge['createHostedShare']>()
      .mockResolvedValueOnce({
        ok: false,
        error: {
          code: 'upload-rejected',
          message: 'The upload was too large.',
          retryable: false,
          details: { requestMayHaveCommitted: false },
        },
      })
      .mockResolvedValueOnce({ ok: true, value: active });
    bridge({ createHostedShare });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    approveAndPublish();
    expect(await screen.findByRole('alert')).toHaveTextContent('The upload was too large.');

    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    await screen.findByRole('heading', { name: 'Your link is ready' });

    expect(createHostedShare).toHaveBeenCalledTimes(2);
    expect(createHostedShare.mock.calls[1]![0].requestId).not.toBe(
      createHostedShare.mock.calls[0]![0].requestId,
    );
  });

  it('cancels the exact in-flight request while keeping the dialog open', async () => {
    let finish!: (value: Awaited<ReturnType<ImnotaBridge['createHostedShare']>>) => void;
    const pending = new Promise<Awaited<ReturnType<ImnotaBridge['createHostedShare']>>>(
      (resolve) => (finish = resolve),
    );
    const createHostedShare = vi.fn<ImnotaBridge['createHostedShare']>(() => pending);
    const native = bridge({ createHostedShare });
    const onClose = vi.fn();
    render(<HostedShareDialog artifacts={artifacts} onClose={onClose} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    approveAndPublish();
    const cancel = await screen.findByRole('button', { name: /Cancel upload/i });
    const back = screen.getByRole('button', { name: 'Back' });
    expect(back).toBeDisabled();
    fireEvent.click(back);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(cancel);

    const requestId = createHostedShare.mock.calls[0]![0].requestId;
    await waitFor(() => expect(native.cancelHostedShare).toHaveBeenCalledWith({ requestId }));
    expect(screen.getByRole('dialog', { name: 'Share your bundle' })).toBeInTheDocument();
    finish({
      ok: false,
      error: { code: 'session-cancelled', message: 'Hosted share upload cancelled.', retryable: true },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Hosted share upload cancelled.');
  });

  it('shows every history row, expiry state, and recovery warnings without hiding intact links', async () => {
    bridge({
      planHostedShare: vi.fn<ImnotaBridge['planHostedShare']>(async () => ({
        ok: true as const,
        value: {
          planId: 'plan-id',
          parts: [{ markdownBytes: 128, uploadBytes: 256, bundleNumbers: [1, 2], imageBundleNumbers: [1] }],
        },
      })),
      listHostedShares: vi.fn<ImnotaBridge['listHostedShares']>(async () => ({
        ok: true as const,
        value: {
          records: [active, expired, revoked],
          recoveryWarnings: [recoveryWarning('A previous receipt timed out.')],
        },
      })),
    });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());

    const history = await screen.findByText('Your shared links (3)');
    const details = history.closest('details');
    expect(details).not.toBeNull();
    expect(within(details!).getByText(/Active prompt · expires/)).toBeInTheDocument();
    expect(within(details!).getByText('Expired prompt · expired')).toBeInTheDocument();
    expect(within(details!).getByText('Revoked prompt · revoked')).toBeInTheDocument();
    expect(within(details!).getByRole('button', { name: 'Expired' })).toBeDisabled();
    expect(within(details!).getByRole('button', { name: 'Revoked' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('A previous receipt timed out.');
  });

  it('clears resolved recovery warnings after a successful upload refresh', async () => {
    const listHostedShares = vi
      .fn<ImnotaBridge['listHostedShares']>()
      .mockResolvedValueOnce({
        ok: true,
        value: { records: [], recoveryWarnings: [recoveryWarning('A previous receipt timed out.')] },
      })
      .mockResolvedValueOnce({ ok: true, value: { records: [active], recoveryWarnings: [] } });
    const native = bridge({ listHostedShares });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    expect(await screen.findByText('A previous receipt timed out.')).toBeInTheDocument();

    approveAndPublish();
    await screen.findByRole('heading', { name: 'Your link is ready' });
    await waitFor(() => expect(native.listHostedShares).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('A previous receipt timed out.')).not.toBeInTheDocument();
    expect(screen.getByText('Your shared links (1)')).toBeInTheDocument();
  });

  it('keeps a successful upload ready when its follow-up history refresh fails', async () => {
    let finishRefresh!: (value: Awaited<ReturnType<ImnotaBridge['listHostedShares']>>) => void;
    const refresh = new Promise<Awaited<ReturnType<ImnotaBridge['listHostedShares']>>>(
      (resolve) => (finishRefresh = resolve),
    );
    const listHostedShares = vi
      .fn<ImnotaBridge['listHostedShares']>()
      .mockResolvedValueOnce({ ok: true, value: { records: [], recoveryWarnings: [] } })
      .mockImplementationOnce(() => refresh);
    bridge({ listHostedShares });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    await waitFor(() => expect(listHostedShares).toHaveBeenCalledOnce());

    approveAndPublish();
    expect(await screen.findByRole('heading', { name: 'Your link is ready' })).toBeInTheDocument();
    await waitFor(() => expect(listHostedShares).toHaveBeenCalledTimes(2));
    expect(document.querySelector('.hosted-share')).toHaveAttribute('aria-busy', 'false');
    finishRefresh({
      ok: false,
      error: { code: 'network-failure', message: 'History refresh is offline.', retryable: true },
    });
    await waitFor(() =>
      expect(document.querySelector('.hosted-share')).toHaveAttribute('aria-busy', 'false'),
    );
    expect(screen.getByRole('heading', { name: 'Your link is ready' })).toBeInTheDocument();
    expect(screen.queryByText('History refresh is offline.')).not.toBeInTheDocument();
  });

  it('does not let a late initial history load overwrite a new upload', async () => {
    let resolveInitial!: (value: Awaited<ReturnType<ImnotaBridge['listHostedShares']>>) => void;
    const initial = new Promise<Awaited<ReturnType<ImnotaBridge['listHostedShares']>>>(
      (resolve) => (resolveInitial = resolve),
    );
    const listHostedShares = vi
      .fn<ImnotaBridge['listHostedShares']>()
      .mockImplementationOnce(() => initial)
      .mockResolvedValueOnce({ ok: true, value: { records: [active], recoveryWarnings: [] } });
    bridge({ listHostedShares });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    approveAndPublish();

    await screen.findByRole('heading', { name: 'Your link is ready' });
    await waitFor(() => expect(listHostedShares).toHaveBeenCalledTimes(2));
    resolveInitial({
      ok: true,
      value: { records: [expired], recoveryWarnings: [recoveryWarning('A stale recovery warning.')] },
    });
    await waitFor(() => expect(screen.getByText('Your shared links (1)')).toBeInTheDocument());
    expect(screen.queryByText('A stale recovery warning.')).not.toBeInTheDocument();
    expect(screen.queryByText(/Expired prompt · expired/)).not.toBeInTheDocument();
  });

  it('dismisses recovery warnings without changing history or invoking a destructive bridge action', async () => {
    const native = bridge({
      planHostedShare: vi.fn<ImnotaBridge['planHostedShare']>(async () => ({
        ok: true as const,
        value: {
          planId: 'plan-id',
          parts: [{ markdownBytes: 128, uploadBytes: 256, bundleNumbers: [1, 2], imageBundleNumbers: [1] }],
        },
      })),
      listHostedShares: vi.fn<ImnotaBridge['listHostedShares']>(async () => ({
        ok: true as const,
        value: { records: [active], recoveryWarnings: [recoveryWarning('A previous receipt timed out.')] },
      })),
    });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    await screen.findByText('A previous receipt timed out.');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText('A previous receipt timed out.')).not.toBeInTheDocument());
    expect(native.dismissHostedShareRecoveryWarning).toHaveBeenCalledWith({
      id: recoveryWarning('').id,
    });
    expect(screen.getByText('Your shared links (1)')).toBeInTheDocument();
    expect(native.cancelHostedShare).not.toHaveBeenCalled();
    expect(native.revokeHostedShare).not.toHaveBeenCalled();
  });

  it('keeps recovery warnings visible when retry fails and prevents a second retry while busy', async () => {
    let rejectRetry!: (reason?: unknown) => void;
    const retry = new Promise<Awaited<ReturnType<ImnotaBridge['listHostedShares']>>>(
      (_resolve, reject) => (rejectRetry = reject),
    );
    const listHostedShares = vi
      .fn<ImnotaBridge['listHostedShares']>()
      .mockResolvedValueOnce({
        ok: true,
        value: { records: [active], recoveryWarnings: [recoveryWarning('A previous receipt timed out.')] },
      })
      .mockImplementationOnce(() => retry);
    bridge({ listHostedShares });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    await screen.findByText('A previous receipt timed out.');

    fireEvent.click(screen.getByRole('button', { name: 'Retry recovery' }));
    expect(screen.getByRole('button', { name: 'Retry recovery' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry recovery' }));
    expect(listHostedShares).toHaveBeenCalledTimes(2);

    rejectRetry(new Error('Bridge disconnected.'));
    expect(await screen.findByText('Could not refresh hosted share history. Try again.')).toBeInTheDocument();
    expect(screen.getByText('A previous receipt timed out.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry recovery' })).toBeEnabled();
  });

  it('requires revoke confirmation, supports cancel, and surfaces revoke failure after upload success', async () => {
    const revokeHostedShare = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'network-failure' as const, message: 'Revocation service is offline.', retryable: true },
    }));
    const native = bridge({ revokeHostedShare });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    approveAndPublish();
    await screen.findByRole('heading', { name: 'Your link is ready' });

    fireEvent.click(screen.getByRole('button', { name: 'Revoke link' }));
    const confirmation = screen.getByRole('dialog', { name: 'Revoke this hosted link?' });
    expect(revokeHostedShare).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Keep link' }));
    expect(screen.queryByRole('dialog', { name: 'Revoke this hosted link?' })).not.toBeInTheDocument();
    expect(revokeHostedShare).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Revoke link' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Revoke this hosted link?' })).getByRole('button', {
        name: 'Revoke link',
      }),
    );
    await waitFor(() => expect(native.revokeHostedShare).toHaveBeenCalledWith({ id: active.id }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Revocation service is offline.');
    expect(screen.getByRole('heading', { name: 'Your link is ready' })).toBeInTheDocument();
  });

  it('keeps history visible and reports an error when revoking a historical link fails', async () => {
    const revokeHostedShare = vi.fn(async () => ({
      ok: false as const,
      error: {
        code: 'network-failure' as const,
        message: 'Historical link could not be revoked.',
        retryable: true,
      },
    }));
    bridge({
      planHostedShare: vi.fn<ImnotaBridge['planHostedShare']>(async () => ({
        ok: true as const,
        value: {
          planId: 'plan-id',
          parts: [{ markdownBytes: 128, uploadBytes: 256, bundleNumbers: [1, 2], imageBundleNumbers: [1] }],
        },
      })),
      listHostedShares: vi.fn<ImnotaBridge['listHostedShares']>(async () => ({
        ok: true as const,
        value: { records: [active], recoveryWarnings: [] },
      })),
      revokeHostedShare,
    });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());

    const historySummary = await screen.findByText('Your shared links (1)');
    const history = historySummary.closest('details')!;
    fireEvent.click(within(history).getByRole('button', { name: 'Revoke' }));
    const confirmation = screen.getByRole('dialog', { name: 'Revoke this hosted link?' });
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Revoke link' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Historical link could not be revoked.');
    expect(screen.getByText('Your shared links (1)')).toBeInTheDocument();
    expect(within(history).getByText(/Active prompt · expires/)).toBeInTheDocument();
  });

  it.each([
    [expired, 'Link expired', /can no longer be opened/],
    [revoked, 'Link revoked', /can no longer be opened/],
  ])('does not describe an unavailable successful share as ready: %s', async (record, heading, message) => {
    bridge({ createHostedShare: vi.fn(async () => ({ ok: true as const, value: record })) });
    render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Checking share size…')).not.toBeInTheDocument());
    approveAndPublish();

    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open link' })).not.toBeInTheDocument();
  });
});

it('keeps completed parts and retries an ambiguous second upload with the exact original request', async () => {
  const parts = [1, 2].map((number) => ({
    markdownBytes: 800_000,
    uploadBytes: 800_000,
    bundleNumbers: [number],
    imageBundleNumbers: [],
  }));
  const create = vi
    .fn<ImnotaBridge['createHostedShare']>()
    .mockResolvedValueOnce({ ok: true, value: active })
    .mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'network-failure',
        message: 'Response lost',
        retryable: true,
        details: { requestMayHaveCommitted: true },
      },
    })
    .mockResolvedValueOnce({ ok: true, value: { ...active, id: 'second', url: active.url + '2' } });
  const native = bridge({
    planHostedShare: vi.fn<ImnotaBridge['planHostedShare']>(async () => ({
      ok: true,
      value: { planId: 'split-plan', parts },
    })),
    createHostedShare: create,
    listHostedShares: vi.fn<ImnotaBridge['listHostedShares']>(async () => ({
      ok: true,
      value: { records: create.mock.calls.length ? [active] : [], recoveryWarnings: [] },
    })),
  });
  render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
  await screen.findByText(/Part 1 of 2/);
  expect(screen.getByText(/781.3 KiB/)).toBeInTheDocument();
  approveAndPublish();
  await screen.findByRole('heading', { name: 'Your link is ready' });
  expect(create.mock.calls[0][0]).toMatchObject({
    planId: 'split-plan',
    partIndex: 0,
    pairingToken: 'a'.repeat(43),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Prepare next link' }));
  expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  expect(screen.getByLabelText('Pairing code')).toHaveValue('');
  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  await screen.findByText('Response lost');
  expect(screen.getByText('Your shared links (1)')).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: '7 days' })).toBeDisabled();
  expect(screen.getByLabelText('Pairing code')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  await screen.findByText(/All links created/);
  expect(create.mock.calls[2][0]).toEqual(create.mock.calls[1][0]);
  expect(create.mock.calls[1][0]).toMatchObject({ pairingToken: '', partIndex: 1 });
  expect(create.mock.calls[1][0].requestId).not.toBe(create.mock.calls[0][0].requestId);
  expect(native.planHostedShare).toHaveBeenCalledOnce();
});

it('blocks consent and upload when the local share plan fails', async () => {
  const native = bridge({
    planHostedShare: vi.fn<ImnotaBridge['planHostedShare']>(async () => ({
      ok: false,
      error: { code: 'invalid-input', message: 'PNG exceeds 10 MiB', retryable: false },
    })),
  });
  render(<HostedShareDialog artifacts={artifacts} onClose={vi.fn()} onError={vi.fn()} />);
  await screen.findByText('PNG exceeds 10 MiB');
  expect(screen.getByRole('button', { name: 'Create link' })).toBeDisabled();
  expect(screen.getByRole('switch')).toBeDisabled();
  expect(native.createHostedShare).not.toHaveBeenCalled();
});
