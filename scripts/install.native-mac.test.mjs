import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout, clearTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';

const repository = fileURLToPath(new URL('../', import.meta.url));
const archive = process.env.IMNOTA_NATIVE_MAC_ARCHIVE;
const version =
  process.env.IMNOTA_EXPECT_VERSION ??
  JSON.parse(fs.readFileSync(path.join(repository, 'package.json'), 'utf8')).version;
const installer = path.join(repository, 'scripts/install.sh');
const updater = path.join(repository, 'scripts/update-macos.sh');
const archiveName = `Imnota-${version}-universal-mac.zip`;
const skip =
  process.platform !== 'darwin'
    ? 'Requires native macOS'
    : !archive && 'Set IMNOTA_NATIVE_MAC_ARCHIVE to the built universal ZIP';

// Explicit macOS preflight: source substrings (for example Linux install paths)
// are not tool invocations. The portable lifecycle test guards this inventory.
const macosTools = [
  '/bin/bash',
  '/bin/chmod',
  '/bin/cp',
  '/bin/ln',
  '/bin/kill',
  '/bin/ls',
  '/bin/mkdir',
  '/bin/mv',
  '/bin/ps',
  '/bin/rm',
  '/bin/rmdir',
  '/bin/sleep',
  '/usr/bin/awk',
  '/usr/bin/codesign',
  '/usr/bin/curl',
  '/usr/bin/ditto',
  '/usr/bin/env',
  '/usr/bin/find',
  '/usr/bin/id',
  '/usr/bin/lipo',
  '/usr/bin/mktemp',
  '/usr/bin/open',
  '/usr/bin/osascript',
  '/usr/bin/pgrep',
  '/usr/bin/readlink',
  '/usr/bin/shasum',
  '/usr/bin/stat',
  '/usr/bin/sw_vers',
  '/usr/bin/tr',
  '/usr/bin/uname',
  '/usr/bin/xcrun',
  '/usr/bin/zipinfo',
  '/usr/libexec/PlistBuddy',
];

// Transport and GUI launch are substituted without production fixture hooks.
// All extraction, plist/signature/architecture checks and filesystem operations
// are native. After the final signature check, fake open replaces the fixture's
// executable with a local test process named Imnota and starts it from the installed path.
// pgrep/ps are real; Electron/GUI health is simulated. Deadlines run on real
// time except for the expected-timeout faults below.
//
// Faults whose expected outcome is a shipped SECONDS deadline expiring, with that
// deadline in seconds: the 60-second quit deadline and the 30-second replacement
// observation deadline. Only these run under the virtual clock; success, quit,
// lock contention and every other case keep real time.
const virtualClockFaults = new Map([
  ['refuses-quit', 60],
  ['blocked-quit', 60],
  ['no-process', 30],
  ['exits', 30],
]);

function virtualClock(fault) {
  return virtualClockFaults.has(fault) ? '1' : '0';
}

// Bash 3.2 virtual clock. A whole-second /bin/sleep takes a tiny real interval
// and advances SECONDS by the requested amount, so the shipped SECONDS-based
// deadline loops expire in about a second while every process check inside them
// (pgrep, ps, kill -0, the quit-sender watchdog) still runs for real. Fractional
// harness polls keep sleeping in real time. The scripts call only /bin/sleep.
const virtualClockShell = String.raw`
if [[ "$FIXTURE_VIRTUAL_CLOCK" == 1 ]]; then
/bin/sleep() {
  local waited=0
  if [[ "$#" != 1 ]]; then command /bin/sleep "$@"; return; fi
  case "$1" in
    ''|*[!0-9]*) command /bin/sleep "$1"; return ;;
  esac
  if [[ "$FAULT" == blocked-quit ]]; then
    # The watchdog signals the quit sender only once ps shows it as osascript.
    # Give the background sender real time to exec before the deadline passes,
    # exactly as the real 60-second wait always did.
    while (( waited < 100 )) &&
      [[ "$(command /bin/ps -o comm= -p "$!" 2>/dev/null)" != /usr/bin/osascript ]]; do
      command /bin/sleep 0.05
      waited=$((waited + 1))
    done
  fi
  command /bin/sleep 0.01
  SECONDS=$((SECONDS + $1))
}
fi
`;

