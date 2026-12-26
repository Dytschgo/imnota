# PR test coverage map

Policy introduced in PR #36. This map describes application-impact PRs and full validation runs; [prose-only PRs](ci-routing.md) use the separately reviewed documentation route. The full suite remains in Linux `quality`. Package jobs run `test:platform`: the same default discovery minus the exact renderer paths in [the policy](../tests/platform-test-policy.json), followed by all script tests. The policy regression test rejects stale paths, so deleting an excluded test also requires removing its policy entry. Hosted share contracts, the three service jobs, actual packaged walkthroughs, and Windows visual checks remain unchanged. Nightly keeps its full-suite command. [Stable release CI](stable-release-ci.md) runs the full suite once in quality and the platform subset plus all script tests in every package job.

## Why the renderer exclusions are safe

These current tests exercise pure geometry/state/planning or jsdom interactions. Their native bridges, clipboard calls, persistence, theme queries, images, and canvas operations are mocked or injected. Platform values are explicit test inputs. Repeating them on a different host does not make those mocks native: for example, jsdom's navigator platform is empty, while the App fixture reports Windows. Actual host behavior stays covered by retained Electron/shared tests and packaged native walkthroughs.

Every exclusion is an exact reviewed file path; wildcard patterns, stale paths, and duplicates are rejected by the platform configuration. New and unlisted test files retain all-platform execution automatically. New cases in an excluded file follow that file's policy until it is reclassified. Existing excluded tests must be reclassified if they gain host-dependent behavior. Review production dependencies as well as test mocks when changing the policy. Shared tests are retained because several exercise real filesystem, recovery, path and update behavior despite living outside `electron/`.

Unknown or broad behavior retains the existing platform and packaged checks. Only the narrowly classified prose-only PR route skips application work; main pushes and release validation remain full. For a broad platform investigation, `IMNOTA_FULL_PLATFORM_TESTS=1` restores the entire application suite in the platform command. The full quality suite remains unaffected by that setting whenever application validation runs.

The September 22 review additionally classified `CaptureDestinationDialog`, `capture-destination`, `FloatingUpdateControl`, and `WhatsNew`. These use synthetic project/release inputs, callback spies, and jsdom focus/interaction checks; they do not capture a real display, install an update, or read project files. They still run in full quality. The former `CaptureDisplayDialog` and its test/policy entry were removed when direct selection across all displays replaced the monitor chooser; App and native capture checks protect that outcome. Native capture, updater, keyboard navigation, and filesystem coverage stays in the platform suites and packaged walkthroughs. `tests/platform-test-policy.test.ts` protects additive exclusions, the full-suite override, and rejection of duplicate, wildcard, stale, native, or shared paths.

## Inventory and measurements

List the current suites from the checkout. The [platform policy](../tests/platform-test-policy.json) is the complete list of exclusions.

```sh
corepack pnpm exec vitest list --filesOnly
corepack pnpm exec vitest list --filesOnly --config vitest.platform.config.ts
```

For local work, use [focused checks](development.md#testing-local-changes). The original Windows timings and file counts are in the [historical inventory](history/pr-test-inventory.md).

## Other test runners and native coverage

The routing change itself did not delete test cases or assertions. `test` and `test:platform` both finish with `node --test "scripts/*.test.mjs"`, so every script test under `scripts/` runs without being listed by hand; the default `test` still runs the complete Vitest and Node suites. Every `electron/` and `src/shared/` test that never touches a DOM declares `// @vitest-environment node`, so it skips the jsdom boot and the jest-dom setup (`src/test/setup.ts` loads jest-dom only when a DOM exists) that the renderer tests need. `src/test/vitest-environment-policy.test.ts` enforces this and records each DOM exemption with its reason: `shortcuts.test.ts` keeps jsdom for real `KeyboardEvent`s, and the canvas-basics smoke-state and two smoke-native-driver tests read rendered markup. Files stay in a single Vitest project on purpose: splitting them into per-environment projects makes Vitest order files by project, which packed the real-fsync persistence tests together and doubled their durations on the hosted Windows and macOS disks. Existing required job names and release gating remain unchanged. Validate artifact scope and job dependencies are documented in [CI artifacts](ci-artifacts.md) and [CI routing](ci-routing.md).

## IPC boundary inventory

`electron/ipc-boundary.test.ts` executes the preload with a recording Electron
bridge, registers each real handler module with the router, and checks that
invoked channels, registrations and explicit contracts stay consistent. It
executes the sender predicate and capture registrar extracted from `main.ts`
without app startup. Native dependencies are injected; this is contract and
permission-boundary evidence, not a native capture walkthrough.

The suite rejects malformed payloads before handler work and exercises workspace
containment, traversal, Windows drive/UNC forms and real links/junctions. Delegated
path authorization and platform capture permission gates are identified as
separate coverage boundaries. These tests remain in default all-platform discovery.
After integrating router scheduling changes, rerun the boundary suite together
with `electron/ipc-router.test.ts` and the full application suite.
