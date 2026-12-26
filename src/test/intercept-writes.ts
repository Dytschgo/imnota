import fs from 'node:fs/promises';
import path from 'node:path';
import { vi } from 'vitest';

/** Observe each mutating filesystem step in order. `step` may throw to stop the process there. */
export function interceptWrites(step: (label: string) => void) {
  const open = fs.open.bind(fs);
  const rename = fs.rename.bind(fs);
  const mkdir = fs.mkdir.bind(fs);
  const rm = fs.rm.bind(fs);
  const unlink = fs.unlink.bind(fs);
  const name = (target: unknown) =>
    path
      .basename(String(target))
      .replace(/\.tmp-.*/, '.tmp')
      .replace(/^txn-.*/, 'txn');
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const writes = args[1] === 'wx';
    if (writes) step(`create ${name(args[0])}`);
    const handle = await open(...args);
    const writeFile = handle.writeFile.bind(handle);
    handle.writeFile = async (...content: Parameters<typeof handle.writeFile>) => {
      step(`write ${name(args[0])}`);
      return writeFile(...content);
    };
    // Only the order matters here. Physical flushes are covered by the other transaction tests.
    handle.sync = async () => step(`flush ${name(args[0])}`);
    return handle;
  });
  vi.spyOn(fs, 'rename').mockImplementation(async (...args) => {
    step(`rename ${name(args[1])}`);
    return rename(...args);
  });
  vi.spyOn(fs, 'mkdir').mockImplementation((async (...args: Parameters<typeof mkdir>) => {
    step(`mkdir ${name(args[0])}`);
    return mkdir(...args);
  }) as typeof fs.mkdir);
  vi.spyOn(fs, 'rm').mockImplementation(async (...args) => {
    step(`remove ${name(args[0])}`);
    return rm(...args);
  });
  vi.spyOn(fs, 'unlink').mockImplementation(async (...args) => {
    // Temporary-file cleanup after a completed rename always finds nothing.
    if (!String(args[0]).includes('.tmp-')) step(`unlink ${name(args[0])}`);
    return unlink(...args);
  });
}
