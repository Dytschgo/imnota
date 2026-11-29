import { useEffect, useRef } from 'react';

const MAX_AUTOSAVE_WAIT_MS = 1200;

/** Keep the quiet-period save, with a deadline that later edits do not move. */
export function useAutosaveCheckpoint<Key>(
  key: Key | null,
  revision: number,
  quietPeriodMs: number,
  save: (key: Key) => Promise<boolean>,
) {
  const pending = useRef<{ key: Key; deadline: number } | null>(null);

  useEffect(() => {
    if (key === null) {
      pending.current = null;
      return;
    }

    const now = performance.now();
    if (!pending.current || pending.current.key !== key)
      pending.current = { key, deadline: now + MAX_AUTOSAVE_WAIT_MS };
    const remaining = Math.max(0, pending.current.deadline - now);
    const timer = window.setTimeout(
      () => {
        // The existing save owner drains newer edits and surfaces failures. A
        // checkpoint failure does not by itself schedule another write.
        pending.current = null;
        void save(key);
      },
      Math.min(quietPeriodMs, remaining),
    );
    return () => window.clearTimeout(timer);
  }, [key, revision, quietPeriodMs, save]);
}
