// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertDecodableDimensions,
  assertDecodableImageFile,
  MAX_DECODED_PIXELS,
  readImageDimensions,
} from './image-dimensions.js';

const dimensions = (bytes: Buffer) =>
  readImageDimensions(async (offset, length) => bytes.subarray(offset, offset + length));

function jpeg(width: number, height: number, segments: Buffer[] = [], marker = 0xc0) {
  const frame = Buffer.from([0xff, marker, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments, frame]);
}
function segment(marker: number, length: number) {
  const bytes = Buffer.alloc(2 + length, 0xff);
  bytes[1] = marker;
  bytes.writeUInt16BE(length, 2);
  return bytes;
}
function webp(chunk: string, fill: (bytes: Buffer) => void) {
  const bytes = Buffer.alloc(40);
  bytes.write('RIFF', 0, 'latin1');
  bytes.write('WEBP', 8, 'latin1');
  bytes.write(chunk, 12, 'latin1');
  fill(bytes);
  return bytes;
}

describe('image header dimensions', () => {
  it('reads JPEG frames past large metadata, tables, fill bytes and progressive markers', async () => {
    expect(await dimensions(jpeg(640, 480))).toEqual({ width: 640, height: 480 });
    const metadata = [segment(0xe1, 65_535), segment(0xe2, 65_535), segment(0xc4, 300), Buffer.from([0xff])];
    expect(await dimensions(jpeg(65_535, 12, metadata, 0xc2))).toEqual({ width: 65_535, height: 12 });
  });

  it('reads each WebP header form', async () => {
    expect(
      await dimensions(
        webp('VP8X', (bytes) => {
          bytes.writeUIntLE(20_000 - 1, 24, 3);
          bytes.writeUIntLE(30_000 - 1, 27, 3);
        }),
      ),
    ).toEqual({ width: 20_000, height: 30_000 });
    expect(
      await dimensions(
        webp('VP8L', (bytes) => {
          bytes[20] = 0x2f;
          bytes.writeUInt32LE(((16_383 - 1) | ((9_000 - 1) << 14)) >>> 0, 21);
        }).subarray(0, 26), // The smallest lossless files end before 30 bytes.
      ),
    ).toEqual({ width: 16_383, height: 9_000 });
    expect(
      await dimensions(
        webp('VP8 ', (bytes) => {
          bytes.writeUIntBE(0x9d012a, 23, 3);
          bytes.writeUInt16LE(800 | 0x4000, 26);
          bytes.writeUInt16LE(600, 28);
        }),
      ),
    ).toEqual({ width: 800, height: 600 });
  });

  it.each([
    ['empty', Buffer.alloc(0)],
    ['unknown', Buffer.from('GIF89a not supported here, but long enough to read')],
    ['truncated PNG', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])],
    ['truncated JPEG frame', jpeg(10, 10).subarray(0, 8)],
    ['JPEG without a frame', Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, 16), segment(0xda, 8)])],
    ['JPEG with a zero-length segment', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])],
    ['truncated WebP', webp('VP8X', () => undefined).subarray(0, 20)],
  ])('leaves a %s header to the decoder', async (_name, bytes) => {
    expect(await dimensions(bytes)).toBeUndefined();
  });

  it.each([
    ['fill bytes', Buffer.alloc(5000, 0xff)],
    ['stray bytes between segments', Buffer.concat([segment(0xe0, 16), Buffer.alloc(5000, 0x20)])],
    ['a stuffed zero', Buffer.from([0xff, 0x00])],
    ['a segment with an impossible length', Buffer.from([0xff, 0xfe, 0, 0])],
  ])('finds an oversized JPEG frame behind %s, as decoders do', async (_name, padding) => {
    expect(await dimensions(jpeg(65_535, 65_535, [padding]))).toEqual({ width: 65_535, height: 65_535 });
  });

  it.each([
    ['fill bytes', () => 0xff],
    ['stray bytes', () => 0x20],
    ['empty comments', (offset: number) => [0xff, 0xfe, 0, 2][(offset - 2) % 4]],
  ])('refuses a JPEG whose header is an endless run of %s', async (_name, byte) => {
    let reads = 0;
    const size = await readImageDimensions(async (offset, length) => {
      reads++;
      return Buffer.from(
        Array.from({ length }, (_, index) =>
          offset + index < 2 ? [0xff, 0xd8][offset + index] : byte(offset + index),
        ),
      );
    });
    expect(size).toBe('unverifiable');
    expect(reads).toBeLessThan(5000);
    expect(() => assertDecodableDimensions(size, 'image.jpg')).toThrow('image.jpg has a JPEG header');
  });

  it('leaves a folder to the decoder on every platform', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-dimensions-'));
    try {
      await expect(assertDecodableImageFile(root, 'folder.png')).resolves.toBeUndefined();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('accepts every size up to the canvas limit, including long narrow screenshots', () => {
    for (const size of [undefined, { width: 100, height: 30_000 }, { width: 16_384, height: 16_384 }])
      expect(() => assertDecodableDimensions(size, 'image.png')).not.toThrow();
    expect(16_384 * 16_384).toBe(MAX_DECODED_PIXELS);
    expect(() => assertDecodableDimensions({ width: 16_385, height: 16_384 }, 'image.png')).toThrow(
      'image.png is 16385 × 16384 pixels',
    );
  });
});
