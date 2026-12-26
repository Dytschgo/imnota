import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';

test('Windows timeout stops the portable process tree before accepting the launcher exit', async () => {
  const child = new EventEmitter();
  child.pid = 123;
  const directSignals = [];
  child.kill = (signal) => {
    directSignals.push(signal);
    child.emit('exit', null, signal);
  };
  const killer = new EventEmitter();
  const calls = [];
  const timers = [];
  const processHost = Object.assign(new EventEmitter(), { platform: 'win32' });
  const source = readFileSync(new URL('./walkthrough-child.mjs', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace('export function', 'function');
  const run = runInNewContext(`${source}\nrunWalkthroughChild`, {
    process: processHost,
    console,
    spawn: (command, args) => {
      calls.push([command, args]);
      return calls.length === 1 ? child : killer;
    },
    setTimeout: (callback) => {
      timers.push(callback);
      return callback;
    },
    clearTimeout() {},
  });
  let settled = false;
  const outcome = run('portable.exe', [], { timeoutMs: 100 });
  const failure = assert.rejects(outcome, (error) => {
    assert.equal(error.nativeChildOutcome.timedOut, true);
    assert.equal(error.nativeChildOutcome.pid, child.pid);
    return true;
  });
  void failure.then(() => {
    settled = true;
  });
  timers[0]();
  await Promise.resolve();
  assert.deepEqual(directSignals, []);
  assert.equal(calls[1]?.[0], 'taskkill');
  assert.deepEqual(Array.from(calls[1][1]), ['/T', '/F', '/PID', '123']);
  child.emit('exit', null, 'SIGKILL');
  await Promise.resolve();
  assert.equal(settled, false);
  killer.emit('close', 0);
  await failure;
  for (const signal of ['SIGINT', 'SIGTERM']) assert.equal(processHost.listenerCount(signal), 0);
});
