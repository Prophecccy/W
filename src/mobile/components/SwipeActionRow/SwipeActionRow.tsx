import { PointerEvent, ReactNode, useRef, useState } from "react";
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
  const startRef = useRef<{ x: number; y: number; id: number; locked: "none" | "h" | "v" } | null>(null);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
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
      setOffsetX(resisted);
    }
  };

  const finishSwipe = () => {
    const start = startRef.current;
    startRef.current = null;
    if (!start || start.locked !== "h") {
      setSwiping(false);
      setOffsetX(0);
      return;
    }

    const finalX = offsetX;
    setSwiping(false);
    setOffsetX(0);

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
        onPointerCancel={finishSwipe}
      >
        {children}
      </motion.div>
    </div>
  );
}
