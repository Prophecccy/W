import { useCallback, useEffect, useRef } from "react";

const MEMORY_PREFIX = "w_scroll_mem:";

/**
 * Preserves scrollTop across tab switches, modal opens, and route transitions.
 */
export function useScrollMemory<T extends HTMLElement>(key: string) {
  const ref = useRef<T | null>(null);
  const fullKey = `${MEMORY_PREFIX}${key}`;

  const save = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    try {
      sessionStorage.setItem(fullKey, String(el.scrollTop));
    } catch {
      /* ignore storage quota issues */
    }
  }, [fullKey]);

  const restore = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    try {
      const raw = sessionStorage.getItem(fullKey);
      if (raw !== null) {
        const y = Number(raw);
        if (Number.isFinite(y) && y >= 0) {
          requestAnimationFrame(() => {
            if (ref.current) ref.current.scrollTop = y;
          });
        }
      }
    } catch {
      /* ignore storage errors */
    }
  }, [fullKey]);

  useEffect(() => {
    restore();
    return () => save();
  }, [restore, save]);

  return { ref, save, restore };
}
