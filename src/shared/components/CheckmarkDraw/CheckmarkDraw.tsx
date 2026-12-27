import { motion, useReducedMotion } from "framer-motion";
import "./CheckmarkDraw.css";

interface CheckmarkDrawProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
  /** Draw surrounding circle outline before the tick */
  withCircle?: boolean;
  /** Emit a subtle one-shot confirmation pulse when drawn */
  pulse?: boolean;
  color?: string;
}

/**
 * GPU SVG stroke-draw checkmark with optional circle outline and pulse-to-confirm.
 */
export function CheckmarkDraw({
  size = 16,
  className = "",
  strokeWidth = 2.2,
  withCircle = false,
  pulse = false,
  color = "currentColor",
}: CheckmarkDrawProps) {
  const prefersReduced = useReducedMotion();
  const lowGraphics =
    typeof document !== "undefined" && document.body.classList.contains("low-graphics");
  const skipAnim = Boolean(prefersReduced) || lowGraphics;

  if (skipAnim) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`checkmark-draw ${className}`}
      >
        {withCircle && (
          <circle
            cx="12"
            cy="12"
            r="9.5"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
          />
        )}
        <path
          d="M7 12.5L10.3 15.8L17.2 8.8"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  return (
    <motion.svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`checkmark-draw ${pulse ? "checkmark-draw--pulse" : ""} ${className}`}
      initial={{ scale: pulse ? 0.85 : 1 }}
      animate={{ scale: pulse ? [0.85, 1.12, 1] : 1 }}
      transition={{ duration: pulse ? 0.3 : 0.16, ease: [0.16, 1, 0.3, 1] }}
    >
      {withCircle && (
        <motion.circle
          cx="12"
          cy="12"
          r="9.5"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          initial={{ pathLength: 0, opacity: 0.4 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        />
      )}
      <motion.path
        d="M7 12.5L10.3 15.8L17.2 8.8"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={{ pathLength: 0, opacity: 0 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{
          duration: 0.22,
          delay: withCircle ? 0.12 : 0,
          ease: [0.16, 1, 0.3, 1],
        }}
      />
    </motion.svg>
  );
}
