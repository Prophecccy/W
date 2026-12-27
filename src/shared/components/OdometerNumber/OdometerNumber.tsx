import { useEffect, useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { SPRING_TACTILE } from "../../constants/motion";
import "./OdometerNumber.css";

interface OdometerNumberProps {
  value: number | string;
  className?: string;
  /** Skip rolling animation (e.g., while rapidly scrubbing a slider) */
  instant?: boolean;
  /** Optional prefix / suffix rendered statically beside digits */
  prefix?: string;
  suffix?: string;
}

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

// Shared module-level MutationObserver so dozens of counters never spawn redundant observers
let sharedLowGraphics = false;
let sharedObserver: MutationObserver | null = null;
const lowGraphicsSubscribers = new Set<(val: boolean) => void>();

function subscribeLowGraphics(listener: (val: boolean) => void): () => void {
  if (typeof document === "undefined") return () => {};
  sharedLowGraphics = document.body.classList.contains("low-graphics");
  lowGraphicsSubscribers.add(listener);
  if (!sharedObserver) {
    sharedObserver = new MutationObserver(() => {
      const next = document.body.classList.contains("low-graphics");
      if (next !== sharedLowGraphics) {
        sharedLowGraphics = next;
        lowGraphicsSubscribers.forEach((cb) => cb(next));
      }
    });
    sharedObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }
  return () => {
    lowGraphicsSubscribers.delete(listener);
    if (lowGraphicsSubscribers.size === 0 && sharedObserver) {
      sharedObserver.disconnect();
      sharedObserver = null;
    }
  };
}

/**
 * Vertical digit-roll counter with tabular-nums alignment.
 * Accessible screen-reader text exposes the final string verbatim.
 */
export function OdometerNumber({
  value,
  className = "",
  instant = false,
  prefix = "",
  suffix = "",
}: OdometerNumberProps) {
  const prefersReduced = useReducedMotion();
  const [lowGraphics, setLowGraphics] = useState(
    () => typeof document !== "undefined" && document.body.classList.contains("low-graphics")
  );

  useEffect(() => {
    setLowGraphics(typeof document !== "undefined" && document.body.classList.contains("low-graphics"));
    return subscribeLowGraphics(setLowGraphics);
  }, []);

  const text = String(value);
  const chars = useMemo(() => text.split(""), [text]);
  const disableRoll = instant || Boolean(prefersReduced) || lowGraphics;

  return (
    <span className={`odometer-number ${className}`}>
      <span className="sr-only">
        {prefix}
        {text}
        {suffix}
      </span>
      <span aria-hidden="true" className="odometer-number__visual">
        {prefix && <span className="odometer-number__static">{prefix}</span>}
        {chars.map((char, idx) => {
          const digit = Number(char);
          if (!Number.isInteger(digit) || char < "0" || char > "9") {
            return (
              <span key={`s-${chars.length - idx}-${char}`} className="odometer-number__static">
                {char}
              </span>
            );
          }

          if (disableRoll) {
            return (
              <span key={`d-${chars.length - idx}`} className="odometer-number__static">
                {char}
              </span>
            );
          }

          return (
            <span key={`d-${chars.length - idx}`} className="odometer-number__slot">
              <motion.span
                className="odometer-number__strip"
                initial={false}
                animate={{ y: `-${digit * 10}%` }}
                transition={SPRING_TACTILE}
              >
                {DIGITS.map((d) => (
                  <span key={d} className="odometer-number__digit">
                    {d}
                  </span>
                ))}
              </motion.span>
            </span>
          );
        })}
        {suffix && <span className="odometer-number__static">{suffix}</span>}
      </span>
    </span>
  );
}
