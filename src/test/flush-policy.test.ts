// @vitest-environment node
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import platformConfig from '../../vitest.platform.config';

const skipped = process.platform === 'darwin' && process.env.IMNOTA_REAL_FLUSH !== '1';

it('keeps real disk flushes in the platform suite on every operating system', () => {
  expect(platformConfig.test?.env).toMatchObject({ IMNOTA_REAL_FLUSH: '1' });
});

it('skips the drive wait only in the default macOS suite', async () => {
  const handle = await fs.open(fileURLToPath(import.meta.url), 'r');
  try {
    expect(handle.sync.name === 'skipDriveWait').toBe(skipped);
  } finally {
    await handle.close();
  }
});

it('still rejects a flush after the handle is closed', async () => {
  const handle = await fs.open(fileURLToPath(import.meta.url), 'r');
  await handle.close();
  await expect(handle.sync()).rejects.toMatchObject({ code: 'EBADF' });
});
