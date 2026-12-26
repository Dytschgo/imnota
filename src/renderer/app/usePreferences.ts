import { isCommittedWriteWarning } from '../../shared/write-outcome';
import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_PREFERENCE_SETTINGS,
  type AppearancePreferences,
  type OnboardingPreferences,
  type PreferenceSettings,
  type PreferenceSettingsResult,
  type ShortcutPreferences,
  type AgentAccessPreferences,
} from '../../shared/preferences';
import type { BackupPreferences } from '../../shared/backups';
import type {
  NativeCapabilities,
  NativePerformanceProfile,
  PreferenceSettingsUpdate,
} from '../../shared/workflow-bridge';
import { workflowMessage, workflowValue } from './workflow';

const UNKNOWN_PERFORMANCE: NativePerformanceProfile = {
  platform: 'unknown',
  performanceClass: 'standard',
  reducedEffectsRecommended: false,
};
const UNKNOWN_CAPABILITIES: NativeCapabilities = {
  fileClipboard: false,
  globalCaptureShortcutRegistered: false,
};

interface PreferenceController {
  result: PreferenceSettingsResult | null;
  settings: PreferenceSettings;
  performance: NativePerformanceProfile;
  capabilities: NativeCapabilities;
  loading: boolean;
  saving: boolean;
  error: string;
  saveAppearance(value: AppearancePreferences): Promise<void>;
  saveShortcuts(value: ShortcutPreferences): Promise<void>;
  saveBackups(value: BackupPreferences): Promise<void>;
  saveOnboarding(value: OnboardingPreferences): Promise<void>;
  saveNativeCopy(value: PreferenceSettings['nativeCopy']): Promise<void>;
  savePromptExport(value: PreferenceSettings['promptExport']): Promise<void>;
  saveCapture(value: PreferenceSettings['capture']): Promise<void>;
  saveUpdates(value: PreferenceSettings['updates']): Promise<void>;
  saveAgentAccess(value: AgentAccessPreferences): Promise<void>;
  clearError(): void;
}

export function usePreferences(): PreferenceController {
  const [result, setResult] = useState<PreferenceSettingsResult | null>(null);
  const [performance, setPerformance] = useState(UNKNOWN_PERFORMANCE);
  const [capabilities, setCapabilities] = useState(UNKNOWN_CAPABILITIES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const bridge = window.imnota;
    void Promise.all([
      Promise.resolve().then(() => bridge.getPreferenceSettings()),
      Promise.resolve().then(() => bridge.getNativePerformanceProfile()),
      Promise.resolve()
        .then(() => bridge.getNativeCapabilities())
        .then(workflowValue)
        .catch(() => UNKNOWN_CAPABILITIES),
    ])
      .then(([settingsResult, performanceResult, capabilitiesResult]) => {
        if (!active) return;
        setResult(workflowValue(settingsResult));
        setPerformance(workflowValue(performanceResult));
        setCapabilities(capabilitiesResult);
      })
      .catch((reason) => {
        if (active)
          setError(workflowMessage(reason, 'Preferences could not be loaded. Safe defaults are active.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const save = useCallback(async (update: PreferenceSettingsUpdate) => {
    setSaving(true);
    setError('');
    try {
      const bridge = window.imnota;
      const next = workflowValue(await bridge.setPreferenceSettings(update));
      setResult(next);
      try {
        setCapabilities(workflowValue(await bridge.getNativeCapabilities()));
      } catch {
        /* Keep the last known host capabilities if the follow-up read fails. */
      }
    } catch (reason) {
      if (isCommittedWriteWarning(reason)) {
        try {
          setResult(workflowValue(await window.imnota.getPreferenceSettings()));
          setCapabilities(workflowValue(await window.imnota.getNativeCapabilities()));
        } catch {
          /* Preserve the durability warning when readback is unavailable. */
        }
      }
      setError(
        workflowMessage(
          reason,
          'The preference save could not be confirmed. Review the current setting before trying again.',
        ),
      );
      throw reason;
    } finally {
      setSaving(false);
    }
  }, []);

  return {
    result,
    settings: result?.settings ?? DEFAULT_PREFERENCE_SETTINGS,
    performance,
    capabilities,
    loading,
    saving,
    error,
    saveAppearance: (appearance) => save({ appearance }),
    saveShortcuts: (shortcuts) => save({ shortcuts }),
    saveBackups: (backups) => save({ backups }),
    saveOnboarding: (onboarding) => save({ onboarding }),
    saveNativeCopy: (nativeCopy) => save({ nativeCopy }),
    savePromptExport: (promptExport) => save({ promptExport }),
    saveCapture: (capture) => save({ capture }),
    saveUpdates: (updates) => save({ updates }),
    saveAgentAccess: (agentAccess) => save({ agentAccess }),
    clearError: () => setError(''),
  };
}
