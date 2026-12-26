// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { WINDOW_CAPTURE_UNAVAILABLE_MESSAGE } from '../src/shared/capture.js';
import { syntheticCaptureColor } from './capture-smoke-contract.js';

const smoke = readFileSync(new URL('./capture-smoke.ts', import.meta.url), 'utf8');
const windowCheck = smoke.match(
  /await overlay\.click\(\{ selector: '\[data-mode="window"\]' \}\);([\s\S]+?)await overlay\.click\(\{ selector: '\[data-mode="region"\]' \}\);/,
)![1];

it.each(['Drag to select an area', '', null])(
  'does not accept an unchanged or missing instruction as Window availability: %s',
  async (text) => {
    const check = runInNewContext(`(async () => { ${windowCheck} })()`, {
      WINDOW_CAPTURE_UNAVAILABLE_MESSAGE,
      overlay: {
        evaluate: (source: string) =>
          runInNewContext(source, {
            document: { querySelector: () => (text === null ? null : { textContent: text }) },
            requestAnimationFrame: (callback: () => void) => callback(),
            Date: {
              now: (() => {
                let time = 0;
                return () => (time += 5001);
              })(),
            },
          }),
        waitFor: async (locator: { selector: string; text: string; exact: boolean }) => {
          if (locator.text !== text || !locator.exact || locator.selector !== '.capture-instruction')
            throw new Error('Window mode did not receive the native window list.');
        },
      },
    });
    await expect(check).rejects.toThrow(/Window mode/);
  },
);

it('accepts the exact unavailable-window feedback', async () => {
  await expect(
    runInNewContext(`(async () => { ${windowCheck} })()`, {
      WINDOW_CAPTURE_UNAVAILABLE_MESSAGE,
      overlay: {
        evaluate: (source: string) =>
          runInNewContext(source, {
            document: { querySelector: () => ({ textContent: WINDOW_CAPTURE_UNAVAILABLE_MESSAGE }) },
          }),
        waitFor: async (locator: { text: string; exact: boolean }) => {
          expect(locator.text).toBe(WINDOW_CAPTURE_UNAVAILABLE_MESSAGE);
          expect(locator.exact).toBe(true);
        },
      },
    }),
  ).resolves.toBeUndefined();
});

it('the synthetic source pixels distinguish crops at different coordinates', () => {
  const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8');
  const bitmapCode = main.match(
    /\.map\(\(display, displayIndex\) => \{([\s\S]*?)return \{\s*display_id:/,
  )![1];
  const bitmap = runInNewContext(`(() => { ${bitmapCode} return bitmap; })()`, {
    Buffer,
    width: 32,
    height: 32,
    displayIndex: 0,
    syntheticCaptureColor,
  }) as Buffer;
  const crop = (x: number, y: number) =>
    Buffer.concat(
      Array.from({ length: 8 }, (_, row) =>
        bitmap.subarray(((y + row) * 32 + x) * 4, ((y + row) * 32 + x + 8) * 4),
      ),
    );
  expect(crop(4, 4).equals(crop(5, 4))).toBe(false);
  expect(crop(4, 4).equals(crop(4, 5))).toBe(false);
});
