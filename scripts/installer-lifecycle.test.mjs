import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
const sources = ['install.sh', 'update-macos.sh'].map((name) => {
  const source = fs.readFileSync(path.join(directory, name), 'utf8');
  // Load the standalone installer's definitions without downloads or installation.
  return [
    name,
    name === 'install.sh' ? source.slice(0, source.indexOf('\nif [ -n "$release_tag" ]; then')) : source,
  ];
});

function run(source, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'imnota-lifecycle-'));
  const script = path.join(root, 'definitions.sh');
  fs.writeFileSync(script, source);
  try {
    return spawnSync(bash, ['-c', `source "$1"\n${body}`, 'test', script.replaceAll('\\', '/')], {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: root.replaceAll('\\', '/') },
      timeout: 5000,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

for (const [name, source] of sources) {
  // Match each script's production rollback location, including interrupted swaps.
  const rollbackSetup =
    name === 'install.sh'
      ? 'backup_path="$stage_dir/previous-Imnota.app"'
      : `backup_root="$root/.imnota-backups.noindex"
backup_path="$backup_root/.rollback-$$.app"`;

  test(`${name}: signals during cleanup do not interrupt rollback or lock release`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'imnota-cleanup-signal-'));
    try {
      const result = run(
        source,
        `
root='${root.replaceAll('\\', '/')}'
root="$(cd "$root" && pwd -P)"
stage_dir="$root/stage"; staging_directory="$stage_dir"
app_path="$root/Imnota.app"; application_path="$app_path"
${rollbackSetup}
mkdir -p "$app_path" "$stage_dir" "$backup_path"
chmod 700 "$root" "$stage_dir" "\${backup_path%/*}"
printf old > "$backup_path/marker"
printf new > "$app_path/marker"
rollback_path="$backup_path"; rollback_owned=1
replacement_started=1; replacement_launched=1
lock_dir="$root/lock"; lock_directory="$lock_dir"; lock_owned=1
mkdir "$lock_dir"; printf '%s\\n' "$$" > "$lock_dir/pid"
quiesce_replacement() {
  kill -TERM $$
  kill -INT $$
  kill -HUP $$
  printf quiesced > "$root/quiesced"
}
in_app=1; app_quit_observed=1
is_app_running() { return 1; }
launch_app() { [[ "$(cat "$app_path/marker")" == old && ! -d "$lock_dir" ]]; }
wait_for_replacement() { return 0; }
show_update_failure() { printf '%s' "$1" > "$root/notice"; }
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
exit 1
`,
      );
      assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
      assert.equal(fs.readFileSync(path.join(root, 'quiesced'), 'utf8'), 'quiesced');
      assert.equal(fs.readFileSync(path.join(root, 'Imnota.app/marker'), 'utf8'), 'old');
      assert.equal(fs.existsSync(path.join(root, 'lock')), false);
      if (name === 'update-macos.sh') {
        assert.match(fs.readFileSync(path.join(root, 'notice'), 'utf8'), /previous app was reopened/);
        assert.ok(fs.existsSync(path.join(root, 'stage/update-result.txt')));
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test(`${name}: missing/failing ps is reported before readiness polling`, () => {
    const result = run(
      source,
      `
/usr/bin/pgrep() { printf '200\\n'; }
/bin/ps() { return 127; }
/bin/sleep() { SECONDS=$((SECONDS + $1)); }
wait_for_replacement /missing/Imnota.app
`,
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Could not run \/bin\/ps/);
  });

  test(`${name}: blocked quit request is bounded and leaves the installed app unchanged`, () => {
    // Exercise the actual watchdog, with a virtual deadline and a blocked child.
    const result = run(
      source,
      `
is_app_running() { return 0; }
/usr/bin/osascript() { exec /bin/sleep 120; }
# Only this test substitutes osascript with sleep; model its verified snapshot.
/bin/ps() { printf 'S %s /usr/bin/osascript' "$$"; }
# Visit the wait path once, then advance the test clock to the production deadline.
# Keep a real blocked child without launching one external sleep per virtual second.
/bin/sleep() { SECONDS=$((SECONDS + 60)); command /bin/sleep 0.01; }
type bounded_quit_request >/dev/null || exit 1
wait_for_app_to_quit
`,
    );
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /quit request.*timed out.*No installed app was changed/);
  });

  for (const mode of [
    'reused-before-term',
    'reused-before-kill',
    'foreign-parent',
    'inspection-failure',
    'zombie',
    'owned',
  ]) {
    test(`${name}: quit watchdog verifies sender ownership before each signal (${mode})`, () => {
      const result = run(
        source,
        `
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mode=${mode}
/usr/bin/osascript() { return 0; }
/bin/ps() {
  [[ "$mode" != inspection-failure ]] || return 2
  local parent=$$ executable=/usr/bin/osascript state=S
  [[ "$mode" != foreign-parent ]] || parent=1
  [[ "$mode" != zombie ]] || state=Z
  if [[ "$mode" == reused-before-term ]] || [[ "$mode" == reused-before-kill && -f "$root/term" ]]; then executable=/other/process; fi
  printf '%s %s %s\\n' "$state" "$parent" "$executable"
}
kill() {
  [[ "$1" != -0 ]] || return 0
  printf '%s\\n' "$1" >> "$root/signals"
  touch "$root/term"
}
set +e
bounded_quit_request "$SECONDS"
status=$?
set -e
[[ "$status" == 1 ]]
if [[ "$mode" == reused-before-kill ]]; then
  [[ "$(cat "$root/signals")" == -TERM ]]
elif [[ "$mode" == owned ]]; then
  [[ "$(cat "$root/signals")" == $'-TERM\n-KILL' ]]
else
  [[ ! -e "$root/signals" ]]
fi
`,
      );
      assert.equal(result.error, undefined, result.error?.message);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    });
  }

  for (const { mode, pidOverlap } of [
    'graceful',
    'term',
    'helper',
    'unstoppable',
    'changed-owner',
    'reused-before-term',
    'ps-failure',
    'pid-ps-failure',
  ].flatMap((mode) =>
    (['graceful', 'term'].includes(mode) ? [false, true] : [false]).map((pidOverlap) => ({
      mode,
      pidOverlap,
    })),
  )) {
    test(`${name}: rollback quiesces only owned replacement processes (${mode}${pidOverlap ? ', overlapping PID digits' : ''})`, () => {
      const result = run(
        source,
        `
root=$(mktemp -d)
root="$(cd "$root" && pwd -P)"
trap 'rm -rf "$root"' EXIT
stage_dir="$root/stage"; staging_directory="$stage_dir"
app_path="$root/Imnota.app"; application_path="$app_path"
${rollbackSetup}
mkdir -p "$app_path/Contents/MacOS" "$stage_dir" "$backup_path"
chmod 700 "$stage_dir" "\${backup_path%/*}"
printf old > "$backup_path/marker"
printf new > "$app_path/marker"
printf '#!/bin/sh\\nexit 0\\n' > "$app_path/Contents/MacOS/Imnota"
chmod +x "$app_path/Contents/MacOS/Imnota"
rollback_path="$backup_path"; rollback_owned=1
replacement_started=1; replacement_launched=1
mode=${mode}; alive=1
# Every ps/kill operation below is mocked. Exercise a distinct synthetic PID
# containing the real shell PID digits, so substring-based self checks collide.
owned_pid=${pidOverlap ? '"$$0"' : '200'}
executable_path="$app_path/Contents/MacOS/Imnota"
if [[ "$mode" == helper ]]; then
  executable_path="$app_path/Contents/Frameworks/Imnota Helper.app/Contents/MacOS/Imnota Helper"
  mkdir -p "$(dirname "$executable_path")"
  cp "$app_path/Contents/MacOS/Imnota" "$executable_path"
fi
/bin/ps() {
  [[ "$mode" != ps-failure ]] || return 127
  if [[ "$*" == "-ww -o comm= -p $$" ]]; then printf shell; return 0; fi
  if [[ "$*" == *-axo* ]]; then
    if [[ "$alive" == 1 ]]; then printf '%s %s\\n' "$owned_pid" "$executable_path"; fi
    printf '201 /other/Imnota.app/Contents/MacOS/Imnota\\n'
  elif [[ "$*" == *'stat=,comm='* ]]; then
    [[ "$mode" != pid-ps-failure ]] || return 2
    if [[ "$mode" == changed-owner && "$SECONDS" -ge 5 ]] ||
      [[ "$mode" == reused-before-term && -f "$root/last-check" ]]; then
      printf 'S /other/process'
    else
      if [[ "$mode" == reused-before-term && "$SECONDS" -ge 5 ]]; then touch "$root/last-check"; fi
      printf 'S %s' "$executable_path"
    fi
  elif [[ "$*" == *'stat='* ]]; then printf S
  elif [[ "$*" == *"$owned_pid"* && "$alive" == 1 ]]; then
    [[ "$mode" != pid-ps-failure ]] || return 2
    if [[ "$mode" == changed-owner && "$SECONDS" -ge 5 ]] ||
      [[ "$mode" == reused-before-term && -f "$root/last-check" ]]; then
      printf /other/process
    else
      if [[ "$mode" == reused-before-term && "$SECONDS" -ge 5 ]]; then touch "$root/last-check"; fi
      printf '%s' "$executable_path"
    fi
  elif [[ "$*" == *'201'* ]]; then printf /other/Imnota.app/Contents/MacOS/Imnota
  else return 1; fi
}
bounded_quit_request() { printf quit >> "$root/signals"; if [[ "$mode" == graceful ]]; then alive=0; fi; return 0; }
/bin/sleep() { SECONDS=$((SECONDS + $1)); }
kill() {
  [[ "$*" == "-TERM $owned_pid" ]] || { printf 'Unowned signal: %s\\n' "$*" >> "$root/unowned-signals"; return 1; }
  printf term >> "$root/signals"
  [[ "$mode" == unstoppable ]] || alive=0
}
mv() {
  [[ "$alive" == 0 || "$mode" == unstoppable || "$mode" == ps-failure || "$mode" == changed-owner || "$mode" == reused-before-term || "$mode" == pid-ps-failure ]] || exit 91
  command mv "$@"
}
/bin/mv() { mv "$@"; }
set +e
( trap cleanup EXIT; exit 1 ) > "$root/out" 2>&1
status=$?
set -e
cat "$root/out"
[[ "$status" == 1 && "$(cat "$app_path/marker")" == old ]]
if [[ "$mode" == unstoppable || "$mode" == ps-failure || "$mode" == pid-ps-failure ]] ||
  grep -q 'ownership could not be confirmed before TERM' "$root/out"; then
  [[ "$(cat "$stage_dir/failed-Imnota.app/marker")" == new ]]
  grep -q "Failed replacement preserved at: $stage_dir/failed-Imnota.app" "$root/out"
else
  [[ ! -e "$stage_dir" ]]
fi
if [[ "$mode" == graceful || "$mode" == changed-owner || "$mode" == reused-before-term ]]; then [[ "$(cat "$root/signals")" == quit ]]; fi
if [[ "$mode" == term || "$mode" == helper || "$mode" == unstoppable ]]; then [[ "$(cat "$root/signals")" == quitterm ]]; fi
if [[ "$mode" == ps-failure || "$mode" == pid-ps-failure ]]; then
  [[ ! -e "$root/signals" ]]
  grep -q 'Could not run /bin/ps' "$root/out"
fi
if [[ -e "$root/unowned-signals" ]]; then cat "$root/unowned-signals" >&2; exit 1; fi
`,
      );
      assert.equal(result.error, undefined, result.error?.message);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    });
  }

  test(`${name}: ownership changes between the final executable read and TERM`, () => {
    const result = run(
      source,
      `
root=$(mktemp -d)
root="$(cd "$root" && pwd -P)"
trap 'rm -rf "$root"' EXIT
bundle="$root/Imnota.app"
stage_dir="$root/stage"; staging_directory="$stage_dir"
app_path="$bundle"; application_path="$bundle"
${rollbackSetup}
rollback_path="$backup_path"; rollback_owned=1
mkdir -p "$bundle/Contents/MacOS" "$stage_dir" "$backup_path"
chmod 700 "$stage_dir" "\${backup_path%/*}"
printf old > "$backup_path/marker"
printf new > "$bundle/marker"
printf '#!/bin/sh\\nexit 0\\n' > "$bundle/Contents/MacOS/Imnota"
chmod +x "$bundle/Contents/MacOS/Imnota"
replacement_started=1; replacement_launched=1
find_replacement_pids() { replacement_pids='200'; }
bounded_quit_request() { return 0; }
/bin/sleep() { SECONDS=$((SECONDS + $1)); }
/bin/ps() {
  if [[ "$*" == *"$$"* ]]; then printf shell
  elif [[ "$*" == *'stat=,comm='* ]]; then printf 'S /other/process'
  elif [[ "$*" == *'stat='* ]]; then printf S
  else printf '%s' "$bundle/Contents/MacOS/Imnota"; fi
}
kill() { printf 'signal=%s owner=unrelated\\n' "$*" >> "$root/signals"; }
set +e
( trap cleanup EXIT; exit 1 ) > "$root/out" 2>&1
status=$?
set -e
[[ "$status" == 1 ]]
if [[ -e "$root/signals" ]]; then cat "$root/signals" >&2; exit 1; fi
[[ "$(cat "$bundle/marker")" == old ]]
[[ "$(cat "$stage_dir/failed-Imnota.app/marker")" == new ]]
grep -q 'ownership could not be confirmed before TERM' "$root/out"
grep -q "Failed replacement preserved at: $stage_dir/failed-Imnota.app" "$root/out"
`,
    );
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  });
}

test('native harness inventories macOS tools without treating embedded Linux paths as tools', () => {
  const source = fs.readFileSync(path.join(directory, 'install.native-mac.test.mjs'), 'utf8');
  assert.doesNotMatch(source, /\/usr\/bin\/ps/);
  assert.match(source, /fs\.constants\.X_OK/);
  const inventory = source.match(/const macosTools = \[([\s\S]*?)\];/);
  assert.ok(inventory, 'Use an explicit macOS tool inventory for the native preflight');
  const tools = new Set([...inventory[1].matchAll(/'([^']+)'/g)].map((match) => match[1]));
  // Match complete absolute tool tokens, never a suffix of a longer path.
  const absoluteTools = (text) =>
    [
      ...text.matchAll(
        /(?:^|[\s"'`$(;|&!])(\/(?:usr\/(?:bin|libexec)|bin)\/[A-Za-z0-9_-]+)(?=$|[\s"'`);|&])/gm,
      ),
    ].map((match) => match[1]);
  assert.deepEqual(absoluteTools('${HOME}/.local/bin/imnota "$HOME/bin/imnota" /bin/ps'), ['/bin/ps']);
  assert.ok(!tools.has('/bin/imnota'));
  const installer = fs.readFileSync(path.join(directory, 'install.sh'), 'utf8').split('\n  Linux)')[0];
  const updater = fs.readFileSync(path.join(directory, 'update-macos.sh'), 'utf8');
  for (const tool of absoluteTools([installer, updater, source].join('\n'))) {
    assert.ok(tools.has(tool), `Missing native macOS tool: ${tool}`);
  }
  assert.match(source, /for \(const tool of macosTools\) fs\.accessSync/);
});

test('native harness verifies pristine installed signatures before executable substitution', () => {
  const source = fs.readFileSync(path.join(directory, 'install.native-mac.test.mjs'), 'utf8');
  const open = source.slice(source.indexOf('open() {'), source.indexOf('/usr/bin/osascript() {'));
  assert.match(
    open,
    /command \/usr\/bin\/codesign --verify[\s\S]*signature-verified[\s\S]*start_fixture_process/,
  );
  assert.doesNotMatch(source, /'--all-architectures', f\.app/);
});

test('native fixture process cleanup uses validated PIDs without a shell', () => {
  const source = fs.readFileSync(path.join(directory, 'install.native-mac.test.mjs'), 'utf8');
  const cleanup = source.slice(
    source.indexOf('function stopFixtureProcesses('),
    source.indexOf('\nfunction run('),
  );
  assert.doesNotMatch(cleanup, /\/bin\/bash/);
  assert.match(cleanup, /process\.kill/);
  assert.match(cleanup, /\^\[0-9\]\+\$/);
});

test('Mac recovery documentation distinguishes installer rollback from updater staging', () => {
  for (const name of ['development.md', 'user-guide.md', 'nightly-builds.md', 'release-readiness.md']) {
    const source = fs.readFileSync(path.join(directory, '../docs', name), 'utf8');
    assert.ok(source.includes('.imnota-install.*/previous-Imnota.app'), name);
    assert.ok(source.includes('.imnota-backups.noindex/.rollback-<pid>.app'), name);
    assert.ok(source.includes('.imnota-update.*/failed-Imnota.app'), name);
  }
});
