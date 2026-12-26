// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProjectWatchEvent } from '../src/shared/workflow-bridge.js';
import { emptyProject } from '../src/shared/utils.js';
import { ProjectWatchManager, projectRevisionForSource } from './project-watch.js';

const managers: ProjectWatchManager[] = [];
const temporary: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const manager of managers.splice(0)) manager.stopAll();
  await Promise.all(temporary.splice(0).map((item) => fs.rm(item, { recursive: true, force: true })));
});

async function fixture(silent: boolean) {
  const projectPath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-watch-start-')));
  temporary.push(projectPath);
  const project = emptyProject('Watch', '');
  const file = path.join(projectPath, 'project.json');
  await fs.writeFile(file, JSON.stringify(project));
  const events: ProjectWatchEvent[] = [];
  let listener: (eventType: string, filename: string | Buffer | null) => void = () => undefined;
  const reads: Array<Promise<string>> = [];
  /** Every file operation the manager awaits, so a slow disk cannot end a test early. */
  const work: Array<Promise<unknown>> = [];
  const track = <T>(operation: Promise<T>) => {
    work.push(operation.catch(() => undefined));
    return operation;
  };
  if (silent) {
    const stat = fs.stat.bind(fs);
    vi.spyOn(fs, 'stat').mockImplementation(((target: string) => track(stat(target))) as typeof fs.stat);
  }
  const manager = new ProjectWatchManager({
    // A silent watch models the interval before the operating system starts delivering events.
    ...(silent
      ? {
          createWatch: (_target, next) => {
            listener = next;
            return { close: () => undefined, on: () => undefined };
          },
        }
      : {}),
    readProjectSource: (directory) => {
      const read = fs.readFile(path.join(directory, 'project.json'), 'utf8');
      reads.push(read);
      return track(read);
    },
    readWatchedFile: (target) => track(fs.readFile(target).catch(() => null)),
    loadSnapshot: async () => ({ projectPath, project, thumbnails: {}, recoveryFound: false }),
    saveProject: async () => {
      throw new Error('unused');
    },
    emit: (event) => events.push(event),
  });
  managers.push(manager);
  /** Run every due timer, then let the file operations it started settle. */
  const settle = async () => {
    for (let count = -1; count !== work.length;) {
      count = work.length;
      await vi.advanceTimersByTimeAsync(2_000);
      await Promise.all(work);
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  return {
    projectPath,
    project,
    file,
    events,
    manager,
    settle,
    readCount: () => reads.length,
    change: () => listener('rename', 'project.json'),
  };
}

const external = JSON.stringify({ external: true });

it('reports an edit made before the operating system delivers watch events', async () => {
  const watch = await fixture(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await watch.manager.start(watch.projectPath);
  await fs.writeFile(watch.file, external);
  await watch.settle();
  expect(watch.events).toEqual([
    expect.objectContaining({
      kind: 'external-change',
      changedPaths: ['project.json'],
      projectRevision: projectRevisionForSource(external),
    }),
  ]);
});

it('stays quiet when nothing changed or only the app wrote', async () => {
  const watch = await fixture(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await watch.manager.start(watch.projectPath);
  await watch.settle();
  expect(watch.events).toEqual([]);

  const second = await fixture(true);
  await second.manager.start(second.projectPath);
  const own = JSON.stringify({ own: true });
  await fs.writeFile(second.file, own);
  second.manager.recordSelfWrite(second.file, own);
  await second.settle();
  expect(second.events).toEqual([]);
});

it('does not report the same edit twice when its event also arrives', async () => {
  const watch = await fixture(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await watch.manager.start(watch.projectPath);
  await fs.writeFile(watch.file, external);
  watch.change();
  await watch.settle();
  expect(watch.events).toHaveLength(1);
});

it('does not read or report after the watch stops', async () => {
  const watch = await fixture(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await watch.manager.start(watch.projectPath);
  await fs.writeFile(watch.file, external);
  watch.manager.stopAll();
  expect(vi.getTimerCount()).toBe(0);
  await watch.settle();
  expect(watch.events).toEqual([]);
  expect(watch.readCount()).toBe(1);
});

it('reports an immediate edit with the real watcher', async () => {
  // Real macOS watches lost about half of these edits before the startup check.
  const watches = await Promise.all(Array.from({ length: 12 }, () => fixture(false)));
  await Promise.all(
    watches.map(async (watch) => {
      await watch.manager.start(watch.projectPath);
      await fs.writeFile(`${watch.file}.tmp-edit`, external);
      await fs.rename(`${watch.file}.tmp-edit`, watch.file);
    }),
  );
  await vi.waitFor(
    () =>
      expect(
        watches.filter((watch) =>
          watch.events.some(
            (event) =>
              event.kind === 'external-change' &&
              event.projectRevision === projectRevisionForSource(external),
          ),
        ),
      ).toHaveLength(12),
    { timeout: 4_000, interval: 25 },
  );
});
