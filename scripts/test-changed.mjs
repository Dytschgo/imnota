import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, readdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const usage = `corepack pnpm test:changed [--list] [--since <ref> | <files...>]
  Follow Vitest imports from local edits. Use test:quick for nearby tests first.
  --list prints the plan without running tests. Explicit files replace Git discovery.
  --since includes commits from the merge base with the given local ref.
  Local feedback only. Run corepack pnpm test before merging behavior changes.`;

const portable = (file) => file.split(sep).join('/');
const local = (file) => portable(relative(process.cwd(), resolve(file)));
const sorted = (files) => [...new Set(files)].sort();

export function changedFiles(cwd, since) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  if (git('ls-files', '-u', '-z')) throw new Error('Resolve Git conflicts before selecting tests.');
  const base =
    since === undefined
      ? 'HEAD'
      : git(
          'merge-base',
          'HEAD',
          git('rev-parse', '--verify', '--end-of-options', since + '^{commit}').trim(),
        ).trim();
  const diff = (...args) => git('diff', '--name-only', '-z', '--no-ext-diff', '--no-renames', ...args, '--');
  const paths = diff('--cached', base) + diff() + git('ls-files', '--others', '--exclude-standard', '-z');
  return sorted(paths.split('\0').filter(Boolean));
}

// These tests read files directly, so their dependencies are invisible to Vitest.
const readers = new Map([
  ['src/renderer/export/prompt-bundles.css', 'src/renderer/export/prompt-bundles.styles.test.ts'],
  ['src/renderer/components/modal.css', 'src/renderer/export/PromptBundlePreview.test.tsx'],
  ['src/renderer/styles.css', 'src/renderer/settings/light-theme-tokens.test.ts'],
  ['electron/mcp-stdio.ts', 'scripts/imnota-mcp.test.mjs'],
  ['src/shared/native-faults.ts', 'scripts/native-fault-contract.node.test.mjs'],
  ['scripts/imnota-mcp.mjs', 'scripts/package-files.test.mjs'],
  ['scripts/native-fault-catalog.mjs', 'electron/native-fault-catalog-sync.test.ts'],
  ...['development', 'user-guide', 'nightly-builds', 'release-readiness'].map((name) => [
    'docs/' + name + '.md',
    'scripts/installer-lifecycle.test.mjs',
  ]),
]);

function companions(file, tests) {
  const dir = dirname(file);
  const prefix = basename(file).replace(/\.[^.]+$/, '') + '.';
  return tests.filter(
    (test) =>
      (dirname(test) === dir || dirname(test) === dir + '/__tests__') && basename(test).startsWith(prefix),
  );
}

