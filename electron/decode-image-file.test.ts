// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { annotationImageSize, decodeImageFile } from './decode-image-file.js';

const { createFromBuffer } = vi.hoisted(() => ({ createFromBuffer: vi.fn((bytes: Buffer) => bytes) }));
vi.mock('electron', () => ({ nativeImage: { createFromBuffer } }));

it('decodes the chosen file, not a neighbouring @2x file', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-decode-'));
  try {
    await fs.writeFile(path.join(directory, 'shot.png'), 'chosen');
    await fs.writeFile(path.join(directory, 'shot@2x.png'), 'neighbour');
    const { bytes } = await decodeImageFile(path.join(directory, 'shot.png'), 'shot.png');
    expect(bytes.toString()).toBe('chosen');
    expect(createFromBuffer).toHaveBeenCalledWith(Buffer.from('chosen'));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

it.each([
  ['a new @2x import', '001-shot@2x.png', { width: 400, height: 320 }, { width: 400, height: 320 }],
  ['an earlier @2x import', '001-shot@2x.png', { width: 200, height: 160 }, { width: 200, height: 160 }],
  [
    'an odd-sized earlier import',
    '001-shot@2x.png',
    { width: 201, height: 160 },
    { width: 201, height: 160 },
  ],
  ['an unrelated recorded size', '001-shot@2x.png', { width: 50, height: 50 }, { width: 400, height: 320 }],
  ['an ordinary file', '001-shot.png', { width: 200, height: 160 }, { width: 400, height: 320 }],
])('keeps the annotation size of %s', (_label, filename, recorded, expected) => {
  expect(annotationImageSize(filename, recorded, { width: 400, height: 320 })).toEqual(expected);
});
