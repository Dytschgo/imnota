import fs from 'node:fs/promises';

// jest-dom matchers only apply to DOM nodes. Node-environment tests skip loading them.
if (typeof document !== 'undefined') await import('@testing-library/jest-dom/vitest');

// On macOS, sync() waits for the physical drive (F_FULLFSYNC), and parallel test workers queue
// behind each other until healthy tests time out. The default suite skips only that wait. Write
// order, renames, injected sync failures and closed-handle errors stay real. Linux, Windows and
// every platform-suite run (vitest.platform.config.ts) keep real flushes.
if (process.platform === 'darwin' && process.env.IMNOTA_REAL_FLUSH !== '1') {
  const handle = await fs.open(process.execPath, 'r');
  const prototype = Object.getPrototypeOf(handle) as typeof handle;
  await handle.close();
  prototype.sync = async function skipDriveWait(this: typeof handle) {
    if (this.fd < 0) throw Object.assign(new Error('EBADF: bad file descriptor, fsync'), { code: 'EBADF' });
  };
}

export {};
