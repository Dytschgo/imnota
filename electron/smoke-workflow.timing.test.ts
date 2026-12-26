// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';

const source = readFileSync(new URL('./smoke-workflow.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('smoke-workflow.ts', source, ts.ScriptTarget.Latest, true);
const workflow = ast.statements.find(
  (statement): statement is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === 'exercisePromptWorkflow',
)!;
const executable = ts.transpile(workflow.getText(ast), { target: ts.ScriptTarget.ES2022 });

it.each(['linux', 'win32'])(
  'measures prompt readiness before captures, copies and receiver checks (%s)',
  async (platform) => {
    let clock = 0;
    let readyAt = 0;
    let published = false;
    const later = () => {
      clock += 1000;
    };
    const set = { name: 'set' };
    const clipboard = { text: 'synthetic Markdown', png: Buffer.from('synthetic PNG') };
    const driver = {
      browserWindow: { getNativeWindowHandle: () => Buffer.alloc(0) },
      waitFor: async () => {
        clock += 10;
      },
      resize: later,
      capture: later,
      clickPoint: later,
      evaluate: async (script: string) => {
        later();
        if (script.includes('completedStatus:'))
          return {
            states: [
              {
                label: script.includes('const observed = window.__imnotaReopenProgress;')
                  ? 'Loading saved bundles'
                  : 'Copying Bundle',
                hasPercentage: false,
                hasProgressbar: false,
              },
            ],
            completedStatus: null,
          };
      },
    };
    const result = (await runInNewContext(
      `${executable}\nexercisePromptWorkflow(driver, {}, 'project', options)`,
      {
        driver,
        options: {
          copyActions: 1,
          verifyWindowsCopyVariants: platform === 'win32',
          artifactDirectory: platform === 'win32' ? 'artifacts' : undefined,
          artifacts: [],
        },
        process: { platform },
        performance: { now: () => clock },
        SMOKE_UI_CONTRACT: { shareBundles: [], contextBuilder: [], promptDialog: [{}, {}] },
        SMOKE_VIEWPORTS: [{}, {}, {}, {}],
        promptSets: async () => (published ? [set] : []),
        existsAny: async () => true,
        clickAny: async () => {
          clock += 10;
        },
        promptCards: async () => {
          clock += 10;
          readyAt = clock;
          return [{ copyLabel: 'Copy', text: 'Canvas 2 × 2' }];
        },
        selectedScreenshotForCapture: later,
        verifyPromptCopyOptions: later,
        selectedPromptCopyFunction: async () => ({ label: 'Copy files', preference: 'files' }),
        choosePromptCopyFunction: later,
        closePromptDialog: later,
        promptActionPoint: later,
        waitForNewPromptSet: async () => {
          later();
          published = true;
          return set;
        },
        waitForPromptCopyClipboard: later,
        waitForPromptGrants: later,
        verifyPromptSet: later,
        assertPromptFileClipboard: later,
        assertPromptRichClipboard: async () => {
          later();
          return clipboard;
        },
        assertWorkflowFailure: later,
        promptCopyLabels: { files: 'Copy files', rich: 'Copy rich', 'files-rich': 'Copy both' },
        nativeClipboard: {
          writeText: later,
          readImage: async () => ({ getSize: () => ({ width: 2, height: 2 }) }),
        },
        promptBundlePaths: later,
        exerciseDotNetBitmapClipboardSmoke: later,
        exerciseOleClipboardSmoke: later,
        exerciseChromiumClipboardSmoke: later,
        fs: { writeFile: later },
        path: { join: () => 'artifact' },
      },
    )) as { renderMs: number };
    expect(result.renderMs).toBe(readyAt);
    expect(clock).toBeGreaterThan(readyAt + 1000);
  },
);
