import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { changedFiles, planTests, run } from './test-changed.mjs';

test('includes committed since the fork, staged, unstaged, renamed and untracked paths without ignored files', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'imnota-changes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const put = (name, text = 'one') => writeFileSync(join(cwd, name), text);
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  put('.gitignore', 'ignored\n');
  for (const f of ['old.ts', 'modified.ts', 'branch.ts']) put(f);
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  put('branch.ts', 'two');
  git('commit', '-qam', 'branch');
  assert.deepEqual(changedFiles(cwd), []);
  renameSync(join(cwd, 'old.ts'), join(cwd, 'new name.ts'));
  git('add', '-A');
  put('modified.ts', 'two');
  put('ignored');
  put('extra.ts');
  const local = ['extra.ts', 'modified.ts', 'new name.ts', 'old.ts'];
  assert.deepEqual(changedFiles(cwd), local);
  assert.deepEqual(changedFiles(cwd, base), ['branch.ts', ...local]);
  assert.throws(() => changedFiles(cwd, 'no-such-revision'));
  const blob = git('rev-parse', 'HEAD:branch.ts');
  execFileSync('git', ['update-index', '--index-info'], {
    cwd,
    input: '100644 ' + blob + ' 2\tconflict.ts\n',
  });
  assert.throws(() => changedFiles(cwd), /conflicts/);
});

const controller = 'src/renderer/export/prompt-export-controller-core';
const search = 'electron/project-search';
const script = 'scripts/ci-changes.test.mjs';

test('quick selection includes companion variants and edited tests, not the entire app', async () => {
  const { app, node, full } = await planTests([controller + '.ts', search + '.test.ts', script], true);
  assert.deepEqual(app, [search + '.test.ts', controller + '.sequence.test.ts', controller + '.test.ts']);
  assert.deepEqual(node, [script]);
  assert.equal(full, false);
});

test('quick edits without companions retain the relevant App feature and other consumers', async () => {
  const library = 'src/renderer/app/Library.tsx';
  const searchBarrel = 'src/renderer/search/index.ts';
  const quick = await planTests([library, searchBarrel], true);
  assert.equal(quick.full, false);
  assert.ok(quick.app.includes('src/renderer/App.library.test.tsx'));
  assert.ok(quick.app.includes('src/renderer/App.search.test.tsx'));
  assert.ok(!quick.app.includes('src/renderer/App.capture.test.tsx'));
  const related = await planTests([library, searchBarrel]);
  assert.ok(related.app.includes('src/renderer/App.capture.test.tsx'));
  for (const test of related.app.filter((f) => !f.startsWith('src/renderer/App.') && !f.startsWith('tests/')))
    assert.ok(quick.app.includes(test), test);
});

test('real graphs include indirect consumers, CSS readers and the separate share contract', async () => {
  const selected = await planTests([
    controller + '.ts',
    'src/renderer/export/prompt-bundles.css',
    'src/shared/clipboard-context.ts',
    'electron/mcp-stdio.ts',
    'src/shared/native-faults.ts',
    script,
  ]);
  assert.equal(selected.full, false);
  for (const f of [
    'src/renderer/App.test.tsx',
    controller + '.test.ts',
    'src/renderer/export/usePromptBundleController.test.tsx',
    'src/renderer/export/prompt-bundles.styles.test.ts',
  ])
    assert.ok(selected.app.includes(f), f);
  assert.ok(!selected.app.includes('electron/recently-deleted.test.ts'));
  assert.deepEqual(selected.node, [
    script,
    'scripts/imnota-mcp.test.mjs',
    'scripts/native-fault-contract.node.test.mjs',
  ]);
  assert.equal(selected.share, true);
});

test('a source-only edit still selects the scanner that checks Settings references', async () => {
  const selected = await planTests(['src/renderer/inspector/SourceInfoSection.tsx']);
  assert.ok(selected.app.includes('tests/settings-references.test.ts'));
});

test('prose, raw filesystem readers and independent service checks have explicit routes', async () => {
  const docs = await planTests(['AGENTS.md', 'docs/development.md']);
  assert.equal(docs.full, false);
  assert.deepEqual(docs.docs, ['AGENTS.md', 'docs/development.md']);
  assert.deepEqual(docs.node, ['scripts/installer-lifecycle.test.mjs']);
  assert.equal((await planTests(['share-service/package.json'])).share, true);
});

test('deleted or unclassified files and test infrastructure broaden even in mixed quick requests', async () => {
  for (const path of [
    'src/renderer/removed.ts',
    'vitest.config.ts',
    'package.json',
    'src/test/setup.ts',
    'pnpm-lock.yaml',
  ]) {
    assert.equal((await planTests([path, script], true)).full, true, path);
  }
});

test('failed and interrupted commands never return success', () => {
  assert.throws(() => run(['-e', 'process.exit(7)']), /7/);
  if (process.platform !== 'win32')
    assert.throws(() => run(['-e', "process.kill(process.pid,'SIGTERM')"]), /SIGTERM/);
});

test('CLI plans untracked edits without executing them and reports a real failing check', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'imnota-test-plan-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('./test-changed.mjs', import.meta.url));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env });
  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'base',
    ],
    { cwd },
  );
  assert.match(invoke('--list').stdout, /No tests ran/);
  assert.notEqual(invoke().status, 0);
  assert.notEqual(invoke('--since', 'invalid-revision', 'src/explicit.ts').status, 0);
  mkdirSync(join(cwd, 'scripts'));
  writeFileSync(join(cwd, 'scripts', 'broken.test.mjs'), "throw new Error('intentional selection failure')");
  const preview = invoke('--list');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /node --test scripts\/broken\.test\.mjs/);
  assert.doesNotMatch(preview.stdout, /intentional selection failure/);
  const result = invoke();
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /intentional selection failure/);
});