const common =
  virtualClockShell +
  String.raw`
start_fixture_process() {
  local bundle=$1 duration=$2
  # Substitute only after the production installed-signature check has passed.
  local target="$bundle/Contents/MacOS/Imnota"
  command /bin/cp "$FIXTURE_EXECUTABLE" "$target.fixture" || return 1
  command /bin/mv -f "$target.fixture" "$target" || return 1
  "$bundle/Contents/MacOS/Imnota" "$duration" >/dev/null 2>&1 &
  fixture_pid=$!
  printf '%s\n' "$fixture_pid" >> "$FIXTURE_ROOT/processes"
}
open() {
  printf 'open\n' >> "$FIXTURE_ROOT/launches"
  if [[ "$FAULT" == open ]]; then return 1; fi
  if [[ "$FAULT" == running-failure ]]; then
    start_fixture_process "$1" 120 || return 1
    local deadline=$((SECONDS + 10))
    while [[ "$(command /bin/ps -ww -o comm= -p "$fixture_pid")" != "$1/Contents/MacOS/Imnota" ]]; do
      (( SECONDS < deadline )) || return 1
      /bin/sleep 0.1
    done
    return 1
  fi
  if [[ "$FAULT" == hold ]]; then printf 'ready\n'; read -r release; fi
  if [[ "$FAULT" == no-process ]]; then return 0; fi
  if [[ "$FAULT" == exits ]]; then
    start_fixture_process "$1" 0 || return 1
    wait "$fixture_pid"
    return 0
  fi
  # Verify the pristine installed signature before replacing its executable.
  command /usr/bin/codesign --verify --deep --strict --all-architectures "$1" || return 1
  printf 'signature-verified\n' >> "$FIXTURE_ROOT/signatures"
  start_fixture_process "$1" 120 || return 1
}
/usr/bin/osascript() {
  if [[ "$FAULT" == blocked-quit ]]; then exec /usr/bin/osascript -e 'delay 120'; fi
  # Only the fixture PID can be asked to quit; never a personal app.
  [[ "$FAULT" == quit || "$FAULT" == refuses-quit || "$FAULT" == running-failure ]] || return 1
  printf 'quit\n' >> "$FIXTURE_ROOT/launches"
  if [[ "$FAULT" == refuses-quit ]]; then return 0; fi
  kill "$fixture_pid" || return 1
  wait "$fixture_pid" 2>/dev/null || true
}
/usr/bin/open() { open "$@"; }
ditto() {
  command /usr/bin/ditto "$@" || return $?
  if [[ "$1" != -x && "$FAULT" == copy ]]; then return 1; fi
}
codesign() {
  # Corrupt only the installed copy, then let real codesign reject it.
  local selected
  for selected in "$@"; do :; done
  if [[ "$FAULT" == verification && "$selected" == "$HOME/Applications/Imnota.app" ]]; then
    printf tampered >> "$HOME/Applications/Imnota.app/Contents/MacOS/Imnota"
  fi
  command /usr/bin/codesign "$@"
}
/usr/bin/codesign() { codesign "$@"; }
mv() { /bin/mv "$@"; }
/bin/mv() {
  if [[ "$FAULT" == running-failure && "$3" == */failed-Imnota.app ]]; then
    local executable state
    executable="$(command /bin/ps -ww -o comm= -p "$fixture_pid")" || executable=""
    state="$(command /bin/ps -o stat= -p "$fixture_pid")" || state=""
    [[ "$executable" != "$HOME/Applications/Imnota.app/Contents/MacOS/Imnota" || "$state" == *Z* ]] || {
      echo 'Replacement still running at rollback rename' >&2
      return 1
    }
  fi
  if [[ "$FAULT" == copy && "$2" == */extracted/Imnota.app ]]; then return 1; fi
  if [[ "$FAULT" == restore && "$2" == */.rollback-*.app ]]; then return 1; fi
  if [[ "$FAULT" == move-aside && "$3" == */failed-Imnota.app ]]; then return 1; fi
  command /bin/mv "$@" || return $?
  if [[ "$FAULT" == interrupt* && "$3" == */.rollback-*.app ]]; then
    kill -TERM "$$"
    [[ "$FAULT" != interrupt-failed-move ]] || return 1
  fi
}
`;

