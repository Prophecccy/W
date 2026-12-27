import { MouseEvent, PointerEvent, ReactNode, useRef, useState } from "react";
import { motion } from "framer-motion";
import { playMechanicalClick, playSubtleThud } from "../../../shared/services/tactileAudioService";
import { SPRING_TACTILE } from "../../../shared/constants/motion";
import "./SwipeActionRow.css";

interface SwipeActionConfig {
  label: string;
  icon?: ReactNode;
  onTrigger: () => void;
  tone?: "accent" | "danger" | "neutral";
}

interface SwipeActionRowProps {
  children: ReactNode;
  leftAction?: SwipeActionConfig;
  rightAction?: SwipeActionConfig;
  disabled?: boolean;
  className?: string;
}

const DEADZONE_PX = 14;
const TRIGGER_PX = 84;

/**
 * Touch-friendly horizontal swipe row revealing stretched action buttons behind the card.
 * Enforces an explicit horizontal deadzone (dx > dy * 1.6) so vertical scrolling and taps stay crisp.
 */
export function SwipeActionRow({
  children,
  leftAction,
  rightAction,
  disabled = false,
  className = "",
}: SwipeActionRowProps) {
  const [offsetX, setOffsetX] = useState(0);
  const [swiping, setSwiping] = useState(false);
  const offsetXRef = useRef(0);
  const suppressClickRef = useRef(false);
  const startRef = useRef<{ x: number; y: number; id: number; locked: "none" | "h" | "v" } | null>(null);

  const setOffset = (next: number) => {
    offsetXRef.current = next;
    setOffsetX(next);
  };

  const releaseCaptureSafely = (target: HTMLDivElement, pointerId: number) => {
    try {
      if (target.hasPointerCapture?.(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
    } catch {
      /* ignore */
    }
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    suppressClickRef.current = false;
    if (disabled || e.pointerType === "mouse") return;
    if (!leftAction && !rightAction) return;
    startRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId, locked: "none" };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const start = startRef.current;
    if (!start || start.id !== e.pointerId) return;

    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (start.locked === "none") {
      if (absY > DEADZONE_PX && absY >= absX) {
        start.locked = "v";
        return;
      }
      if (absX > DEADZONE_PX && absX > absY * 1.6) {
        if ((dx > 0 && !leftAction) || (dx < 0 && !rightAction)) {
          start.locked = "v";
          return;
        }
        start.locked = "h";
        suppressClickRef.current = true;
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          /* ignore */
        }
        setSwiping(true);
      } else {
        return;
      }
    }

    if (start.locked === "h") {
      const clamped = Math.max(rightAction ? -120 : 0, Math.min(leftAction ? 120 : 0, dx));
      // Slight resistance beyond trigger point
      const resisted =
        Math.abs(clamped) > TRIGGER_PX
          ? Math.sign(clamped) * (TRIGGER_PX + (Math.abs(clamped) - TRIGGER_PX) * 0.35)
          : clamped;
      setOffset(resisted);
    }
  };

  const cancelSwipe = (e?: PointerEvent<HTMLDivElement>) => {
    const start = startRef.current;
    if (e && start && start.id !== e.pointerId) return;
    if (e && start) releaseCaptureSafely(e.currentTarget, start.id);
    startRef.current = null;
    setSwiping(false);
    setOffset(0);
    if (start?.locked === "h") {
      suppressClickRef.current = true;
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
  };

  const finishSwipe = (e: PointerEvent<HTMLDivElement>) => {
    const start = startRef.current;
    if (start && start.id !== e.pointerId) return;
    if (start) releaseCaptureSafely(e.currentTarget, start.id);
    startRef.current = null;
    if (!start || start.locked !== "h") {
      setSwiping(false);
      setOffset(0);
      return;
    }

    const finalX = offsetXRef.current;
    setSwiping(false);
    setOffset(0);
    suppressClickRef.current = true;
    setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);

    if (finalX >= TRIGGER_PX && leftAction) {
      if (leftAction.tone === "danger") playSubtleThud();
      else playMechanicalClick();
      leftAction.onTrigger();
    } else if (finalX <= -TRIGGER_PX && rightAction) {
      if (rightAction.tone === "danger") playSubtleThud();
      else playMechanicalClick();
      rightAction.onTrigger();
    }
  };

  const onClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickRef.current = false;
    }
  };

  const leftScale = offsetX > 0 ? Math.min(1, offsetX / TRIGGER_PX) : 0;
  const rightScale = offsetX < 0 ? Math.min(1, Math.abs(offsetX) / TRIGGER_PX) : 0;

  return (
    <div className={`swipe-action-row ${swiping ? "is-swiping" : ""} ${className}`}>
      {leftAction && (
        <div
          aria-hidden="true"
          className={`swipe-action-row__bg swipe-action-row__bg--left swipe-action-row__bg--${leftAction.tone ?? "accent"}`}
          style={{ opacity: Math.min(1, leftScale * 1.15) }}
        >
          <span
            className="swipe-action-row__label"
            style={{ transform: `scale(${0.84 + leftScale * 0.2})` }}
          >
            {leftAction.icon}
            <span>{leftAction.label}</span>
          </span>
        </div>
      )}
      {rightAction && (
        <div
          aria-hidden="true"
          className={`swipe-action-row__bg swipe-action-row__bg--right swipe-action-row__bg--${rightAction.tone ?? "danger"}`}
          style={{ opacity: Math.min(1, rightScale * 1.15) }}
        >
          <span
            className="swipe-action-row__label"
            style={{ transform: `scale(${0.84 + rightScale * 0.2})` }}
          >
            {rightAction.icon}
            <span>{rightAction.label}</span>
          </span>
        </div>
      )}
      <motion.div
        className="swipe-action-row__content"
        animate={{ x: offsetX }}
        transition={swiping ? { duration: 0 } : SPRING_TACTILE}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishSwipe}
        onPointerCancel={cancelSwipe}
        onClickCapture={onClickCapture}
      >
        {children}
      </motion.div>
    </div>
  );
}
