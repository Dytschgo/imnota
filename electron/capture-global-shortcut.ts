import {
  normalizeShortcut,
  resolveShortcutBindings,
  type ShortcutBindings,
} from '../src/shared/shortcuts.js';

interface GlobalShortcutApi {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

const ELECTRON_KEYS: Record<string, string> = {
  Alt: 'Alt',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  Backspace: 'Backspace',
  Ctrl: 'Control',
  Delete: 'Delete',
  End: 'End',
  Enter: 'Enter',
  Escape: 'Escape',
  Home: 'Home',
  Meta: 'Command',
  PageDown: 'PageDown',
  PageUp: 'PageUp',
  Shift: 'Shift',
  Space: 'Space',
  Tab: 'Tab',
};

/** Binding to register globally, or null when capture is unsupported, cleared, or OS-owned. */
export function resolveCaptureGlobalShortcut(input: {
  bindings: ShortcutBindings;
  processPlatform: NodeJS.Platform;
}): string | null {
  if (input.processPlatform !== 'win32' && input.processPlatform !== 'darwin') return null;
  const binding = resolveShortcutBindings(
    input.bindings,
    input.processPlatform === 'darwin' ? 'mac' : 'windows',
  )['capture.region'];
  if (!binding) return null;
  if (input.processPlatform === 'darwin' && /^Meta\+Shift\+[345]$/.test(binding)) return null;
  return binding;
}

/** Convert a stored Imnota binding to an Electron accelerator, or null if it cannot be registered. */
export function toElectronAccelerator(binding: string): string | null {
  const normalized = normalizeShortcut(binding, 'windows');
  if (!normalized) return null;
  const tokens = normalized.split('+');
  const key = tokens.at(-1)!;
  if (
    !ELECTRON_KEYS[key] &&
    !/^[\x21-\x7e]$/.test(key) &&
    !/^(?:F(?:[1-9]|1[0-9]|2[0-4])|Plus|Insert|Capslock|Numlock|Scrolllock|PrintScreen|VolumeUp|VolumeDown|VolumeMute|MediaNextTrack|MediaPreviousTrack|MediaStop|MediaPlayPause|num[0-9]|numdec|numadd|numsub|nummult|numdiv)$/i.test(
      key,
    )
  )
    return null;
  const parts = tokens.map((part) => ELECTRON_KEYS[part] ?? part);
  return parts.join('+');
}

/**
 * Registers only capture.region as a process-wide accelerator. Change, reset, and
 * clear replace or drop the previous registration. The callback is swapped in place
 * so a later window can receive the same accelerator without double-registering.
 */
export class CaptureGlobalShortcut {
  private accelerator: string | null = null;
  private trigger: () => void = () => undefined;
  private readonly fire = () => this.trigger();

  constructor(private readonly api: GlobalShortcutApi) {}

  sync(binding: string | null, onTrigger: () => void): boolean {
    this.trigger = onTrigger;
    const next = binding ? toElectronAccelerator(binding) : null;
    if (binding && !next) {
      this.clear();
      return false;
    }
    if (this.accelerator === next) return true;
    this.clear();
    if (!next) return true;
    try {
      if (!this.api.register(next, this.fire)) return false;
    } catch {
      return false;
    }
    this.accelerator = next;
    return true;
  }

  clear(): void {
    if (!this.accelerator) return;
    this.api.unregister(this.accelerator);
    this.accelerator = null;
  }

  get registeredAccelerator(): string | null {
    return this.accelerator;
  }
}
