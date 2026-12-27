import { useCallback, useEffect, useRef } from "react";

const MEMORY_PREFIX = "w_scroll_mem:";

/**
 * Preserves scrollTop across tab switches, modal opens, and route transitions.
 */
export function useScrollMemory<T extends HTMLElement>(key: string, ready = true) {
  const ref = useRef<T | null>(null);
  const fullKey = `${MEMORY_PREFIX}${key}`;
  const rafRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef<number | null>(null);

  const persistValue = useCallback(
    (scrollTop: number) => {
      if (!Number.isFinite(scrollTop) || scrollTop < 0) return;
      try {
        sessionStorage.setItem(fullKey, String(scrollTop));
      } catch {
        /* ignore storage quota issues */
      }
    },
    [fullKey]
  );

  const save = useCallback(() => {
    const el = ref.current;
    if (el) {
      lastScrollTopRef.current = el.scrollTop;
      persistValue(el.scrollTop);
    } else if (lastScrollTopRef.current !== null) {
      persistValue(lastScrollTopRef.current);
    }
  }, [persistValue]);

  const restore = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    try {
      const raw = sessionStorage.getItem(fullKey);
      let targetY = 0;
      if (raw !== null) {
        const y = Number(raw);
        if (Number.isFinite(y) && y >= 0) {
          targetY = y;
        }
      }
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        if (ref.current) {
          ref.current.scrollTop = targetY;
          lastScrollTopRef.current = targetY;
        }
      });
    } catch {
      /* ignore storage errors */
    }
  }, [fullKey]);

  useEffect(() => {
    if (!ready) return;
    const el = ref.current;
    if (!el) return;
    lastScrollTopRef.current = null;
    restore();

    const onScroll = () => {
      lastScrollTopRef.current = el.scrollTop;
      persistValue(el.scrollTop);
    };
    el.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      el.removeEventListener("scroll", onScroll);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (lastScrollTopRef.current !== null) {
        persistValue(lastScrollTopRef.current);
      } else {
        persistValue(el.scrollTop);
      }
    };
  }, [restore, persistValue, ready]);

  return { ref, save, restore };
}