// Every App suite imports the shell. For quick feedback on a feature without
// companions, prefer its integration suite if Vitest confirms the dependency.
// Always retain other related tests and fall back to all matches on ambiguity.
function quickFeatureTests(file, matches) {
  const feature =
    file.match(/^src\/renderer\/(export|search|capture)\//)?.[1] ??
    (file === 'src/renderer/app/Library.tsx' ? 'library' : undefined);
  if (!feature) return matches;
  const suite = 'src/renderer/App.' + feature + '.test.tsx';
  if (!matches.includes(suite)) return matches;
  return matches.filter((test) => test === suite || !/^src\/renderer\/App(?:\.\w+)?\.test\.tsx$/.test(test));
}

async function relatedTests(files, quick, plan) {
  const { createVitest } = await import('vitest/node');
  const runner = await createVitest('test', { watch: false });
  try {
    const tests = (await runner.globTestSpecifications()).map((s) => local(s.moduleId));
    for (const file of files) {
      if (tests.includes(file)) {
        plan.app.push(file);
        continue;
      }
      const direct = quick ? companions(file, tests) : [];
      if (direct.length) {
        plan.app.push(...direct);
        continue;
      }
      // Check each input separately. One match must not mask an uncovered change.
      runner.config.related = [portable(resolve(file))];
      const specs = await runner.getRelevantTestSpecifications();
      if (!specs.length && !plan.app.includes(readers.get(file)))
        plan.reasons.push(file + ' has no related application tests');
      const matches = specs.map((s) => local(s.moduleId));
      plan.app.push(...(quick ? quickFeatureTests(file, matches) : matches));
    }
  } finally {
    await runner.close();
  }
  // The hosted share contract lives outside default discovery. Check its own imports, too.
  if (!plan.share) {
    const contract = await createVitest('test', {
      watch: false,
      config: 'vitest.share.config.ts',
      related: files.map((f) => portable(resolve(f))),
    });
    try {
      plan.share = (await contract.getRelevantTestSpecifications()).length > 0;
    } finally {
      await contract.close();
    }
  }
}

export async function planTests(files, quick = false) {
  const plan = { app: [], node: [], docs: [], share: false, scripts: false, reasons: [] };
  const sources = [];
  for (const file of files) {
    if (
      /^(share-service\/|scripts\/test-support\/share-|vitest\.share\.|electron\/(?:ipc-)?hosted-share-|src\/renderer\/export\/HostedShare)/.test(
        file,
      )
    )
      plan.share = true;
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      plan.reasons.push(file + ' is deleted or not a regular file');
      continue;
    }
    // The settings scanner reads non-test source text independently of its imports.
    if (
      !quick &&
      /^(?:electron|src|scripts)\/.+\.(?:tsx?|cts|mjs|md)$/.test(file) &&
      !file.includes('.test.')
    )
      plan.app.push('tests/settings-references.test.ts');
    const extra = readers.get(file);
    if (extra) (extra.endsWith('.mjs') ? plan.node : plan.app).push(extra);
    if (file.startsWith('share-service/') || file === 'electron/hosted-share-contract.test.ts') continue;
    if (/^(?:README|AGENTS|docs\/(?:[\w-]+\/)*[\w-]+)\.md$/.test(file)) {
      plan.docs.push(file);
      if (file !== 'AGENTS.md' && !file.startsWith('docs/history/'))
        plan.app.push('tests/settings-references.test.ts');
    } else if (/^scripts\/[\w.-]+\.test\.mjs$/.test(file)) plan.node.push(file);
    else if (/^scripts\/.+\.mjs$/.test(file)) {
      const direct = quick
        ? companions(
            file,
            readdirSync('scripts')
              .filter((f) => f.endsWith('.test.mjs'))
              .map((f) => 'scripts/' + f),
          )
        : [];
      if (direct.length) plan.node.push(...direct);
      else plan.scripts = true;
    } else if (
      /^(?:electron|src|tests)\/.+\.(?:tsx?|cts|css)$/.test(file) &&
      !file.startsWith('src/test/') &&
      !file.endsWith('.d.ts')
    )
      sources.push(file);
    else plan.reasons.push(file + ' has broad or unknown impact');
  }
  if (sources.length) await relatedTests(sources, quick, plan);
  for (const key of ['app', 'node', 'docs']) plan[key] = sorted(plan[key]);
  return { ...plan, full: plan.reasons.length > 0 };
}

export function run(args) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Check failed (' + (result.signal ?? result.status) + ')');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      list: { type: 'boolean' },
      quick: { type: 'boolean' },
      since: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(usage);
  if (positionals.length && values.since !== undefined) throw new Error('Choose --since or explicit files.');
  const files = positionals.length
    ? sorted(positionals.map(local))
    : changedFiles(process.cwd(), values.since);
  if (!files.length) {
    console.log('No local edits. No tests ran. Use --since <ref> or supply files.');
    if (!values.list) process.exitCode = 1;
    return;
  }
  for (const file of files)
    if (
      !file ||
      isAbsolute(file) ||
      file === '..' ||
      file.startsWith('../') ||
      file.startsWith('-') ||
      local(file) !== file ||
      /[\r\n]/.test(file)
    )
      throw new Error('Unsupported path ' + JSON.stringify(file));
  console.log(
    values.quick ? 'Quick local feedback (nearby tests first)' : 'Related local checks',
    positionals.length ? 'for explicit files' : 'from Git',
  );
  console.log(files.join('\n'));
  const p = await planTests(files, values.quick);
  for (const reason of p.reasons) console.log('Full suite required because ' + reason);
  const commands = [];
  const pnpm = (...args) => commands.push(['pnpm', ...args]);
  if (p.docs.length) pnpm('exec', 'prettier', '--check', ...p.docs);
  if (p.full) pnpm('test');
  else {
    if (p.app.length) pnpm('exec', 'vitest', 'run', ...p.app);
    if (p.scripts) pnpm('test:scripts');
    else if (p.node.length) commands.push(['node', '--test', ...p.node]);
  }
  if (p.share) {
    pnpm('typecheck:share-service');
    pnpm('--dir', 'share-service', 'run', 'test');
    pnpm('test:share-contract');
  }
  if (!commands.length) throw new Error('No test route found.');
  if (p.scripts && !p.full)
    console.log('Running all script tests because script dependencies can use child processes.');
  for (const command of commands)
    console.log('>', ...command.map((arg) => (/^[\w./-]+$/.test(arg) ? arg : JSON.stringify(arg))));
  if (values.quick) console.log('Follow up with test:changed for imported dependencies.');
  console.log('Local feedback only. Full checks still apply before merge.');
  if (values.list) return;
  for (const [tool, ...args] of commands) {
    if (tool === 'node') run(args);
    else {
      if (!process.env.npm_execpath) throw new Error('Run via corepack pnpm test:changed.');
      run([process.env.npm_execpath, ...args]);
    }
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
