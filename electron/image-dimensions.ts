import fs from 'node:fs/promises';
import { PNG_HEADER_BYTES, readPngHeader } from '../src/shared/png.js';

export interface ImageDimensions {
  width: number;
  height: number;
}
/** Returns up to `length` bytes at `offset`; shorter only at the end of the image. */
type ReadBytes = (offset: number, length: number) => Promise<Buffer>;

/**
 * Chromium cannot create a canvas above this area, so a larger image could not be annotated
 * or exported. Decoding one would first allocate more than 1 GiB in the main process.
 */
export const MAX_DECODED_PIXELS = 268_435_456;
const MAX_JPEG_SEGMENTS = 4096;
const JPEG_CHUNK_BYTES = 4096;
/** Far more stray or fill bytes than a camera or editor writes, but quick to read. */
const MAX_JPEG_PADDING_BYTES = 1_048_576;

/** A JPEG whose frame header could not be reached within the limits above. */
type HeaderResult = ImageDimensions | 'unverifiable' | undefined;

/**
 * Find the frame header the way decoders do: they skip stray bytes, fill bytes and stuffed
 * zeros between segments, so stopping at one would let an oversized image past this check.
 */
async function jpegDimensions(read: ReadBytes): Promise<HeaderResult> {
  let offset = 2;
  let padding = 0;
  for (let segment = 0; segment < MAX_JPEG_SEGMENTS; segment++) {
    let header = await read(offset, 9);
    while (header.length >= 2 && (header[0] !== 0xff || header[1] === 0xff || header[1] === 0)) {
      const chunk = await read(offset, JPEG_CHUNK_BYTES);
      let skip = 0;
      while (
        skip + 1 < chunk.length &&
        (chunk[skip] !== 0xff || chunk[skip + 1] === 0xff || chunk[skip + 1] === 0)
      )
        skip++;
      offset += skip;
      padding += skip;
      if (skip === 0) return undefined;
      if (padding > MAX_JPEG_PADDING_BYTES) return 'unverifiable';
      header = await read(offset, 9);
    }
    if (header.length < 4) return undefined;
    const marker = header[1];
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2; // Standalone markers carry no length.
      continue;
    }
    // Image data or the end of the file arrived without a frame header.
    if (marker === 0xda || marker === 0xd9) return undefined;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return header.length === 9
        ? { height: header.readUInt16BE(5), width: header.readUInt16BE(7) }
        : undefined;
    // A length below 2 is invalid. Decoders continue after the length field.
    offset += 2 + Math.max(2, header.readUInt16BE(2));
  }
  return 'unverifiable';
}

function webpDimensions(header: Buffer): ImageDimensions | undefined {
  if (header.length < 25) return undefined;
  const chunk = header.toString('latin1', 12, 16);
  if (chunk === 'VP8X' && header.length >= 30)
    return { width: header.readUIntLE(24, 3) + 1, height: header.readUIntLE(27, 3) + 1 };
  if (chunk === 'VP8L' && header[20] === 0x2f) {
    const bits = header.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ' && header.length >= 30 && header.readUIntBE(23, 3) === 0x9d012a)
    return { width: header.readUInt16LE(26) & 0x3fff, height: header.readUInt16LE(28) & 0x3fff };
  return undefined;
}

/** Declared size of a PNG, JPEG or WebP image, or undefined when its header is not recognised. */
export async function readImageDimensions(read: ReadBytes): Promise<HeaderResult> {
  const header = await read(0, PNG_HEADER_BYTES);
  const png = readPngHeader(header);
  if (png) return { width: png.width, height: png.height };
  if (header.length >= 2 && header[0] === 0xff && header[1] === 0xd8) return jpegDimensions(read);
  if (header.toString('latin1', 0, 4) === 'RIFF' && header.toString('latin1', 8, 12) === 'WEBP')
    return webpDimensions(header);
  return undefined;
}

/** Refuse a declared oversized image. An unrecognised header is left to the decoder to judge. */
export function assertDecodableDimensions(size: HeaderResult, name: string): void {
  if (size === 'unverifiable')
    throw new Error(
      `${name} has a JPEG header that is too complex to check safely. Save it again in an image editor and try once more. The original file was not changed.`,
    );
  if (!size || size.width * size.height <= MAX_DECODED_PIXELS) return;
  throw new Error(
    `${name} is ${size.width} × ${size.height} pixels, which is too large to open safely. Resize it to at most 268 million pixels and try again. The original file was not changed.`,
  );
}

/** Check a file's header before a native decoder allocates memory for its pixels. */
export async function assertDecodableImageFile(filePath: string, name: string): Promise<void> {
  // The decoder that follows reports a missing or unreadable file.
  const handle = await fs.open(filePath, 'r').catch(() => null);
  if (!handle) return;
  let size: HeaderResult;
  try {
    // macOS and Linux can open a folder, but not read it.
    if (!(await handle.stat()).isFile()) return;
    size = await readImageDimensions(async (offset, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    });
  } finally {
    await handle.close();
  }
  assertDecodableDimensions(size, name);
}
