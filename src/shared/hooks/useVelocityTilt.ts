import { useCallback, useEffect, useRef } from "react";

/**
 * Velocity-driven tilt for floating slider numeric bubbles.
 * Mutates transform directly via rAF (zero React re-renders during drag).
 */
export function useVelocityTilt<T extends HTMLElement>(maxDeg = 10) {
  const ref = useRef<T | null>(null);
  const lastRef = useRef<{ val: number; time: number } | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reset = useCallback(() => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    const el = ref.current;
    if (el) el.style.transform = "rotate(0deg)";
    lastRef.current = null;
  }, []);

  const notifyValue = useCallback(
    (value: number) => {
      if (!Number.isFinite(value)) return;
      const el = ref.current;
      if (!el) return;
      if (
        typeof document !== "undefined" &&
        document.body.classList.contains("low-graphics")
      ) {
        return;
      }
      if (
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ) {
        return;
      }

      const now = performance.now();
      const prev = lastRef.current;
      lastRef.current = { val: value, time: now };

      if (prev) {
        const dt = Math.max(8, now - prev.time);
        const velocity = ((value - prev.val) / dt) * 100;
        const angle = Math.max(-maxDeg, Math.min(maxDeg, -velocity * 0.45));
        if (Number.isFinite(angle)) {
          el.style.transform = `rotate(${angle.toFixed(2)}deg)`;
        }
      }

      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
      settleTimerRef.current = setTimeout(reset, 140);
    },
    [maxDeg, reset]
  );

  useEffect(() => {
    return () => {
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    };
  }, []);

  return { ref, notifyValue, reset };
}
