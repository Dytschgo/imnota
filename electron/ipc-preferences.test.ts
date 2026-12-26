// @vitest-environment node
import { expect, it, vi } from 'vitest';
import type { IpcHost } from './main.js';
import type { IpcRouter } from './ipc-router.js';
import { registerPreferenceIpc } from './ipc-preferences.js';
import { resolvePreferenceSettings } from '../src/shared/preference-settings.js';

it('refuses an unsupported capture accelerator before persisting preferences', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const persistApplicationSettings = vi.fn();
  registerPreferenceIpc(
    {
      handleWorkflow: (name: string, run: (...args: unknown[]) => unknown) => handlers.set(name, run),
    } as unknown as IpcRouter,
    {
      preferenceSettingsResult: resolvePreferenceSettings({}, false),
      persistApplicationSettings,
    } as unknown as IpcHost,
  );
  await expect(
    handlers.get('workflow:preferences:set')!(
      {},
      { shortcuts: { bindings: { 'capture.region': 'Ctrl+Alt+å' } } },
    ),
  ).rejects.toThrow('Capture screen area');
  expect(persistApplicationSettings).not.toHaveBeenCalled();
});

it('saves other shortcuts while an older unsupported capture key is unchanged', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const persistApplicationSettings = vi.fn();
  const preferenceSettingsResult = resolvePreferenceSettings({}, false);
  preferenceSettingsResult.settings.shortcuts.bindings['capture.region'] = 'Ctrl+Shift+Ö';
  registerPreferenceIpc(
    {
      handleWorkflow: (name: string, run: (...args: unknown[]) => unknown) => handlers.set(name, run),
    } as unknown as IpcRouter,
    { preferenceSettingsResult, persistApplicationSettings } as unknown as IpcHost,
  );
  const save = (capture: string) =>
    handlers.get('workflow:preferences:set')!(
      {},
      {
        shortcuts: {
          bindings: { ...preferenceSettingsResult.settings.shortcuts.bindings, 'capture.region': capture },
        },
      },
    );
  await save('Ctrl+Shift+Ö');
  expect(persistApplicationSettings).toHaveBeenCalledOnce();
  await expect(save('Ctrl+Shift+Ä')).rejects.toThrow('Capture screen area');
  expect(persistApplicationSettings).toHaveBeenCalledOnce();
});
