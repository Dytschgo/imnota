import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The service browser module is plain JavaScript.
import { boot } from '../../share-service/public/share-copy.js';
// @ts-expect-error The service page renderer is plain JavaScript.
import { sharePage } from '../../share-service/src/share-page.js';
import { clipboardContextHtml } from '../shared/clipboard-context.js';

const token = 'a'.repeat(43);

function renderShare(bundles: { number: number; imageFilename: string | null }[]) {
  const html = sharePage(
    {
      title: 'Checkout bugs',
      sender_name: 'Dylan',
      expires_at: '2026-09-29T12:00:00.000Z',
      has_archive: 0,
    },
    '<p>All prompts</p>',
    bundles
      .filter((bundle) => bundle.imageFilename)
      .map((bundle) => ({ filename: bundle.imageFilename, width: 10, height: 10 })),
    token,
    'https://app.imnota.xyz',
    bundles.map((bundle) => ({ ...bundle, markdownHtml: `<p>Prompt ${bundle.number}</p>` })),
    Date.parse('2026-09-28T12:00:00.000Z'),
  );
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  boot(document);
  return document.querySelector('[data-copy-status]')!;
}

function card(number: number) {
  return document.querySelector<HTMLElement>(`[data-bundle-number="${number}"]`)!;
}

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('share clipboard recovery', () => {
  it.each([
    ['markdown', '[data-copy-markdown]', 'Download Markdown'],
    ['bundle', '[data-copy-bundle]', 'Download Markdown and Download PNG'],
  ])('opens real downloads after %s copying fails', async (_kind, selector, named) => {
    vi.stubGlobal('ClipboardItem', undefined);
    const status = renderShare([{ number: 1, imageFilename: 'prompt-001.png' }]);
    card(1).querySelector<HTMLButtonElement>(selector)!.click();
    const menu = card(1).querySelector<HTMLDetailsElement>('details.copy-options')!;
    await vi.waitFor(() => {
      expect(status.textContent).toContain(named);
      expect(menu.open).toBe(true);
    });
    const downloads = [...menu.querySelectorAll<HTMLAnchorElement>('a[download]')].map((link) =>
      link.getAttribute('href'),
    );
    expect(downloads).toEqual([`/s/${token}/bundles/1/markdown`, `/s/${token}/assets/prompt-001.png`]);
    const error = card(1).querySelector<HTMLElement>('[data-copy-error]')!;
    expect(error.textContent).toContain(named);
    expect(error.hidden).toBe(false);
    expect(status.classList.contains('is-visible')).toBe(false);
    expect(card(1).classList.contains('is-copied')).toBe(false);
    expect(status.textContent).not.toContain('ZIP');
    expect(document.querySelector('[data-copy-bundle]')!.hasAttribute('aria-disabled')).toBe(false);
  });

  function useClipboard(markdown: string) {
    type Item = { parts: Record<string, Promise<Blob>> };
    const write = vi.fn<(items: Item[]) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly parts: Record<string, Promise<Blob>>) {}
      },
    );
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('.png')
          ? new Response(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), {
              headers: { 'Content-Type': 'image/png' },
            })
          : new Response(markdown, { headers: { 'Content-Type': 'text/markdown' } }),
      ),
    );
    vi.stubGlobal('location', {
      href: `https://app.imnota.xyz/s/${token}`,
      origin: 'https://app.imnota.xyz',
    });
    return write;
  }

  it('keeps the Markdown action and records the result only on the copied card', async () => {
    const write = useClipboard('# Prompt');
    const status = renderShare([
      { number: 1, imageFilename: null },
      { number: 2, imageFilename: null },
    ]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    card(2).querySelector<HTMLButtonElement>('[data-copy-bundle]')!.click();
    await vi.waitFor(() =>
      expect(status.textContent).toBe('Bundle 2 Markdown copied. Paste it into your coding agent.'),
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(card(2).classList.contains('is-copied')).toBe(true);
    expect(card(2).querySelector('[data-copy-bundle]')!.textContent).toBe('Copy Markdown');
    expect(card(2).querySelector('[data-copied-badge]')!.textContent).toContain('Last copied: Markdown');
    expect(Object.keys(write.mock.calls[0]![0][0]!.parts)).toEqual(['text/plain']);
    expect(card(2).querySelector('[data-copy-png]')).toBeNull();
    expect(card(1).classList.contains('is-copied')).toBe(false);
    expect(status.classList.contains('is-visible')).toBe(true);
    vi.advanceTimersByTime(4_000);
    expect(status.classList.contains('is-visible')).toBe(false);
    expect(status.textContent).toContain('Bundle 2 Markdown copied');
  });

  it('uses desktop rich formats and records an image-only fallback as a separate choice', async () => {
    const markdown = '# Prompt\nUse **this** <code> & "quotes".\r\n';
    const write = useClipboard(markdown);
    const status = renderShare([{ number: 1, imageFilename: 'prompt-001.png' }]);
    const bundle = card(1);
    const primary = bundle.querySelector<HTMLButtonElement>('[data-copy-bundle]')!;
    const badge = bundle.querySelector('[data-copied-badge]')!;
    primary.click();
    await vi.waitFor(() => expect(badge.textContent).toContain('Last copied: Text + image'));
    const rich = write.mock.calls[0]![0][0]!.parts;
    expect(Object.keys(rich).sort()).toEqual(['image/png', 'text/html', 'text/plain']);
    expect(await (await rich['text/plain']!).text()).toBe(markdown);
    expect(await (await rich['text/html']!).text()).toBe(clipboardContextHtml(markdown));
    expect(primary.textContent).toBe('Rich copy');

    const menu = bundle.querySelector<HTMLDetailsElement>('details.copy-options')!;
    const summary = menu.querySelector('summary')!;
    menu.open = true;
    const imageOnly = menu.querySelector<HTMLButtonElement>('[data-copy-png]')!;
    imageOnly.focus();
    imageOnly.click();
    await vi.waitFor(() => expect(status.textContent).toBe('Bundle image copied.'));
    expect(Object.keys(write.mock.calls[1]![0][0]!.parts)).toEqual(['image/png']);
    expect(badge.textContent).toContain('Last copied: Image');
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(summary);

    menu.open = true;
    summary.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });
});
