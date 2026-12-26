import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';

const script = fileURLToPath(new URL('./verify-mac.sh', import.meta.url));
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
for (const [mode, failure] of [
  ['smoke', ''],
  ['clipboard', ''],
  ['smoke', 'extraction'],
  ['smoke', 'walkthrough'],
  ['faults', ''],
  ['faults', 'walkthrough'],
]) {
  test(
    `Mac verification cleans only ordinary extraction (${mode}, ${failure || 'success'})`,
    { skip: !fs.existsSync(bash) },
    () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'imnota-verify-mac-'));
      try {
        fs.mkdirSync(path.join(root, 'release'));
        fs.writeFileSync(path.join(root, 'release/Imnota-1.2.3-universal-mac.zip'), 'synthetic');
        const result = spawnSync(
          bash,
          [
            '-c',
            `
mktemp() { mkdir "$TEST_ROOT/extracted"; printf '%s' "$TEST_ROOT/extracted"; }
ditto() {
  printf synthetic > "$4/extracted-bytes"
  [[ "$FAILURE" != extraction ]] || return 19
  mkdir -p "$4/Imnota.app/Contents/Resources"
  printf '#!/bin/bash\\nprintf "[]"\\n' > "$4/Imnota.app/Contents/Resources/imnota-capture-helper"
  printf '#!/bin/bash\\nprintf no-acl\\n' > "$4/Imnota.app/Contents/Resources/imnota-security-observer"
  command chmod +x "$4/Imnota.app/Contents/Resources/"*
}
codesign() { :; }
lipo() { :; }
chmod() { :; }
/usr/libexec/PlistBuddy() { printf 13.0.0; }
node() {
  if [[ "$1" == -e ]]; then cat >/dev/null; fi
  if [[ "$1" == scripts/smoke.mjs && "$FAILURE" == walkthrough ]]; then return 23; fi
}
script_path=$1
shift
source "$script_path" ${mode === 'faults' ? '--faults' : ''}
`,
            'test',
            script.replaceAll('\\', '/'),
          ],
          {
            cwd: root,
            encoding: 'utf8',
            env: {
              ...process.env,
              TEST_ROOT: root.replaceAll('\\', '/'),
              FAILURE: failure,
              IMNOTA_EXPECT_VERSION: '1.2.3',
              IMNOTA_SMOKE_MODE: mode === 'clipboard' ? 'clipboard' : 'smoke',
            },
          },
        );
        assert.equal(
          result.status,
          failure === 'extraction' ? 19 : failure === 'walkthrough' ? 23 : 0,
          `${result.stdout}\n${result.stderr}`,
        );
        assert.equal(fs.existsSync(path.join(root, 'extracted')), mode === 'faults');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
