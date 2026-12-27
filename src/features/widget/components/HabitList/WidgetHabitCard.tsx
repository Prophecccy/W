import { useState, useRef, useCallback, useEffect, type PointerEvent, type MouseEvent, type CSSProperties } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Habit, CompletionEntry } from "../../../habits/types";
import { LucideIcon } from "../../../../shared/components/IconPicker/LucideIcon";
import { CheckmarkDraw } from "../../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { OdometerNumber } from "../../../../shared/components/OdometerNumber/OdometerNumber";
import { useSpotlightBorder } from "../../../../shared/hooks/useSpotlightBorder";
import { HOLD_POWER_EASE, ICON_BLUR_SWAP_VARIANTS } from "../../../../shared/constants/motion";
import {
  playHoldHum,
  playMechanicalClick,
  playSubtleThud,
  stopHoldHum,
} from "../../../../shared/services/tactileAudioService";
import "./WidgetHabitCard.css";

interface WidgetHabitCardProps {
  habit: Habit;
  isCompletedToday: boolean;
  doneToday?: boolean;
  currentValue?: number;
  completions?: CompletionEntry[];
  onComplete: (habitId: string, increment: number) => void;
  onUndo: (habitId: string) => void;
  onContextMenu?: (e: MouseEvent, habit: Habit) => void;
  disabled?: boolean;
}

