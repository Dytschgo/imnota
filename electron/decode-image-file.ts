import { nativeImage, type NativeImage } from 'electron';
import fs from 'node:fs/promises';
import { assertDecodableImageFile } from './image-dimensions.js';

/**
 * Decode exactly this file at its own pixel size. `nativeImage.createFromPath` would also load a
 * neighbouring `name@2x.png`, and it halves the size of a file that is itself named that way.
 */
export async function decodeImageFile(
  filePath: string,
  name: string,
): Promise<{ image: NativeImage; bytes: Buffer }> {
  await assertDecodableImageFile(filePath, name);
  const bytes = await fs.readFile(filePath);
  return { image: nativeImage.createFromBuffer(bytes), bytes };
}

interface Size {
  width: number;
  height: number;
}

/**
 * The size a stored screenshot's annotations use. Earlier versions recorded `name@2x.png` at half its
 * pixels and placed annotations in that space, so keep it or existing redactions would move.
 */
export function annotationImageSize(storedFilename: string, recorded: Size, decoded: Size): Size {
  const scale = Number(/@(\d+(?:\.\d+)?)x\.[a-z]+$/i.exec(storedFilename)?.[1] ?? 1);
  const matches = (full: number, stored: number) => Math.abs(full / scale - stored) <= 1;
  return scale > 0 &&
    scale !== 1 &&
    matches(decoded.width, recorded.width) &&
    matches(decoded.height, recorded.height)
    ? recorded
    : decoded;
}
