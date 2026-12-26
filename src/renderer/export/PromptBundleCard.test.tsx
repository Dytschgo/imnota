import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COPY_CELEBRATION_MS, PromptBundleCard, type PromptBundleCardModel } from './PromptBundleCard';

const initialShowPopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover');
const initialHidePopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidePopover');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (initialShowPopover) Object.defineProperty(HTMLElement.prototype, 'showPopover', initialShowPopover);
  else delete (HTMLElement.prototype as unknown as Record<string, unknown>).showPopover;
  if (initialHidePopover) Object.defineProperty(HTMLElement.prototype, 'hidePopover', initialHidePopover);
  else delete (HTMLElement.prototype as unknown as Record<string, unknown>).hidePopover;
});

it('disables preview while another prompt operation is running', () => {
  const onLoadPreview = vi.fn();
  render(
    <PromptBundleCard
      bundle={model()}
      fileClipboardAvailable
      disabled
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
      onLoadPreview={onLoadPreview}
    />,
  );
  const preview = screen.getByRole('button', { name: /full bundle preview/i });
  expect(preview).toBeDisabled();
  fireEvent.click(preview);
  expect(onLoadPreview).not.toHaveBeenCalled();
});

function model(overrides: Partial<PromptBundleCardModel> = {}): PromptBundleCardModel {
  return {
    planId: 'plan-current',
    artifactSessionId: 'session-current',
    bundleNumber: 2,
    pictureNumbers: [3, 4],
    screenshotCount: 2,
    excludedCount: 1,
    width: 1952,
    height: 2300,
    estimatedBytes: 2 * 1024 * 1024,
    delivery: 'clipboard',
    state: 'idle',
    ...overrides,
  };
}

