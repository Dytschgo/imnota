import { describe, expect, it } from 'vitest';
import { describeBundleDelivery, describeCopyDelivery, describeCopyMessage } from './clipboard-delivery';

describe('clipboard variant reporting', () => {
  it('capitalizes an image-only confirmation', () => {
    expect(
      describeCopyDelivery('rich', { files: false, text: false, html: false, image: true }, true).warning,
    ).toMatch(/^Image was confirmed/);
  });
  it('reports a complete macOS Files + text onboarding copy', () => {
    expect(
      describeCopyDelivery('files-rich', { files: true, text: true, html: false, image: false }, true, 'mac'),
    ).toEqual({
      outcome: 'files-text',
      warning:
        'Files and Markdown were confirmed on the clipboard. The receiving app chooses which of these formats it pastes.',
    });
  });

  it('reports rich formats without claiming receiver behavior', () => {
    expect(describeCopyDelivery('rich', { text: true, html: true, image: true, files: false }, true)).toEqual(
      { outcome: 'combined' },
    );
    expect(describeCopyMessage('rich', { text: true, html: true, image: true, files: false })).toMatch(
      /may paste only one format/i,
    );
  });

  it('reports exact file-list readback separately from plain paths', () => {
    expect(
      describeCopyDelivery('files', { text: false, html: false, image: false, files: true }, true),
    ).toMatchObject({
      outcome: 'files',
      warning: expect.stringMatching(/receiving app.*decides/i),
    });
    expect(
      describeCopyDelivery('files', { text: false, html: false, image: false, files: false }, true),
    ).toEqual({ warning: expect.stringContaining('Copy file paths') });
  });

  it('lists every confirmed files-rich representation without promising a combined paste', () => {
    const placed = { text: true, html: true, image: true, files: true };
    expect(describeCopyDelivery('files-rich', placed, true)).toMatchObject({
      outcome: 'files',
      warning: expect.stringMatching(/files, Markdown, HTML and image.*chooses/i),
    });
    expect(describeCopyMessage('files-rich', placed)).toMatch(/may choose only one representation/i);
  });

  it('points partial rich copies at exact separate fallbacks', () => {
    expect(
      describeCopyDelivery('rich', { text: true, html: true, image: false, files: false }, true),
    ).toMatchObject({
      outcome: 'markdown',
      warning: expect.stringMatching(/Image was not confirmed.*Copy image only or Open files/i),
    });
    expect(
      describeCopyDelivery('rich', { text: false, html: false, image: true, files: false }, true),
    ).toMatchObject({
      outcome: 'image',
      warning: expect.stringMatching(/Markdown was not confirmed.*Copy Markdown only or Open files/i),
    });
    expect(
      describeCopyDelivery('rich', { text: false, html: false, image: false, files: false }, true),
    ).toEqual({
      warning: expect.stringMatching(
        /Markdown and image were not confirmed.*Copy Markdown only, Copy image only, or Open files/,
      ),
    });
  });

  it('does not claim Markdown + image when read-back fails', () => {
    expect(describeCopyDelivery('rich', undefined, true)).toEqual({
      warning: expect.stringMatching(
        /could not be confirmed.*Copy Markdown only, Copy image only, or Open files/,
      ),
    });
    expect(describeCopyMessage('rich', { text: true, html: true, image: false, files: false })).toMatch(
      /Image was not confirmed/i,
    );
    expect(describeCopyMessage('rich', { text: false, html: false, image: true, files: false })).toMatch(
      /Markdown was not confirmed/i,
    );
  });
});

describe('bundle copy results', () => {
  const files = { files: true, text: false, html: false, image: false };
  it('keeps confirmed file copies quiet without hiding a missing format', () => {
    expect(describeBundleDelivery('files', files, true)).toEqual({ outcome: 'files' });
    expect(describeBundleDelivery('files', { ...files, files: false }, true).warning).toContain('Open files');
    expect(describeBundleDelivery('files', undefined, true).warning).toContain('could not be confirmed');
    expect(describeBundleDelivery('files-rich', files, true, 'mac').warning).toBeTruthy();
  });
  it('distinguishes Mac Files + text from a partial Windows rich copy', () => {
    const mac = { ...files, text: true };
    expect(describeBundleDelivery('files-rich', mac, true, 'mac')).toEqual({ outcome: 'files-text' });
    expect(describeBundleDelivery('files-rich', mac, true, 'windows').warning).toBeTruthy();
    expect(
      describeBundleDelivery('files-rich', { ...mac, html: true, image: true }, true, 'windows'),
    ).toEqual({ outcome: 'files-rich' });
  });
});
