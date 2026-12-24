import { useCallback } from "react";

interface ViewTransitionLike {
  ready: Promise<void>;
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

      const x = origin?.x ?? window.innerWidth / 2;
      const y = origin?.y ?? window.innerHeight / 2;
      const maxRadius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y)
      );

      try {
        const vt = doc.startViewTransition(apply);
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
        apply();
      }
    },
    []
  );
}
