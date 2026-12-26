import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

test('checks for a due backup at startup and again long before a full backup interval passes', async () => {
  const source = (await fsp.readFile(new URL('../src/server.js', import.meta.url), 'utf8')).replace(
    /^import .*;\n/gm,
    '',
  );
  const timers = [];
  const backups = [];
  const config = { port: 3000, backupIntervalMs: 86_400_000, cleanupIntervalMs: 43_200_000 };
  const service = {
    db: {},
    config,
    app: {
      listen() {
        return {};
      },
    },
  };
  await vm.runInNewContext(`(async()=>{${source}})()`, {
    createService: () => service,
    cleanupExpired: async () => ({}),
    reconcileArtifacts: async () => ({}),
    backupMetadata: async (options) => {
      backups.push(options);
      return {};
    },
    setInterval: (callback, interval) => {
      timers.push({ callback, interval });
      return { unref() {} };
    },
    console: { log() {}, error() {} },
    process: { once() {} },
  });
  assert.equal(backups.length, 1);
  assert.equal(backups[0].onlyIfDue, true);
  assert.equal(timers.length, 2);
  assert.deepEqual(
    timers.map((timer) => timer.interval),
    [config.cleanupIntervalMs, 3_600_000],
  );
  for (const timer of timers) timer.callback();
  await Promise.resolve();
  assert.equal(backups.length, 2);
  assert.equal(backups[1].onlyIfDue, true);
});
