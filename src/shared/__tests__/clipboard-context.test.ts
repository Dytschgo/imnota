// @vitest-environment node
import { expect, it } from 'vitest';
import { clipboardContextHtml, clipboardPngDimensions } from '../clipboard-context';

function header(width: number, height: number) {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return 'data:image/png;base64,' + btoa(String.fromCharCode(...bytes));
}
it('reads dimensions before decoding and rejects oversized or damaged headers', () => {
  expect(clipboardPngDimensions(header(100, 200))).toEqual({ width: 100, height: 200 });
  expect(() => clipboardPngDimensions(header(100000, 100000))).toThrow(/too large/);
  expect(() => clipboardPngDimensions(header(0, 10))).toThrow(/invalid/);
  expect(() => clipboardPngDimensions('data:image/png;base64,aGVsbG8=')).toThrow(/could not be read/);
  expect(() => clipboardPngDimensions('file:///private.png')).toThrow(/invalid/);
});
it('escapes imported text into inert HTML without links or executable markup', () => {
  const html = clipboardContextHtml('<script>alert("x")</script> & [link](https://example.com)');
  expect(html).toContain('&lt;script&gt;');
  expect(html).not.toContain('<script>');
  expect(html).not.toContain('<a');
  expect(html).toContain('&amp;');
});
