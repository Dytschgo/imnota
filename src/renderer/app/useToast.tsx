import { useCallback, useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useAppStore } from '../store';
import { nativeFaultReceiverPresent } from './native-fault-gate';

/** Plain confirmations. Long enough to read one short sentence, then gone. */
export const TOAST_STATUS_MS = 2000;
/** Undo confirmations. Longer than a plain confirmation, then gone on their own. */
export const TOAST_ACTION_MS = 4000;

type ToastNotification = {
  message: string;
  action?: { label: string; run(): void };
  durationMs: number;
  generation: number;
  projectPath: string | null;
};

export function useToast(projectPath: string | undefined, errorVisible: boolean) {
  const [toast, setToast] = useState<ToastNotification | null>(null);
  const toastTimer = useRef<number | null>(null);
  const toastGeneration = useRef(0);
  const toastHold = useRef(0);
  const toastErrorPaused = useRef(false);
  const toastLifetime = useRef<{ generation: number; durationMs: number } | null>(null);
  const clearToastTimer = useCallback(() => {
    if (toastTimer.current !== null) {
      window.clearTimeout(toastTimer.current);
      toastTimer.current = null;
    }
  }, []);
  const armToastTimer = useCallback(
    (generation: number, durationMs: number) => {
      clearToastTimer();
      toastTimer.current = window.setTimeout(() => {
        if (toastGeneration.current !== generation) return;
        toastTimer.current = null;
        toastLifetime.current = null;
        toastHold.current = 0;
        setToast(null);
      }, durationMs);
    },
    [clearToastTimer],
  );
  useEffect(() => clearToastTimer, [clearToastTimer]);
  const showToast = useCallback(
    (message: string, action?: ToastNotification['action']) => {
      const generation = ++toastGeneration.current;
      const durationMs = action ? TOAST_ACTION_MS : TOAST_STATUS_MS;
      toastHold.current = 0;
      toastLifetime.current = { generation, durationMs };
      setToast({
        message,
        action,
        durationMs,
        generation,
        projectPath: useAppStore.getState().snapshot?.projectPath ?? null,
      });
      armToastTimer(generation, durationMs);
    },
    [armToastTimer],
  );
  const holdToast = useCallback(() => {
    toastHold.current += 1;
    clearToastTimer();
  }, [clearToastTimer]);
  const releaseToast = useCallback(() => {
    toastHold.current = Math.max(0, toastHold.current - 1);
    const lifetime = toastLifetime.current;
    if (toastHold.current > 0 || toastErrorPaused.current || !lifetime) return;
    armToastTimer(lifetime.generation, lifetime.durationMs);
  }, [armToastTimer]);
  const dismissToast = useCallback(
    (generation?: number) => {
      if (generation !== undefined && toastGeneration.current !== generation) return;
      toastHold.current = 0;
      toastLifetime.current = null;
      clearToastTimer();
      setToast(null);
    },
    [clearToastTimer],
  );
  // An error notice covers the toast. Keep an Undo offer alive until it can be seen again.
  const hiddenActionToast = errorVisible && toast?.action ? toast.generation : null;
  useEffect(() => {
    toastErrorPaused.current = hiddenActionToast !== null;
    // Removing the toast does not emit mouseleave. Discard holds from its old DOM node.
    toastHold.current = 0;
    if (hiddenActionToast !== null) clearToastTimer();
    else if (toastLifetime.current) {
      const { generation, durationMs } = toastLifetime.current;
      armToastTimer(generation, durationMs);
    }
  }, [hiddenActionToast, clearToastTimer, armToastTimer]);
  useEffect(() => {
    if (toast?.action && toast.projectPath !== (projectPath ?? null)) dismissToast(toast.generation);
  }, [projectPath, toast, dismissToast]);
  const notification = toast && !errorVisible && (
    <div
      className="toast"
      {...(nativeFaultReceiverPresent
        ? {
            'data-fault-generation': toast.generation,
            'data-fault-duration': toast.durationMs,
            'data-fault-holds': toastHold.current,
          }
        : {})}
      role="status"
      onMouseOver={(event) => {
        // A native mouseover can arrive without the paired mouseout that
        // React's synthesized enter expects. Ignore moves within the toast.
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
          holdToast();
      }}
      onMouseOut={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
          releaseToast();
      }}
      onFocus={holdToast}
      onBlur={releaseToast}
    >
      <Check size={14} aria-hidden="true" />
      <span>{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            const generation = toast.generation;
            toast.action?.run();
            dismissToast(generation);
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
  return { showToast, notification };
}
