import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  playHoldHum,
  playLockLatch,
  playSubtleThud,
  stopHoldHum,
} from "../../services/tactileAudioService";
import { HOLD_POWER_EASE } from "../../constants/motion";
import "./HoldToConfirmButton.css";

interface HoldToConfirmButtonProps {
  children: ReactNode;
  holdingLabel?: ReactNode;
  onConfirm: () => void | Promise<void>;
  /** Duration in ms (default 650ms for destructive actions) */
  duration?: number;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  variant?: "danger" | "accent";
}

/**
 * Destructive-action hold button: GPU scaleX fill sweeps while held,
 * drains back smoothly on early release, fires latch audio at 100%.
 */
export function HoldToConfirmButton({
  children,
  holdingLabel,
  onConfirm,
  duration = 650,
  disabled = false,
  className = "",
  ariaLabel,
  ariaDescribedBy,
  variant = "danger",
}: HoldToConfirmButtonProps) {
  const [holding, setHolding] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firedRef = useRef(false);
  const humActiveRef = useRef(false);
  const mountedRef = useRef(true);

  const stopHumIfOwned = useCallback(() => {
    if (humActiveRef.current) {
      humActiveRef.current = false;
      stopHoldHum();
    }
  }, []);

  const clearHold = useCallback(
    (playCancel: boolean) => {
      const wasActive = timerRef.current !== null;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      stopHumIfOwned();
      if (mountedRef.current) {
        setHolding(false);
      }
      if (playCancel && wasActive && !firedRef.current) {
        playSubtleThud();
      }
    },
    [stopHumIfOwned]
  );

  const startHold = useCallback(() => {
    if (disabled || timerRef.current !== null || firedRef.current || confirmed) return;
    firedRef.current = false;
    setHolding(true);
    humActiveRef.current = true;
    playHoldHum();

    timerRef.current = setTimeout(() => {
      firedRef.current = true;
      timerRef.current = null;
      stopHumIfOwned();
      if (mountedRef.current) {
        setHolding(false);
        setConfirmed(true);
      }
      playLockLatch();
      Promise.resolve()
        .then(() => onConfirm())
        .catch((err) => {
          console.error("[HoldToConfirmButton] onConfirm failed:", err);
        })
        .finally(() => {
          if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
          resetTimerRef.current = setTimeout(() => {
            resetTimerRef.current = null;
            firedRef.current = false;
            if (mountedRef.current) {
              setConfirmed(false);
            }
          }, 420);
        });
    }, duration);
  }, [disabled, confirmed, duration, onConfirm, stopHumIfOwned]);

  useEffect(() => {
    if (disabled) {
      clearHold(false);
    }
  }, [disabled, clearHold]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
      stopHumIfOwned();
    };
  }, [stopHumIfOwned]);

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      aria-pressed={holding}
      onPointerDown={(e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        startHold();
      }}
      onPointerUp={() => clearHold(true)}
      onPointerLeave={() => clearHold(false)}
      onPointerCancel={() => clearHold(false)}
      onBlur={() => clearHold(false)}
      onKeyDown={(e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          startHold();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          clearHold(true);
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
      className={`hold-confirm-btn hold-confirm-btn--${variant} ${holding ? "is-holding" : ""} ${confirmed ? "is-confirmed" : ""} ${className}`}
    >
      <motion.span
        aria-hidden="true"
        className="hold-confirm-btn__fill"
        initial={false}
        animate={{ scaleX: confirmed ? 1 : holding ? 1 : 0 }}
        transition={
          holding
            ? { duration: duration / 1000, ease: HOLD_POWER_EASE }
            : { duration: 0.2, ease: [0.16, 1, 0.3, 1] }
        }
      />
      <span className="hold-confirm-btn__content">
        {holding && holdingLabel ? holdingLabel : children}
      </span>
    </button>
  );
}
