import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";

const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%&*+/?";

interface TextDecodeProps {
  text: string;
  className?: string;
  /** Duration in ms for full decode sweep (default 300ms — keep crisp) */
  duration?: number;
  /** Re-trigger decode when `triggerKey` changes */
  triggerKey?: string | number | boolean;
  /** Disable animation explicitly */
  disabled?: boolean;
}

/**
 * Brief tactical glyph scramble resolving left-to-right into `text`.
 * Reserved strictly for T2 signature reveals (Lockout, Access Denied, Welcome Back).
 * Never use on hot paths (CommandPalette, nav, or lists).
 */
export function TextDecode({
  text,
  className = "",
  duration = 300,
  triggerKey,
  disabled = false,
}: TextDecodeProps) {
  const prefersReduced = useReducedMotion();
  const [rendered, setRendered] = useState(text);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const isLowGraphics = () =>
      typeof document !== "undefined" && document.body.classList.contains("low-graphics");
    const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    if (disabled || prefersReduced || isLowGraphics() || !text || safeDuration === 0) {
      setRendered(text);
      return;
    }

    const start = performance.now();
    const len = text.length;

    const tick = (now: number) => {
      if (isLowGraphics()) {
        setRendered(text);
        rafRef.current = null;
        return;
      }
      const progress = Math.min(1, (now - start) / safeDuration);
      const settledCount = Math.floor(progress * len);

      if (progress >= 1) {
        setRendered(text);
        rafRef.current = null;
        return;
      }

      let out = "";
      for (let i = 0; i < len; i++) {
        const ch = text[i];
        if (ch === " " || ch === "[" || ch === "]" || ch === "—" || ch === "-" || ch === ":" || i < settledCount) {
          out += ch;
        } else if (i < settledCount + 4) {
          out += GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
        } else {
          out += ch;
        }
      }
      setRendered(out);
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [text, duration, triggerKey, disabled, prefersReduced]);

  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">{rendered}</span>
    </span>
  );
}
