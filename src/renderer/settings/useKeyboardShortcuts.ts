import { useEffect, useMemo } from 'react';
import {
  SHORTCUT_ACTIONS,
  detectShortcutPlatform,
  findShortcutConflicts,
  resolveShortcutBindings,
  shortcutMatchesEvent,
  shouldIgnoreShortcutEvent,
  type ShortcutActionId,
  type ShortcutBindings,
  type ShortcutPlatform,
} from '../../shared/shortcuts';

type ShortcutHandler = (event: KeyboardEvent) => void;

export interface UseKeyboardShortcutsOptions {
  bindings: ShortcutBindings;
  handlers: Partial<Record<ShortcutActionId, ShortcutHandler>>;
  platform?: ShortcutPlatform;
}

export function useKeyboardShortcuts({
  bindings,
  handlers,
  platform = detectShortcutPlatform(),
}: UseKeyboardShortcutsOptions): void {
  const resolved = useMemo(() => resolveShortcutBindings(bindings, platform), [bindings, platform]);
  const conflictingActions = useMemo(
    () => new Set(findShortcutConflicts(resolved).flatMap((conflict) => conflict.actionIds)),
    [resolved],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreShortcutEvent(event)) return;
      if (event.target instanceof Element && event.target.closest('[data-content-editor="drawing"]')) return;
      const action = SHORTCUT_ACTIONS.find(
        ({ id }) =>
          !conflictingActions.has(id) &&
          Boolean(handlers[id]) &&
          shortcutMatchesEvent(event, resolved[id], platform),
      );
      if (!action) return;
      event.preventDefault();
      handlers[action.id]?.(event);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [conflictingActions, handlers, platform, resolved]);
}
