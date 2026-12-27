import { useCallback } from "react";

interface ViewTransitionLike {
  ready: Promise<void>;
  updateCallbackDone?: Promise<void>;
  finished?: Promise<void>;
}

type DocumentWithVT = Document & {
  startViewTransition?: (callback: () => void) => ViewTransitionLike;
};

/**
 * Radial clip-path wipe radiating from the clicked swatch / trigger coordinate
 * when committing a new accent color. Falls back instantaneously when unsupported,
 * in body.low-graphics, or under prefers-reduced-motion.
 */
export function useAccentWipe() {
  return useCallback(
    (apply: () => void, origin?: { x: number; y: number } | null) => {
      if (typeof document === "undefined" || typeof window === "undefined") {
        apply();
        return;
      }

      const lowGraphics = document.body.classList.contains("low-graphics");
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const doc = document as DocumentWithVT;

      if (lowGraphics || reduced || typeof doc.startViewTransition !== "function") {
        apply();
        return;
      }

      const rawX = origin?.x;
      const rawY = origin?.y;
      const x = typeof rawX === "number" && Number.isFinite(rawX) ? rawX : window.innerWidth / 2;
      const y = typeof rawY === "number" && Number.isFinite(rawY) ? rawY : window.innerHeight / 2;
      const maxRadius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y)
      );

      let applied = false;
      const applyOnce = () => {
        if (applied) return;
        applied = true;
        apply();
      };

      try {
        const vt = doc.startViewTransition(applyOnce);
        vt.updateCallbackDone?.catch(() => {});
        vt.finished?.catch(() => {});
        vt.ready
          .then(() => {
            document.documentElement.animate(
              {
                clipPath: [
                  `circle(0px at ${x}px ${y}px)`,
                  `circle(${Math.ceil(maxRadius)}px at ${x}px ${y}px)`,
                ],
              },
              {
                duration: 420,
                easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                pseudoElement: "::view-transition-new(root)",
              }
            );
          })
          .catch(() => {});
      } catch {
        applyOnce();
      }
    },
    []
  );
}