const installBody =
  common +
  String.raw`
curl() {
  local output='' url=''
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      --output) output=$2; shift 2 ;;
      --retry) shift 2 ;;
      --*) shift ;;
      *) url=$1; shift ;;
    esac
  done
  case "$url" in
    "$FIXTURE_RELEASE/Imnota-mac.zip") /bin/cp "$FIXTURE_ARCHIVE" "$output" ;;
    "$FIXTURE_RELEASE/SHA256SUMS.txt") /bin/cp "$FIXTURE_ROOT/SHA256SUMS.txt" "$output" ;;
    *) printf 'Unexpected network request: %s\n' "$url" >&2; return 1 ;;
  esac
}
if [[ "$FAULT" == quit || "$FAULT" == refuses-quit || "$FAULT" == blocked-quit ]]; then
  start_fixture_process "$HOME/Applications/Imnota.app" 120
  deadline=$((SECONDS + 10))
  while [[ "$(command /bin/ps -ww -o comm= -p "$fixture_pid")" != "$HOME/Applications/Imnota.app/Contents/MacOS/Imnota" ]]; do
    (( SECONDS < deadline )) || exit 1
    /bin/sleep 0.1
  done
fi
source "$1"
`;

const updateBody =
  common +
  String.raw`
source "$1"
download_file() {
  case "$1" in
    "$FIXTURE_RELEASE/$FIXTURE_ARCHIVE_NAME") /bin/cp "$FIXTURE_ARCHIVE" "$2" ;;
    "$FIXTURE_RELEASE/SHA256SUMS.txt") /bin/cp "$FIXTURE_ROOT/SHA256SUMS.txt" "$2" ;;
    *) printf 'Unexpected network request: %s\n' "$1" >&2; return 1 ;;
  esac
}
if [[ "$FAULT" == collision || "$FAULT" == collision-symlink ]]; then
  /bin/mkdir -p "$HOME/Applications/.imnota-backups.noindex"
  if [[ "$FAULT" == collision ]]; then
    /bin/mkdir "$HOME/Applications/.imnota-backups.noindex/.rollback-$$.app"
    printf stale > "$HOME/Applications/.imnota-backups.noindex/.rollback-$$.app/marker"
  else
    /bin/ln -s "$FIXTURE_ROOT/outside/Imnota.app" "$HOME/Applications/.imnota-backups.noindex/.rollback-$$.app"
  fi
fi
if [[ "$FAULT" == restore || "$FAULT" == move-aside ]]; then
  launch_app() { return 1; }
fi
if [[ "$FAULT" == quit || "$FAULT" == refuses-quit || "$FAULT" == blocked-quit ]]; then
  start_fixture_process "$HOME/Applications/Imnota.app" 120
  deadline=$((SECONDS + 10))
  while [[ "$(command /bin/ps -ww -o comm= -p "$fixture_pid")" != "$HOME/Applications/Imnota.app/Contents/MacOS/Imnota" ]]; do
    (( SECONDS < deadline )) || exit 1
    /bin/sleep 0.1
  done
fi
main "$FIXTURE_TAG" "$FIXTURE_RELEASE/$FIXTURE_ARCHIVE_NAME" "$FIXTURE_RELEASE/SHA256SUMS.txt" "$HOME/Applications/Imnota.app" "$FIXTURE_VERSION"
`;