it('sends plan and artifact freshness identity with the primary action', () => {
  const onCopyFresh = vi.fn();
  render(<PromptBundleCard bundle={model()} onCopyFresh={onCopyFresh} onPrepareFreshFiles={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Rich copy' }));
  expect(onCopyFresh).toHaveBeenCalledWith({
    planId: 'plan-current',
    artifactSessionId: 'session-current',
    bundleNumber: 2,
  });
  expect(screen.getByRole('heading', { name: 'Bundle 2' })).toBeInTheDocument();
  expect(screen.getByText('Pictures 3, 4')).toBeInTheDocument();
  expect(screen.getByText('2.0 MB estimated')).not.toBeVisible();
  fireEvent.click(screen.getByText('Pictures 3, 4'));
  expect(screen.getByText('2.0 MB estimated')).toBeVisible();
  expect(screen.getByText('1952 × 2300')).toBeVisible();
});

it('uses the saved Windows function for the primary action and keeps every variant in its dropdown', () => {
  const onCopyVariant = vi.fn();
  const onSelectCopyVariant = vi.fn();
  render(
    <PromptBundleCard
      bundle={model()}
      fileClipboardAvailable
      defaultCopyVariant="files"
      onCopyFresh={vi.fn()}
      onCopyVariant={onCopyVariant}
      onSelectCopyVariant={onSelectCopyVariant}
      onPrepareFreshFiles={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Copy files' }));
  expect(onCopyVariant).toHaveBeenCalledWith(
    { planId: 'plan-current', artifactSessionId: 'session-current', bundleNumber: 2 },
    'files',
  );

  fireEvent.click(screen.getByRole('button', { name: 'Copy options' }));
  expect(screen.getByText('Default copy format')).toBeVisible();
  expect(screen.queryByText('Changes the main button')).not.toBeInTheDocument();
  expect(screen.getByRole('separator')).toBeVisible();
  const enabledItems = screen.getAllByRole('menuitem').filter((item) => !item.hasAttribute('disabled'));
  expect(enabledItems[0]).toHaveFocus();
  fireEvent.keyDown(enabledItems[0]!, { key: 'ArrowDown' });
  expect(enabledItems[1]).toHaveFocus();
  fireEvent.keyDown(enabledItems[1]!, { key: 'End' });
  expect(enabledItems.at(-1)).toHaveFocus();
  fireEvent.keyDown(enabledItems.at(-1)!, { key: 'Home' });
  expect(enabledItems[0]).toHaveFocus();
  fireEvent.keyDown(enabledItems[0]!, { key: 'ArrowUp' });
  expect(enabledItems.at(-1)).toHaveFocus();
  expect(screen.getByRole('menu')).toHaveTextContent(
    'Copy filesMD + PNG filesFiles + rich copyFiles, text + imageRich copyText + image',
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Files + rich copy' }));
  expect(onSelectCopyVariant).toHaveBeenCalledWith(
    { planId: 'plan-current', artifactSessionId: 'session-current', bundleNumber: 2 },
    'files-rich',
  );
  expect(onCopyVariant).toHaveBeenCalledTimes(1);
});

it('labels the macOS file-and-text choice without changing its saved variant or copy action', () => {
  const onCopyVariant = vi.fn();
  const onSelectCopyVariant = vi.fn();
  const props = {
    bundle: model(),
    platform: 'mac' as const,
    fileClipboardAvailable: true,
    onCopyFresh: vi.fn(),
    onCopyVariant,
    onSelectCopyVariant,
    onPrepareFreshFiles: vi.fn(),
  };
  const { rerender } = render(<PromptBundleCard {...props} defaultCopyVariant="files" />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy options' }));
  const option = screen.getByRole('menuitem', { name: 'Files + text' });
  expect(option).toHaveTextContent('MD + PNG files + Markdown');
  expect(screen.queryByRole('menuitem', { name: 'Files + rich copy' })).not.toBeInTheDocument();
  fireEvent.click(option);
  expect(onSelectCopyVariant).toHaveBeenCalledWith(
    { planId: 'plan-current', artifactSessionId: 'session-current', bundleNumber: 2 },
    'files-rich',
  );
  expect(onCopyVariant).not.toHaveBeenCalled();

  rerender(<PromptBundleCard {...props} defaultCopyVariant="files-rich" />);
  const primary = screen.getByRole('button', { name: 'Files + text' });
  expect(primary).toHaveAttribute('title', 'MD + PNG files + Markdown');
  fireEvent.click(primary);
  expect(onCopyVariant).toHaveBeenCalledWith(
    { planId: 'plan-current', artifactSessionId: 'session-current', bundleNumber: 2 },
    'files-rich',
  );
});

it('keeps rich copy available without showing unsupported file clipboard variants', () => {
  render(<PromptBundleCard bundle={model()} onCopyFresh={vi.fn()} onPrepareFreshFiles={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Rich copy' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Copy options' }));
  expect(screen.queryByRole('menuitem', { name: 'Copy files' })).not.toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Files + rich copy' })).not.toBeInTheDocument();
});

it('uses rich copy for a text-only bundle without changing the saved Windows default', () => {
  const onCopyFresh = vi.fn();
  render(
    <PromptBundleCard
      bundle={model({ pictureNumbers: [], screenshotCount: 0, textCount: 1 })}
      fileClipboardAvailable
      defaultCopyVariant="files"
      onCopyFresh={onCopyFresh}
      onCopyVariant={vi.fn()}
      onSelectCopyVariant={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Rich copy' }));
  expect(onCopyFresh).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Copy options' }));
  expect(screen.queryByText('Default copy format')).not.toBeInTheDocument();
});

it('offers independent fallbacks before artifacts exist and an honest primary action for oversized prompts', () => {
  const onPrepareFreshFiles = vi.fn();
  render(
    <PromptBundleCard
      bundle={model({ artifactSessionId: undefined, delivery: 'file-only', warning: 'Use saved files.' })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={onPrepareFreshFiles}
      onCopyMarkdown={vi.fn()}
      onCopyImage={vi.fn()}
      onOpenFiles={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /prepare files/i }));
  expect(onPrepareFreshFiles).toHaveBeenCalledOnce();
  expect(screen.getByText('Use saved files.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /options/i })).toBeEnabled();
  expect(screen.getByRole('button', { name: /markdown/i })).toBeEnabled();
  expect(screen.getByRole('button', { name: /image/i })).toBeEnabled();
  expect(screen.getByRole('button', { name: /^open files$/i })).toBeEnabled();
});

it('offers Open files before an artifact exists so the controller can prepare it', () => {
  const onOpenFiles = vi.fn();
  render(
    <PromptBundleCard
      bundle={model({ artifactSessionId: undefined })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
      onOpenFiles={onOpenFiles}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: /options/i }));
  const openFiles = screen.getByRole('menuitem', { name: 'Open files' });
  expect(openFiles).toBeEnabled();
  fireEvent.click(openFiles);
  expect(onOpenFiles).toHaveBeenCalledWith({
    planId: 'plan-current',
    artifactSessionId: undefined,
    bundleNumber: 2,
  });
});

it('keeps individual formats in an accessible options menu', () => {
  const onCopyMarkdown = vi.fn();
  const onCopyImage = vi.fn();
  render(
    <PromptBundleCard
      bundle={model()}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
      onCopyMarkdown={onCopyMarkdown}
      onCopyImage={onCopyImage}
      onOpenFiles={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: /options/i }));
  const menu = screen.getByRole('menu', { name: 'Bundle 2 options' });
  const copyMarkdown = screen.getByRole('menuitem', { name: 'Copy Markdown' });
  copyMarkdown.focus();
  fireEvent.click(copyMarkdown);
  expect(onCopyMarkdown).toHaveBeenCalledWith({
    planId: 'plan-current',
    artifactSessionId: 'session-current',
    bundleNumber: 2,
  });
  expect(menu).not.toBeInTheDocument();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /options/i }));

  fireEvent.click(screen.getByRole('button', { name: /options/i }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy PNG' }));
  expect(onCopyImage).toHaveBeenCalledWith({
    planId: 'plan-current',
    artifactSessionId: 'session-current',
    bundleNumber: 2,
  });
});

function BusyTransitionCard() {
  const [state, setState] = useState<PromptBundleCardModel['state']>('idle');
  return (
    <section role="dialog" tabIndex={-1}>
      <button type="button">Dialog fallback</button>
      <PromptBundleCard
        bundle={model({ state })}
        onCopyFresh={vi.fn()}
        onPrepareFreshFiles={vi.fn()}
        onCopyMarkdown={() => setState('copying')}
      />
    </section>
  );
}

it('keeps focus inside the dialog when an option makes its trigger busy', () => {
  render(<BusyTransitionCard />);

  fireEvent.click(screen.getByRole('button', { name: /options/i }));
  const copyMarkdown = screen.getByRole('menuitem', { name: 'Copy Markdown' });
  copyMarkdown.focus();
  fireEvent.click(copyMarkdown);

  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /options/i })).toBeDisabled();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Dialog fallback' }));
});

it('closes a replaced plan menu and restores focus to its current trigger', () => {
  const props = { onCopyFresh: vi.fn(), onPrepareFreshFiles: vi.fn(), onCopyMarkdown: vi.fn() };
  const { rerender } = render(<PromptBundleCard bundle={model()} {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy options' }));
  screen.getByRole('menuitem', { name: 'Copy Markdown' }).focus();
  rerender(<PromptBundleCard bundle={model({ planId: 'replacement-plan' })} {...props} />);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Copy options' })).toHaveFocus();
});

it('shows a gray copied state while leaving Copy Bundle available again', () => {
  const onCopyFresh = vi.fn();
  render(
    <PromptBundleCard
      bundle={model({ state: 'copied' })}
      onCopyFresh={onCopyFresh}
      onPrepareFreshFiles={vi.fn()}
    />,
  );

  const button = screen.getByRole('button', { name: 'Rich copy' });
  expect(button).toHaveClass('is-copied');
  fireEvent.click(button);
  expect(onCopyFresh).toHaveBeenCalledOnce();
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

it('uses a native top-layer popover inside the dialog and keeps it within the viewport', async () => {
  let triggerTop = 132;
  const order: string[] = [];
  const showPopover = vi.fn(function (this: HTMLElement) {
    order.push('show');
    this.setAttribute('data-popover-open', 'true');
  });
  const hidePopover = vi.fn(function (this: HTMLElement) {
    order.push('hide');
    this.removeAttribute('data-popover-open');
  });
  Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value: showPopover });
  Object.defineProperty(HTMLElement.prototype, 'hidePopover', { configurable: true, value: hidePopover });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('role') === 'dialog') return rect(40, 20, 260, 140);
    if (this.getAttribute('aria-label') === 'Copy options') return rect(260, triggerTop, 36, 32);
    if (this.getAttribute('role') === 'menu') {
      order.push('measure');
      return rect(0, 0, 160, 100);
    }
    return rect(0, 0, 0, 0);
  });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 180 });
  render(
    <section role="dialog" style={{ backdropFilter: 'blur(18px)' }}>
      <PromptBundleCard bundle={model()} onCopyFresh={vi.fn()} onPrepareFreshFiles={vi.fn()} />
    </section>,
  );

  const dialog = screen.getByRole('dialog');
  const options = screen.getByRole('button', { name: /options/i });
  fireEvent.click(options);
  const menu = screen.getByRole('menu', { name: 'Bundle 2 options' });
  expect(dialog).toContainElement(menu);
  expect(menu).toHaveAttribute('popover', 'manual');
  await waitFor(() => expect(menu).toHaveStyle({ left: '100px', top: '26px' }));
  expect(menu).toHaveClass('prompt-bundle-options-menu');
  expect(showPopover).toHaveBeenCalledOnce();
  expect(order.indexOf('show')).toBeLessThan(order.indexOf('measure'));

  triggerTop = 28;
  fireEvent.scroll(dialog);
  await waitFor(() => expect(menu).toHaveStyle({ left: '140px', top: '66px', maxHeight: '106px' }));

  fireEvent.keyDown(menu, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  expect(document.activeElement).toBe(options);
  expect(hidePopover).toHaveBeenCalledOnce();

  fireEvent.click(options);
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  expect(showPopover).toHaveBeenCalledTimes(2);
  expect(hidePopover).toHaveBeenCalledTimes(2);
});

it('identifies prepared formats and exposes generated filenames and path copying', () => {
  const copyPaths = vi.fn();
  render(
    <PromptBundleCard
      bundle={model({ outcome: 'combined', filenames: ['Prompt-2.md', 'Prompt-2.png'] })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
      onCopyPaths={copyPaths}
    />,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Last copied: Text + image');
  expect(screen.getByText('Prompt-2.png')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /options/i }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy file paths' }));
  expect(copyPaths).toHaveBeenCalledWith(
    expect.objectContaining({ artifactSessionId: 'session-current', bundleNumber: 2 }),
  );
});

it('offers Copy for terminal everywhere and the WSL path variant only on Windows', () => {
  const copyForTerminal = vi.fn();
  const { unmount } = render(
    <PromptBundleCard
      bundle={model({})}
      platform="windows"
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
      onCopyForTerminal={copyForTerminal}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Copy options' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy for terminal (WSL paths)' }));
  expect(copyForTerminal).toHaveBeenLastCalledWith(expect.objectContaining({ bundleNumber: 2 }), true);
  fireEvent.click(screen.getByRole('button', { name: 'Copy options' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy for terminal' }));
  expect(copyForTerminal).toHaveBeenLastCalledWith(expect.objectContaining({ bundleNumber: 2 }), false);
  unmount();
  render(
    <PromptBundleCard
      bundle={model({ outcome: 'terminal' })}
      platform="mac"
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
      onCopyForTerminal={copyForTerminal}
    />,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Last copied: Terminal hand-off');
  fireEvent.click(screen.getByRole('button', { name: 'Copy options' }));
  expect(screen.getByRole('menuitem', { name: 'Copy for terminal' })).toBeEnabled();
  expect(screen.queryByRole('menuitem', { name: /WSL/ })).not.toBeInTheDocument();
});

it('does not claim Markdown + image prepared when only one format is confirmed', () => {
  render(
    <PromptBundleCard
      bundle={model({
        outcome: 'markdown',
        warning:
          'Markdown and HTML were confirmed on the clipboard. Image was not confirmed. Use Copy image only or Open files.',
      })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
      onCopyMarkdown={vi.fn()}
      onCopyImage={vi.fn()}
      onOpenFiles={vi.fn()}
      onCopyPaths={vi.fn()}
    />,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Last copied: Markdown');
  expect(screen.queryByText(/Text \+ image/)).not.toBeInTheDocument();
  expect(screen.getByText(/Image was not confirmed/)).toBeInTheDocument();
  expect(screen.getByText(/Copy image only or Open files/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /markdown only/i })).toBeEnabled();
  expect(screen.getByRole('button', { name: /image only/i })).toBeEnabled();
  expect(screen.getByRole('button', { name: /^open files$/i })).toBeEnabled();
  expect(screen.getByRole('button', { name: /file paths/i })).toBeEnabled();
});

it('does not show Files ready when clipboard formats were not confirmed', () => {
  render(
    <PromptBundleCard
      bundle={model({
        warning:
          'No requested format was confirmed on the clipboard. Markdown and image were not confirmed. Use Copy Markdown only, Copy image only, or Open files.',
      })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
      onCopyMarkdown={vi.fn()}
      onCopyImage={vi.fn()}
      onOpenFiles={vi.fn()}
    />,
  );
  expect(screen.queryByText(/Last copied: Files/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Text \+ image/)).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByText(/Markdown and image were not confirmed/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /markdown only/i })).toBeEnabled();
  expect(screen.getByRole('button', { name: /image only/i })).toBeEnabled();
  expect(screen.getByRole('button', { name: /^open files$/i })).toBeEnabled();
});

it('keeps a healthy clipboard bundle to one action and its menu, without inline fallbacks', () => {
  render(
    <PromptBundleCard
      bundle={model({ textCount: 2 })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
      onCopyMarkdown={vi.fn()}
      onCopyImage={vi.fn()}
      onOpenFiles={vi.fn()}
      onCopyPaths={vi.fn()}
    />,
  );
  expect(screen.queryByRole('button', { name: /markdown only/i })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^open files$/i })).not.toBeInTheDocument();
  expect(screen.getByText('Pictures 3, 4')).toBeInTheDocument();
  expect(screen.getByText('2 text blocks')).toBeVisible();
  expect(screen.queryByText(/excluded/)).not.toBeInTheDocument();
  expect(screen.getByText('1952 × 2300')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Copy options' }));
  expect(screen.getByRole('menuitem', { name: 'Open files' })).toBeEnabled();
});

it('keeps gaps in the picture range and exposes filenames on demand', () => {
  render(
    <PromptBundleCard
      bundle={model({ pictureNumbers: [1, 2, 3, 5, 7, 8, 9], filenames: ['Review.md', 'Review.png'] })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
    />,
  );
  expect(screen.getByText('Review.md')).not.toBeVisible();
  fireEvent.click(screen.getByText('Pictures 1–3, 5, 7–9'));
  expect(screen.getByText('Review.md')).toBeVisible();
  expect(screen.getByText('Review.png')).toBeVisible();
});

it('separates the saved export, the last Open action and the last copy', () => {
  const { rerender } = render(
    <PromptBundleCard
      bundle={model({ opened: 'folder' })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
    />,
  );
  expect(screen.getByText('Saved locally')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Export folder opened');
  rerender(
    <PromptBundleCard
      bundle={model({ outcome: 'files', state: 'copied' })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
    />,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Last copied: Files');
  rerender(
    <PromptBundleCard
      bundle={model({ artifactSessionId: undefined, pictureNumbers: [], screenshotCount: 0, textCount: 1 })}
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
    />,
  );
  expect(screen.queryByText('Saved locally')).not.toBeInTheDocument();
  expect(screen.queryByText(/First picture/)).not.toBeInTheDocument();
});

it('leaves an error to the dialog when the dialog already reports it', () => {
  render(
    <PromptBundleCard
      bundle={model({ state: 'error', error: 'Export failed' })}
      errorReported
      onCopyFresh={vi.fn()}
      onPrepareFreshFiles={vi.fn()}
    />,
  );
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

describe('row highlight states', () => {
  const card = () => screen.getByTestId('prompt-bundle-card');
  const renderCard = (bundle: PromptBundleCardModel) =>
    render(<PromptBundleCard bundle={bundle} onCopyFresh={vi.fn()} onPrepareFreshFiles={vi.fn()} />);

  it.each([
    [
      'an error',
      model({ state: 'error', error: 'No requested format was confirmed on the clipboard.' }),
      'error',
    ],
    ['a warning', model({ warning: 'A text block was intentionally excluded from this export.' }), 'warning'],
    ['file-only delivery', model({ delivery: 'file-only' }), 'warning'],
  ] as const)('marks %s with a steady tone', (_label, bundle, tone) => {
    renderCard(bundle);
    expect(card()).toHaveAttribute('data-tone', tone);
  });

  it('keeps a healthy bundle untoned and marks work in progress as busy', () => {
    const { rerender } = renderCard(model());
    expect(card()).not.toHaveAttribute('data-tone');
    expect(card()).toHaveAttribute('aria-busy', 'false');
    rerender(
      <PromptBundleCard
        bundle={model({ state: 'copying' })}
        onCopyFresh={vi.fn()}
        onPrepareFreshFiles={vi.fn()}
      />,
    );
    expect(card()).toHaveAttribute('aria-busy', 'true');
    expect(card()).toHaveAttribute('data-state', 'copying');
  });

  it.each(['copied', 'idle'] as const)(
    'acknowledges a copy that finishes as %s once, then settles',
    (state) => {
      vi.useFakeTimers();
      try {
        const props = { onCopyFresh: vi.fn(), onPrepareFreshFiles: vi.fn() };
        const { rerender } = render(<PromptBundleCard bundle={model({ state: 'copying' })} {...props} />);
        expect(card()).not.toHaveAttribute('data-celebrate');
        rerender(<PromptBundleCard bundle={model({ state, outcome: 'combined' })} {...props} />);
        expect(card()).toHaveAttribute('data-celebrate');
        act(() => vi.advanceTimersByTime(COPY_CELEBRATION_MS));
        expect(card()).not.toHaveAttribute('data-celebrate');
        expect(card()).toHaveAttribute('data-state', state);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('does not celebrate an already copied bundle or a copy that failed', () => {
    const props = { onCopyFresh: vi.fn(), onPrepareFreshFiles: vi.fn() };
    const reopened = render(
      <PromptBundleCard bundle={model({ state: 'copied', outcome: 'combined' })} {...props} />,
    );
    expect(card()).not.toHaveAttribute('data-celebrate');
    reopened.unmount();
    const failed = render(<PromptBundleCard bundle={model({ state: 'copying' })} {...props} />);
    failed.rerender(
      <PromptBundleCard bundle={model({ state: 'copied', error: 'Copy failed' })} {...props} />,
    );
    expect(card()).not.toHaveAttribute('data-celebrate');
  });

  it('does not replay a copy celebration after Open files, but celebrates a new copy of the same format', () => {
    const props = { onCopyFresh: vi.fn(), onPrepareFreshFiles: vi.fn() };
    const copied = model({ state: 'copied', outcome: 'combined' });
    const { rerender } = render(<PromptBundleCard bundle={copied} {...props} />);
    rerender(<PromptBundleCard bundle={{ ...copied, state: 'copying' }} {...props} />);
    rerender(<PromptBundleCard bundle={{ ...copied, opened: 'files' }} {...props} />);
    expect(card()).not.toHaveAttribute('data-celebrate');
    expect(screen.getByText('Files opened')).toBeInTheDocument();
    expect(screen.getByText('Last copied: Text + image')).toBeInTheDocument();
    rerender(<PromptBundleCard bundle={{ ...copied, state: 'copying', opened: 'files' }} {...props} />);
    rerender(<PromptBundleCard bundle={copied} {...props} />);
    expect(card()).toHaveAttribute('data-celebrate');
    // Interrupting the lap with another Open must not revive its old timer/state.
    rerender(<PromptBundleCard bundle={{ ...copied, state: 'copying' }} {...props} />);
    rerender(<PromptBundleCard bundle={{ ...copied, opened: 'files' }} {...props} />);
    expect(card()).not.toHaveAttribute('data-celebrate');
  });

  it.each([
    ['file-only', model({ delivery: 'file-only' })],
    ['warned', model({ warning: 'Use saved files.' })],
  ] as const)('preserves the %s tone during and after a fallback copy celebration', (_label, bundle) => {
    vi.useFakeTimers();
    try {
      const props = { onCopyFresh: vi.fn(), onPrepareFreshFiles: vi.fn() };
      const { rerender } = render(<PromptBundleCard bundle={{ ...bundle, state: 'copying' }} {...props} />);
      rerender(<PromptBundleCard bundle={{ ...bundle, state: 'copied', outcome: 'markdown' }} {...props} />);
      expect(card()).toHaveAttribute('data-celebrate');
      expect(card()).toHaveAttribute('data-tone', 'warning');
      expect(card()).toHaveClass('prompt-bundle-card');
      act(() => vi.advanceTimersByTime(COPY_CELEBRATION_MS));
      expect(card()).not.toHaveAttribute('data-celebrate');
      expect(card()).toHaveAttribute('data-tone', 'warning');
      // jsdom verifies the state hooks, not the animated CSS ring; inspect it in a browser.
    } finally {
      vi.useRealTimers();
    }
  });
});