export function WidgetHabitCard({
  habit,
  isCompletedToday,
  doneToday = false,
  currentValue = 0,
  completions = [],
  onComplete,
  onUndo,
  onContextMenu,
  disabled = false,
}: WidgetHabitCardProps) {
  const [isHolding, setIsHolding] = useState(false);
  const [justCompleted, setJustCompleted] = useState(false);
  const [remainingUndoTime, setRemainingUndoTime] = useState(8000);
  const holdTimeoutRef = useRef<number | null>(null);
  const undoTimeoutRef = useRef<number | null>(null);
  const pointerStartCoordsRef = useRef<{ x: number; y: number } | null>(null);
  const hasHeldRef = useRef(false);
  const spotlight = useSpotlightBorder<HTMLDivElement>();

  const HOLD_DURATION = 500;
  const UNDO_DURATION = 8000;

  useEffect(() => {
    if (!completions || completions.length === 0) {
      setJustCompleted(false);
      return;
    }

    const latest = completions[completions.length - 1];
    const ageMs = Date.now() - latest.timestamp;

    if (ageMs < UNDO_DURATION) {
      setJustCompleted(true);
      setRemainingUndoTime(UNDO_DURATION - ageMs);

      if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current);
      undoTimeoutRef.current = window.setTimeout(() => {
        setJustCompleted(false);
      }, UNDO_DURATION - ageMs);
    } else {
      setJustCompleted(false);
    }

    return () => {
      if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current);
    };
  }, [completions]);

  const cancelHold = useCallback(() => {
    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }
    stopHoldHum();
    setIsHolding(false);
    pointerStartCoordsRef.current = null;
  }, []);

  useEffect(() => {
    if (disabled) {
      cancelHold();
    }
  }, [disabled, cancelHold]);

  useEffect(() => {
    return () => {
      if (holdTimeoutRef.current) clearTimeout(holdTimeoutRef.current);
      if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current);
      stopHoldHum();
    };
  }, []);

  const handleUndo = useCallback(
    (e: PointerEvent<HTMLButtonElement> | MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (disabled) return;
      playSubtleThud();
      if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current);
      onUndo(habit.id);
    },
    [habit.id, onUndo, disabled]
  );

  const startHold = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest(".widget-habit-card__undo")) {
        return;
      }

      const isMetricLike = habit.type === "metric" || habit.type === "limiter";
      if (!isMetricLike) {
        if (isCompletedToday || justCompleted) return;
      }

      pointerStartCoordsRef.current = { x: e.clientX, y: e.clientY };
      setIsHolding(true);
      hasHeldRef.current = false;
      playHoldHum();

      holdTimeoutRef.current = window.setTimeout(() => {
        stopHoldHum();
        setIsHolding(false);
        setJustCompleted(true);
        hasHeldRef.current = true;

        playMechanicalClick();
        if (isMetricLike && habit.metric) {
          const target = habit.metric.targetValue ?? 1;
          const current = currentValue;
          const remaining = Math.max(0, target - current);
          const incrementVal = remaining > 0 ? remaining : 1;
          onComplete(habit.id, incrementVal);
        } else {
          onComplete(habit.id, 1);
        }

        if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current);
        undoTimeoutRef.current = window.setTimeout(() => {
          setJustCompleted(false);
        }, UNDO_DURATION);
      }, HOLD_DURATION);
    },
    [isCompletedToday, justCompleted, habit.id, habit.type, habit.metric, currentValue, onComplete, disabled]
  );

  const handlePointerUp = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest(".widget-habit-card__undo")) {
        cancelHold();
        return;
      }
      const isMetricLike = habit.type === "metric" || habit.type === "limiter";
      if (isHolding && holdTimeoutRef.current && !hasHeldRef.current) {
        if (isMetricLike) {
          playMechanicalClick();
          onComplete(habit.id, 1);
          setJustCompleted(true);
          if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current);
          undoTimeoutRef.current = window.setTimeout(() => {
            setJustCompleted(false);
          }, UNDO_DURATION);
        }
      }
      cancelHold();
    },
    [isHolding, habit.id, habit.type, onComplete, cancelHold, disabled]
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      spotlight.onPointerMove(e);
      if (!isHolding || !pointerStartCoordsRef.current) return;
      const deltaX = Math.abs(e.clientX - pointerStartCoordsRef.current.x);
      const deltaY = Math.abs(e.clientY - pointerStartCoordsRef.current.y);
      if (deltaX > 15 || deltaY > 15) {
        cancelHold();
      }
    },
    [isHolding, cancelHold, spotlight]
  );

  const handlePointerLeave = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      spotlight.onPointerLeave(e);
      cancelHold();
    },
    [cancelHold, spotlight]
  );

  const isCompleted = isCompletedToday || justCompleted;
  const isLimiter = habit.type === "limiter";
  const isCommitted = isCompletedToday && !justCompleted;
  const isPendingUndo = justCompleted;
  const isDoneToday = doneToday && !isCompleted;
  const isExceeded = isLimiter && habit.metric && currentValue > habit.metric.targetValue;

  const cardTooltip = disabled
    ? "Interactions paused while frozen or locked"
    : isLimiter
      ? "Tap to log +1 · Hold to fill limit · Right-click to hide"
      : habit.type === "metric"
        ? "Tap to log +1 · Hold to complete target · Right-click to hide"
        : isPendingUndo
          ? "Click UNDO pill to revert · Right-click to hide"
          : isCompleted
            ? "Completed today · Right-click to hide"
            : "Hold to complete · Right-click to hide";

  return (
    <div
      className={`widget-habit-card ${isCommitted ? "committed" : ""} ${isPendingUndo ? "pending-undo" : ""} ${isDoneToday ? "done-today" : ""} ${isLimiter ? "limiter" : ""} ${isExceeded ? "exceeded" : ""} ${disabled ? "widget-habit-card--disabled" : ""}`}
      title={cardTooltip}
      style={{
        "--card-accent": isLimiter ? "var(--strike-red)" : habit.color,
        "--undo-duration": `${remainingUndoTime}ms`,
      } as CSSProperties}
      onPointerDown={startHold}
      onPointerUp={handlePointerUp}
      onPointerMove={handlePointerMove}
      onPointerEnter={spotlight.onPointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerCancel={cancelHold}
      onContextMenu={(e) => {
        if (disabled) return;
        e.preventDefault();
        e.stopPropagation();
        onContextMenu?.(e, habit);
      }}
    >
      {/* GPU scaleX hold fill with drain-back */}
      <motion.div
        aria-hidden="true"
        className="widget-habit-card__hold-fill"
        initial={false}
        animate={{ scaleX: isHolding ? 1 : 0, opacity: isHolding ? 1 : 0 }}
        transition={
          isHolding
            ? { duration: HOLD_DURATION / 1000, ease: HOLD_POWER_EASE }
            : { duration: 0.18, ease: [0.16, 1, 0.3, 1] }
        }
      />

      <div className="widget-habit-card__icon">
        <AnimatePresence mode="wait" initial={false}>
          {isCompleted && !isLimiter ? (
            <motion.span
              key="check"
              variants={ICON_BLUR_SWAP_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
              style={{ display: "inline-flex" }}
            >
              <CheckmarkDraw size={18} strokeWidth={3} color="#4ade80" pulse={justCompleted} />
            </motion.span>
          ) : (
            <motion.span
              key="icon"
              variants={ICON_BLUR_SWAP_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
              style={{ display: "inline-flex" }}
            >
              <LucideIcon name={habit.icon || "Circle"} size={18} strokeWidth={2.5} opacity={0.7} />
            </motion.span>
          )}
        </AnimatePresence>
      </div>

      <div className="widget-habit-card__text">
        <div style={{ display: "flex", alignItems: "center", gap: "8px", overflow: "hidden" }}>
          <span className="widget-habit-card__title t-body" style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>
            {habit.title}
          </span>
          {(habit.type === "metric" || habit.type === "limiter") && habit.metric && (
            <span className="t-meta" style={{ flexShrink: 0, color: "var(--text-muted)", fontFamily: "monospace" }}>
              <OdometerNumber value={currentValue} />/{habit.metric.targetValue}
            </span>
          )}
        </div>
        {isExceeded ? (
          <span className="widget-habit-card__done-today t-meta" style={{ color: "var(--strike-red)" }}>
            ⚠ LIMIT EXCEEDED
          </span>
        ) : isDoneToday ? (
          <span className="widget-habit-card__done-today t-meta">
            ✓ DONE TODAY
          </span>
        ) : null}
      </div>

      <div className="widget-habit-card__streak t-meta">
        {habit.currentStreak > 0 && !isCompleted && (
          <span title={`${habit.currentStreak}-day streak`}>
            <OdometerNumber value={habit.currentStreak} prefix="🔥 " />
          </span>
        )}
        {justCompleted && (
          <button
            type="button"
            className="widget-habit-card__undo"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={handleUndo}
            aria-label={`Undo completion for ${habit.title}`}
            title="Undo latest completion"
          >
            UNDO
          </button>
        )}
      </div>
    </div>
  );
}