function command(executable, args) {
  const result = spawnSync(executable, args, { encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, `${executable}: ${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

// A copied system /bin/sleep can be killed at launch on macOS 27. Build a
// disposable process once and keep real PID, executable-path and quit checks.
let fixtureExecutable;
function buildFixtureExecutable(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'imnota-native-process-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'fixture.c');
  const executable = path.join(root, 'fixture');
  fs.writeFileSync(
    source,
    `#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  if (argc != 2) return 2;
  if (!strcmp(argv[1], "0")) return 0;
  if (strcmp(argv[1], "120")) return 2;
  sleep(120);
  return 0;
}
`,
  );
  command('/usr/bin/xcrun', ['--sdk', 'macosx', 'clang', source, '-o', executable]);
  command(executable, ['0']);
  return executable;
}

let archiveDigest;

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'imnota-native-install-')));
  t.after(() => {
    stopFixtureProcesses(root);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const home = path.join(root, 'home');
  const parent = path.join(home, 'Applications');
  const app = path.join(parent, 'Imnota.app');
  fs.mkdirSync(parent, { recursive: true });
  fs.mkdirSync(path.join(root, 'tmp'));
  fs.writeFileSync(path.join(root, 'launches'), '');
  const digest = (archiveDigest ??= createHash('sha256').update(fs.readFileSync(archive)).digest('hex'));
  fs.writeFileSync(path.join(root, 'SHA256SUMS.txt'), fixtureChecksums(digest, version));
  return { root, home, parent, app };
}

function seedOld(f) {
  command('/usr/bin/ditto', ['-x', '-k', path.resolve(archive), f.parent]);
  // Mark the previous fixture; only the replacement must pass signature checks.
  fs.writeFileSync(path.join(f.app, 'previous-installation'), 'previous');
  return fs.statSync(f.app).ino;
}

function lookalike(parent, name, id = 'com.dytschgo.imnota') {
  const bundle = path.join(parent, name);
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(bundle, 'Contents/Info.plist'),
    `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`,
  );
  fs.writeFileSync(path.join(bundle, 'personal-file'), 'preserve');
  return bundle;
}

function fixtureRelease(kind, candidateVersion) {
  // The quick installer intentionally accepts stable tags only. Redirect its
  // stable-shaped fixture URL to the exact candidate ZIP without changing that
  // product contract; the updater exercises the actual nightly tag and version.
  const tag = `v${kind === 'install' ? candidateVersion.split('-')[0] : candidateVersion}`;
  return { tag, url: `https://github.com/Dytschgo/imnota/releases/download/${tag}` };
}

/**
 * The quick installer runs against the stable-shaped fixture tag, and a real stable release
 * lists its archive under that version, so list it there as well as under the candidate name
 * the updater selects. A stable candidate has one name; listing it twice would be a duplicate.
 */
function fixtureChecksums(digest, candidateVersion) {
  const names = new Set([
    'Imnota-mac.zip',
    `Imnota-${candidateVersion}-universal-mac.zip`,
    `Imnota-${candidateVersion.split('-')[0]}-universal-mac.zip`,
  ]);
  return [...names].map((name) => `${digest}  ${name}\n`).join('');
}

test('native fixture checksums name the archive for both the quick installer and the updater', () => {
  const digest = 'a'.repeat(64);
  assert.equal(
    fixtureChecksums(digest, '0.5.0'),
    `${digest}  Imnota-mac.zip\n${digest}  Imnota-0.5.0-universal-mac.zip\n`,
  );
  const nightly = fixtureChecksums(digest, '0.5.1-nightly.20261116.43919322427').split('\n');
  for (const name of [
    'Imnota-0.5.1-nightly.20261116.43919322427-universal-mac.zip',
    'Imnota-0.5.1-universal-mac.zip',
  ])
    assert.equal(nightly.filter((line) => line === `${digest}  ${name}`).length, 1, name);
});

test('native fixture keeps quick-install tags stable and updater identity exact for both channels', () => {
  for (const candidate of ['0.4.0', '0.4.1-nightly.20261015.123.2']) {
    const install = fixtureRelease('install', candidate);
    const update = fixtureRelease('update', candidate);
    assert.match(install.tag, /^v\d+\.\d+\.\d+$/);
    assert.equal(update.tag, `v${candidate}`);
    assert.equal(install.url, `https://github.com/Dytschgo/imnota/releases/download/${install.tag}`);
    assert.equal(update.url, `https://github.com/Dytschgo/imnota/releases/download/v${candidate}`);
  }
});

test('native harness applies the virtual clock only to expected-timeout faults', () => {
  const harness = common + installBody + updateBody;
  const faults = new Set(['', ...[...harness.matchAll(/\$FAULT" == ([a-z-]+)/g)].map((match) => match[1])]);
  for (const fault of virtualClockFaults.keys()) assert.ok(faults.has(fault), `Unknown fault: ${fault}`);
  assert.deepEqual([...faults].filter((fault) => virtualClock(fault) === '1').sort(), [
    'blocked-quit',
    'exits',
    'no-process',
    'refuses-quit',
  ]);
  for (const fault of ['', 'quit', 'hold', 'running-failure', 'open', 'copy', 'verification'])
    assert.equal(virtualClock(fault), '0', `Real time expected for fault "${fault}"`);
  assert.match(harness, /FIXTURE_VIRTUAL_CLOCK" == 1 \]\]; then\n\/bin\/sleep\(\) \{/);
  assert.match(environment.toString(), /FIXTURE_VIRTUAL_CLOCK: virtualClock\(fault\)/);
  // The elapsed bound in run() assumes these shipped deadlines, and the clock
  // shadows only /bin/sleep, so the scripts must not call a bare sleep.
  for (const script of [installer, updater]) {
    const source = fs.readFileSync(script, 'utf8');
    assert.match(
      source,
      /wait_for_app_to_quit\(\) \{\r?\n {2}local timeout=60 deadline=\$\(\(SECONDS \+ 60\)\)/,
    );
    assert.match(
      source,
      /wait_for_replacement\(\) \{\r?\n {2}local bundle=\$1 timeout=30 deadline=\$\(\(SECONDS \+ 30\)\)/,
    );
    assert.doesNotMatch(source, /(?:^|[\s;&|(])sleep\s/m, script);
  }
});

test('native harness virtual clock advances Bash SECONDS without waiting', () => {
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
  const probe = (enabled, body) =>
    spawnSync(bash, ['-c', `${virtualClockShell}\nset -Eeuo pipefail\n${body}`], {
      env: { ...process.env, FAULT: 'exits', FIXTURE_VIRTUAL_CLOCK: enabled },
      encoding: 'utf8',
      timeout: 20000,
    });
  const disabled = probe('0', 'type -t /bin/sleep');
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.equal(disabled.stdout.trim(), 'file');
  const started = Date.now();
  const enabled = probe(
    '1',
    [
      'type -t /bin/sleep',
      'start=$SECONDS',
      '/bin/sleep 45',
      'echo "$((SECONDS - start))"',
      'start=$SECONDS',
      '/bin/sleep 0.1',
      'echo "$((SECONDS - start))"',
    ].join('\n'),
  );
  assert.equal(enabled.status, 0, enabled.stderr);
  const [kind, advanced, fractional] = enabled.stdout.trim().split('\n');
  assert.equal(kind, 'function');
  assert.ok(Number(advanced) >= 45 && Number(advanced) <= 47, enabled.stdout);
  assert.ok(Number(fractional) <= 1, enabled.stdout);
  assert.ok(Date.now() - started < 15000, 'The virtual clock must not wait in real time');
});

function environment(f, fault, kind) {
  const release = fixtureRelease(kind, version);
  return {
    ...process.env,
    HOME: f.home,
    TMPDIR: path.join(f.root, 'tmp'),
    IMNOTA_RELEASE_TAG: release.tag,
    FIXTURE_ROOT: f.root,
    FIXTURE_EXECUTABLE: fixtureExecutable,
    FIXTURE_ARCHIVE: path.resolve(archive),
    FIXTURE_RELEASE: release.url,
    FIXTURE_ARCHIVE_NAME: archiveName,
    FIXTURE_VERSION: version,
    FIXTURE_TAG: release.tag,
    FAULT: fault,
    FIXTURE_VIRTUAL_CLOCK: virtualClock(fault),
  };
}

function invocation(kind) {
  return [
    '-c',
    kind === 'install' ? installBody : updateBody,
    'native-test',
    kind === 'install' ? installer : updater,
  ];
}

function stopFixtureProcesses(root) {
  const list = path.join(root, 'processes');
  if (!fs.existsSync(list)) return;
  // Fail loudly if process inspection itself is unavailable.
  command('/bin/ps', ['-ww', '-o', 'comm=', '-p', String(process.pid)]);
  const owns = (pid) => {
    const result = spawnSync('/bin/ps', ['-ww', '-o', 'comm=', '-p', pid], {
      encoding: 'utf8',
      timeout: 1000,
    });
    assert.ok(result.status === 0 || result.status === 1, `ps failed: ${result.error ?? result.stderr}`);
    return result.status === 0 && result.stdout.trim().startsWith(root + '/');
  };
  for (const pid of fs.readFileSync(list, 'utf8').trim().split('\n').filter(Boolean)) {
    assert.match(pid, /^[0-9]+$/);
    assert.ok(Number.isSafeInteger(Number(pid)) && Number(pid) > 1, 'Invalid fixture PID');
    // Check ownership immediately before signaling; never signal a reused PID.
    if (!owns(pid)) continue;
    try {
      process.kill(Number(pid), 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
    const deadline = Date.now() + 5000;
    while (owns(pid)) {
      assert.ok(Date.now() < deadline, `Fixture process ${pid} did not exit`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

function run(f, kind, fault = '') {
  const started = Date.now();
  let result;
  let elapsed;
  try {
    result = spawnSync('/bin/bash', invocation(kind), {
      env: environment(f, fault, kind),
      encoding: 'utf8',
      timeout: 120000,
    });
    elapsed = Date.now() - started;
  } finally {
    stopFixtureProcesses(f.root);
  }
  // A leaked quit sender would also hold the output pipes open past this bound.
  const deadline = virtualClockFaults.get(fault);
  if (deadline)
    assert.ok(
      elapsed < deadline * 1000,
      `${kind} ${fault}: took ${elapsed} ms; the virtual clock did not shorten the ${deadline}-second deadline\n${result.stderr}`,
    );
  return result;
}

function success(result) {
  assert.equal(result.status, 0, `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Observed running Imnota replacement/);
}

function restored(f, inode, result) {
  assert.notEqual(result.status, 0, result.stdout);
  assert.equal(result.signal, null, result.stderr);
  assert.equal(fs.statSync(f.app).ino, inode, result.stderr);
  assert.equal(fs.readFileSync(path.join(f.app, 'previous-installation'), 'utf8'), 'previous');
  assert.deepEqual(fs.readdirSync(f.parent), ['Imnota.app']);
  assert.deepEqual(fs.readdirSync(path.join(f.root, 'tmp')), []);
}

test(
  'native macOS installer and updater transactions against the built archive',
  { skip, timeout: 1200000 },
  async (t) => {
    assert.ok(
      path.isAbsolute(archive) && fs.statSync(archive).isFile(),
      'Archive must be an existing absolute path',
    );
    for (const tool of macosTools) fs.accessSync(tool, fs.constants.X_OK);
    assert.match(command('/bin/bash', ['--version']), /version 3\.2\./, 'Exercise the system Bash 3.2');
    assert.equal(
      spawnSync('/usr/bin/pgrep', ['-x', 'Imnota']).status,
      1,
      'Close Imnota before native transaction tests; fixtures must never quit a personal app',
    );
    fixtureExecutable = buildFixtureExecutable(t);
    for (const kind of ['install', 'update']) {
      await t.test(
        `${kind}: scratch/repeat installs retire identified backups and preserve look-alikes`,
        (t) => {
          const f = fixture(t);
          if (kind === 'update') seedOld(f);
          else fs.rmdirSync(f.parent);
          success(run(f, kind));
          assert.deepEqual(fs.readdirSync(f.parent), ['Imnota.app']);
          const retired = [
            lookalike(f.parent, 'Imnota-backup-20260101-010101.app'),
            lookalike(f.parent, 'Imnota Backup 0.1.0 20260101-010101 42.app'),
            lookalike(f.parent, '.imnota-backups.noindex/Imnota.app'),
            lookalike(f.parent, '.imnota-backups.noindex/.rollback-123.app'),
          ];
          const preserved = [
            lookalike(f.parent, 'Imnota-backup-20260102-010101.app', 'com.example.personal'),
            lookalike(f.parent, 'Imnota-backup-my-project.app'),
            lookalike(f.parent, '.imnota-backups.noindex/.rollback-personal.app'),
            lookalike(f.parent, 'My Workspace.app'),
          ];
          const outside = lookalike(f.root, 'outside/Imnota.app');
          const link = path.join(f.parent, 'Imnota-backup-20260103-010101.app');
          fs.symlinkSync(outside, link);
          for (let iteration = 0; iteration < 2; iteration++) success(run(f, kind));
          for (const bundle of retired) assert.equal(fs.existsSync(bundle), false, bundle);
          for (const bundle of [...preserved, outside])
            assert.equal(fs.readFileSync(path.join(bundle, 'personal-file'), 'utf8'), 'preserve');
          assert.ok(fs.lstatSync(link).isSymbolicLink());
          assert.equal(
            fs.readdirSync(f.parent).some((name) => /^\.imnota-(install|update)\./.test(name)),
            false,
          );
          assert.equal(fs.existsSync(path.join(f.parent, '.imnota-update.lock')), false);
          assert.deepEqual(fs.readdirSync(path.join(f.parent, '.imnota-backups.noindex')), [
            '.rollback-personal.app',
          ]);
          assert.deepEqual(fs.readFileSync(path.join(f.root, 'signatures'), 'utf8').trim().split('\n'), [
            'signature-verified',
            'signature-verified',
            'signature-verified',
          ]);
          assert.deepEqual(fs.readFileSync(path.join(f.root, 'launches'), 'utf8').trim().split('\n'), [
            'open',
            'open',
            'open',
          ]);
        },
      );

      for (const fault of ['copy', 'verification', 'open', 'no-process', 'exits', 'running-failure']) {
        await t.test(`${kind}: ${fault} failure restores the previous bundle`, (t) => {
          const f = fixture(t);
          const inode = seedOld(f);
          restored(f, inode, run(f, kind, fault));
        });
      }

      await t.test(`${kind}: a symlinked managed backup root preserves its target`, (t) => {
        const f = fixture(t);
        const inode = seedOld(f);
        const outside = path.join(f.root, 'outside');
        const personal = lookalike(outside, 'Imnota.app');
        const link = path.join(f.parent, '.imnota-backups.noindex');
        fs.symlinkSync(outside, link);
        const result = run(f, kind);
        if (kind === 'install') success(result);
        else {
          assert.notEqual(result.status, 0, result.stdout);
          assert.match(result.stderr, /rollback folder is not a safe directory/);
          assert.equal(fs.statSync(f.app).ino, inode);
        }
        assert.ok(fs.lstatSync(link).isSymbolicLink());
        assert.equal(fs.readFileSync(path.join(personal, 'personal-file'), 'utf8'), 'preserve');
      });

      await t.test(`${kind}: symlinked Applications is refused without touching its target`, (t) => {
        const f = fixture(t);
        const outside = path.join(f.root, 'outside');
        const personal = lookalike(outside, 'Imnota.app');
        const backup = lookalike(outside, 'Imnota-backup-20260101-010101.app');
        fs.rmdirSync(f.parent);
        fs.symlinkSync(outside, f.parent);
        const result = run(f, kind);
        assert.notEqual(result.status, 0, result.stdout);
        assert.match(result.stderr, /symlink|canonical/);
        for (const bundle of [personal, backup])
          assert.equal(fs.readFileSync(path.join(bundle, 'personal-file'), 'utf8'), 'preserve');
        assert.deepEqual(fs.readdirSync(outside).sort(), ['Imnota-backup-20260101-010101.app', 'Imnota.app']);
      });
    }

    await t.test('install: unidentified Imnota.app with personal files survives refusal', (t) => {
      const f = fixture(t);
      fs.mkdirSync(f.app);
      fs.writeFileSync(path.join(f.app, 'personal-file'), 'preserve');
      const result = run(f, 'install');
      assert.notEqual(result.status, 0, result.stdout);
      assert.match(result.stderr, /not an identified Imnota bundle/);
      assert.deepEqual(fs.readdirSync(f.app), ['personal-file']);
      assert.equal(fs.readFileSync(path.join(f.app, 'personal-file'), 'utf8'), 'preserve');
    });

    for (const fault of ['quit', 'refuses-quit', 'blocked-quit']) {
      for (const kind of ['install', 'update'])
        await t.test(`${kind}: running fixture ${fault} before replacement`, (t) => {
          const f = fixture(t);
          const inode = seedOld(f);
          const result = run(f, kind, fault);
          const launches = fs.readFileSync(path.join(f.root, 'launches'), 'utf8');
          if (fault !== 'blocked-quit') assert.match(launches, /^quit/m);
          if (fault === 'refuses-quit' || fault === 'blocked-quit') {
            assert.equal(result.status, 1, result.stderr);
            assert.match(
              result.stderr,
              fault === 'blocked-quit'
                ? /quit request.*timed out.*No installed app was changed/
                : /did not quit within 60 seconds.*No installed app was changed/,
            );
            assert.doesNotMatch(launches, /^open/m);
            restored(f, inode, result);
          } else {
            success(result);
            assert.ok(launches.indexOf('quit') < launches.indexOf('open'));
            assert.equal(fs.existsSync(path.join(f.app, 'previous-installation')), false);
            assert.deepEqual(fs.readdirSync(f.parent), ['Imnota.app']);
          }
        });
    }

    for (const fault of ['collision', 'collision-symlink']) {
      await t.test(`update: ${fault} leaves the current app and stale rollback untouched`, (t) => {
        const f = fixture(t);
        const inode = seedOld(f);
        lookalike(f.root, 'outside/Imnota.app');
        const result = run(f, 'update', fault);
        assert.notEqual(result.status, 0, result.stdout);
        assert.match(result.stderr, /backup path collision/);
        assert.equal(fs.statSync(f.app).ino, inode);
        const root = path.join(f.parent, '.imnota-backups.noindex');
        const stale = path.join(root, fs.readdirSync(root)[0]);
        if (fault === 'collision') assert.equal(fs.readFileSync(path.join(stale, 'marker'), 'utf8'), 'stale');
        else assert.ok(fs.lstatSync(stale).isSymbolicLink());
      });
    }

    for (const fault of ['interrupt', 'interrupt-failed-move']) {
      await t.test(`update: ${fault} after rename restores the previous bundle`, (t) => {
        const f = fixture(t);
        const inode = seedOld(f);
        const result = run(f, 'update', fault);
        assert.equal(result.status, 130, result.stderr);
        restored(f, inode, result);
      });
    }

    for (const fault of ['restore', 'move-aside']) {
      await t.test(`update: failed ${fault} preserves and reports the actual old-app path`, (t) => {
        const f = fixture(t);
        const inode = seedOld(f);
        const result = run(f, 'update', fault);
        assert.notEqual(result.status, 0, result.stdout);
        const match = result.stderr.match(/previous app is preserved at: (.+)/);
        assert.ok(match, result.stderr);
        assert.equal(fs.statSync(match[1]).ino, inode);
        assert.equal(fs.readFileSync(path.join(match[1], 'previous-installation'), 'utf8'), 'previous');
        assert.doesNotMatch(result.stderr, /installation was left in place/);
      });
    }

    for (const holderKind of ['install', 'update']) {
      await t.test(`${holderKind}: live transaction excludes the other installer`, async (t) => {
        const f = fixture(t);
        seedOld(f);
        const holder = spawn('/bin/bash', invocation(holderKind), {
          env: environment(f, 'hold', holderKind),
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: 180000,
        });
        const completion = new Promise((resolve) => holder.once('close', resolve));
        t.after(async () => {
          if (!holder.stdin.destroyed) holder.stdin.end('release\n');
          await completion;
          stopFixtureProcesses(f.root);
        });
        let output = '';
        let errors = '';
        holder.stderr.on('data', (data) => {
          errors += data;
        });
        await new Promise((resolve, reject) => {
          const deadline = setTimeout(() => reject(new Error(`No launch handoff: ${errors}`)), 120000);
          holder.once('error', reject);
          holder.once('exit', () => {
            clearTimeout(deadline);
            reject(new Error(`Holder exited before handoff: ${errors}`));
          });
          holder.stdout.on('data', (data) => {
            output += data;
            if (output.includes('ready\n')) {
              clearTimeout(deadline);
              resolve();
            }
          });
        });
        const inode = fs.statSync(f.app).ino;
        const recoveryRoot =
          holderKind === 'install'
            ? path.join(
                f.parent,
                fs.readdirSync(f.parent).find((name) => name.startsWith('.imnota-install.')),
              )
            : path.join(f.parent, '.imnota-backups.noindex');
        const recovery = path.join(
          recoveryRoot,
          holderKind === 'install'
            ? 'previous-Imnota.app'
            : fs.readdirSync(recoveryRoot).find((name) => name.startsWith('.rollback-')),
        );
        const recoveryInode = fs.statSync(recovery).ino;
        const contender = run(f, holderKind === 'install' ? 'update' : 'install');
        assert.notEqual(contender.status, 0, contender.stdout);
        assert.match(contender.stderr, /Another (install\/update|update) may be running/);
        assert.equal(fs.statSync(f.app).ino, inode);
        assert.equal(fs.statSync(recovery).ino, recoveryInode);
        assert.ok(fs.existsSync(path.join(f.parent, '.imnota-update.lock', 'pid')));
        holder.stdin.end('release\n');
        assert.equal(await completion, 0, errors);
        stopFixtureProcesses(f.root);
        assert.deepEqual(fs.readdirSync(f.parent), ['Imnota.app']);
      });
    }
  },
);
