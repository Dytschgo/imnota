import { snapshot, renderApp } from './__tests__/app-fixtures';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Profiler, type ProfilerOnRenderCallback } from 'react';
import type { ImnotaBridge } from '../shared/types';
import { DEFAULT_PREFERENCE_SETTINGS } from '../shared/preferences';
import { useAppStore } from './store';
import { SettingsView } from './settings/SettingsView';
import { OnboardingDemo } from './app/lazy-surfaces';
import App from './App';

describe('feedback controls', () => {
  it.each([null, '/tmp/imnota-smoke-fresh'])(
    'settles fresh-profile startup without pin or settings writes (workspace: %s)',
    async (workspacePath) => {
      const previousState = useAppStore.getState();
      const previousStorage = { ...localStorage };
      localStorage.clear();
      useAppStore.setState({
        snapshot: null,
        projects: [],
        recentCollections: [],
        view: 'projects',
        search: '',
        navigationOpen: true,
        settings: { ...previousState.settings, workspacePath: null },
      });
      const getSettings = vi.fn<ImnotaBridge['getSettings']>(async () => ({
        ...previousState.settings,
        workspacePath,
      }));
      const listProjects = vi.fn<ImnotaBridge['listProjects']>(async () => []);
      const getPreferenceSettings = vi.fn<ImnotaBridge['getPreferenceSettings']>(async () => ({
        ok: true,
        value: {
          settings: DEFAULT_PREFERENCE_SETTINGS,
          profile: { settingsFileExists: false, migratedFromLegacyProfile: false },
        },
      }));
      const idleProjectCalls = {
        loadProject: vi.fn<ImnotaBridge['loadProject']>(),
        startProjectWatch: vi.fn<ImnotaBridge['startProjectWatch']>(),
        onProjectWatchEvent: vi.fn<ImnotaBridge['onProjectWatchEvent']>(),
        reloadWatchedProject: vi.fn<ImnotaBridge['reloadWatchedProject']>(),
        updateProjectMetadata: vi.fn<ImnotaBridge['updateProjectMetadata']>(),
        saveProject: vi.fn<ImnotaBridge['saveProject']>(),
        saveProjectCompareAndSwap: vi.fn<ImnotaBridge['saveProjectCompareAndSwap']>(),
        saveScreenshotContent: vi.fn<ImnotaBridge['saveScreenshotContent']>(),
        setSettings: vi.fn<ImnotaBridge['setSettings']>(),
        setPreferenceSettings: vi.fn<ImnotaBridge['setPreferenceSettings']>(),
      };
      const onRender = vi.fn<ProfilerOnRenderCallback>(() => {
        // Fail at the render boundary rather than letting an effect loop run until the test deadline.
        if (onRender.mock.calls.length > 100)
          throw new Error('Fresh-profile startup exceeded 100 commits; possible render/effect loop.');
      });
      let view!: ReturnType<typeof renderApp>;
      // Onboarding is a separate chunk; load it first so fake timers cannot hold its first render.
      await OnboardingDemo.preload();
      vi.useFakeTimers();
      try {
        await act(async () => {
          view = renderApp(
            {
              getSettings,
              listProjects,
              getPreferenceSettings,
              getNativePerformanceProfile: async () => ({
                ok: true,
                value: {
                  platform: 'linux',
                  performanceClass: 'standard',
                  reducedEffectsRecommended: false,
                  reasons: [],
                },
              }),
              ...idleProjectCalls,
            },
            false,
            { resumeRecent: true, onRender },
          );
        });
        expect(screen.getByText(/Pin a project from Recent/)).toBeInTheDocument();
        expect(screen.getByText('No recently opened collections.')).toBeInTheDocument();
        if (workspacePath) {
          expect(document.querySelector('.library')).toBeInTheDocument();
          expect(screen.getByText('Your project library is empty')).toBeInTheDocument();
          expect(screen.getByTestId('onboarding-dialog')).toBeInTheDocument();
        } else {
          expect(screen.getByRole('button', { name: 'Choose workspace' })).toBeInTheDocument();
        }
        // Drain scheduled work once; this advances virtual time without sleeps or retrying assertions.
        await act(async () => {
          await vi.runOnlyPendingTimersAsync();
        });
        await act(async () => {
          view.rerender(
            <Profiler id="startup" onRender={onRender}>
              <App />
            </Profiler>,
          );
        });
        await act(async () => {
          await vi.runOnlyPendingTimersAsync();
        });
        expect(screen.getByText(/Pin a project from Recent/)).toBeInTheDocument();
        expect(screen.getByText('No recently opened collections.')).toBeInTheDocument();
        expect(useAppStore.getState().settings.workspacePath).toBe(workspacePath);
        expect(getSettings).toHaveBeenCalledOnce();
        expect(getPreferenceSettings).toHaveBeenCalledOnce();
        expect(listProjects).toHaveBeenCalledTimes(workspacePath ? 1 : 0);
        for (const call of Object.values(idleProjectCalls)) expect(call).not.toHaveBeenCalled();
        expect(localStorage.getItem('imnota:sidenav-disclosures')).toBeNull();
        expect(useAppStore.getState().snapshot).toBeNull();
      } finally {
        cleanup();
        vi.useRealTimers();
        useAppStore.setState(previousState);
        localStorage.clear();
        for (const [key, value] of Object.entries(previousStorage)) localStorage.setItem(key, value);
      }
    },
  );

  it('resumes the most recent project when no session page is saved', async () => {
    localStorage.removeItem('imnota:last-session');
    const loadProject = vi.fn(async () => snapshot);
    renderApp(
      {
        listProjects: async () => [
          { ...snapshot.project, projectPath: snapshot.projectPath, icon: 'target' },
        ],
        loadProject,
      },
      false,
      { resumeRecent: true },
    );
    await waitFor(() => expect(loadProject).toHaveBeenCalledWith(snapshot.projectPath));
    expect(screen.queryByTestId('library-full-search')).not.toBeInTheDocument();
  });

  it('restores a settings checkpoint instead of the most recent project', async () => {
    localStorage.setItem(
      'imnota:last-session',
      JSON.stringify({
        workspacePath: '/workspace',
        view: 'settings',
        projectPath: null,
        collectionId: '001-collection',
        itemId: null,
        search: 'saved search',
        savedAt: new Date().toISOString(),
      }),
    );
    renderApp();
    await screen.findByTestId('settings-view');
    expect(useAppStore.getState().search).toBe('saved search');
    expect(localStorage.getItem('imnota:last-session')).toBeNull();
  });

  it('keeps appearance out of workspace settings and reports preference failures', async () => {
    const setSettings = vi.fn(async () => ({ ...useAppStore.getState().settings }));
    window.imnota = {
      setSettings,
      onUpdateStatus: () => () => {},
      getUpdateStatus: async () => ({ state: 'idle' as const }),
    } as unknown as ImnotaBridge;
    render(<SettingsView />);

    expect(screen.getByRole('button', { name: 'Appearance' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('heading', { name: 'Privacy' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Workspace' }));
    expect(screen.queryByRole('heading', { name: 'Privacy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Dark' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    await act(async () => undefined);
    expect(setSettings).not.toHaveBeenCalled();

    setSettings.mockRejectedValueOnce(new Error('unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Shortcuts' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Interface scale' }), { target: { value: '1.1' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('This preference could not be saved');
  });

  it('shows eligible release guidance once and leaves Later available when acknowledgement persistence fails', async () => {
    const preferences = {
      ...DEFAULT_PREFERENCE_SETTINGS,
      updates: { whatsNewAcknowledgedVersion: undefined },
    };
    const savePreferences = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'io-failure' as const, message: 'disk unavailable', retryable: true },
    }));
    renderApp({
      getUpdateStatus: async () => ({ state: 'idle', currentVersion: '0.2.8', channel: 'stable' }),
      getPreferenceSettings: async () => ({
        ok: true as const,
        value: {
          settings: preferences,
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
      setPreferenceSettings: savePreferences,
    });

    expect(await screen.findByTestId('whats-new-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(savePreferences).toHaveBeenCalledWith({ updates: { whatsNewAcknowledgedVersion: '0.2.8' } }),
    );
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
  });

  it('does not reopen acknowledged guidance on a repeat launch', async () => {
    renderApp({
      getUpdateStatus: async () => ({ state: 'idle', currentVersion: '0.2.8', channel: 'stable' }),
      getPreferenceSettings: async () => ({
        ok: true as const,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            updates: { whatsNewAcknowledgedVersion: '0.2.8' },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
    });
    await screen.findByTestId('app-shell');
    await screen.findByRole('heading', { name: 'Projects' });
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
  });

  it('replays what’s new from Settings after the version has been acknowledged', async () => {
    renderApp({
      getUpdateStatus: async () => ({ state: 'idle', currentVersion: '0.2.8', channel: 'stable' }),
      getPreferenceSettings: async () => ({
        ok: true as const,
        value: {
          settings: {
            ...DEFAULT_PREFERENCE_SETTINGS,
            updates: { whatsNewAcknowledgedVersion: '0.2.8' },
          },
          profile: { settingsFileExists: true, migratedFromLegacyProfile: false },
        },
      }),
    });
    await screen.findByTestId('app-shell');
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    await screen.findByTestId('settings-view');
    fireEvent.click(screen.getByRole('button', { name: 'What’s new' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replay what’s new' }));
    expect(await screen.findByTestId('whats-new-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
  });
});
