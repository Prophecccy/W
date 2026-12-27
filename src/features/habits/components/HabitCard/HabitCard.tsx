import { useState, useRef, useEffect, CSSProperties, KeyboardEvent, PointerEvent } from "react";
import { motion } from "framer-motion";
import { Eye, Check, RotateCcw } from "lucide-react";
import { Habit } from "../../types";
import { LucideIcon } from "../../../../shared/components/IconPicker/LucideIcon";
import { addDays, getToday } from "../../../../shared/utils/dateUtils";
import { getHabitEndDate, getRemainingDays } from "../../utils/scheduleEngine";
import { useToast } from "../../../../shared/components/Toast/Toast";
import { playMechanicalClick, playSubtleThud, playHoldHum, stopHoldHum } from "../../../../shared/services/tactileAudioService";
import { FlameIcon } from "../../../../shared/components/FlameIcon/FlameIcon";
import { LevelBadge } from "../../../../shared/components/LevelBadge/LevelBadge";
import { ConfettiParticles } from "../../../../shared/components/ConfettiParticles/ConfettiParticles";
import { CheckmarkDraw } from "../../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { OdometerNumber } from "../../../../shared/components/OdometerNumber/OdometerNumber";
import { useUserStore } from "../../../../shared/stores/userStore";
import { useDeviceContext } from "../../../../shared/hooks/useDeviceContext";
import { SwipeActionRow } from "../../../../mobile/components/SwipeActionRow/SwipeActionRow";
import { DELETE_COLLAPSE_VARIANTS, HOLD_POWER_EASE, SPRING_LAYOUT } from "../../../../shared/constants/motion";
import { useSpotlightBorder } from "../../../../shared/hooks/useSpotlightBorder";
import "./HabitCard.css";
import "./HabitCardTiers.css";

interface HabitCardProps {
  habit: Habit;
  isCompletedToday: boolean;
  doneToday?: boolean;
  onComplete: () => void;
  onUndo: () => void;
  onClick: () => void;
  currentValue?: number; // For metric/limiter types
  riskScore?: number;    // 0–100 from Predictive Strike Risk Engine
  isResting?: boolean;
  userResetTime?: string;
  upcomingStatus?: string;
  tabIndex?: number;
  onFocus?: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  disabled?: boolean;
  disableSwipe?: boolean;
}

function getCooldownText(habit: Habit, userResetTime?: string): string {
  if (!habit.lastCompletedDate) return "";
  const nextActiveStr = addDays(habit.lastCompletedDate, habit.intervalDays);
  const todayStr = getToday(undefined, userResetTime);

  const nextActive = new Date(nextActiveStr + "T00:00:00");
  const today = new Date(todayStr + "T00:00:00");
  const diffMs = nextActive.getTime() - today.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays <= 0) {
    return "RETURNS TODAY";
  }
  if (diffDays === 1) {
    return "RETURNS TOMORROW";
  }
  if (diffDays === 2) {
    return "RETURNS IN 2 DAYS";
  }
  if (diffDays < 7) {
    const weekdays = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
    const dayName = weekdays[nextActive.getDay()];
    return `RETURNS ON ${dayName}`;
  }
  return `RETURNS IN ${diffDays} DAYS`;
}

const DEADZONE_PX = 12;

export function HabitCard({
  habit,
  isCompletedToday,
  doneToday = false,
  onComplete,
  onUndo,
  onClick,
  currentValue = 0,
  riskScore,
  isResting = false,
  userResetTime,
  upcomingStatus,
  tabIndex,
  onFocus,
  onKeyDown,
  disabled = false,
  disableSwipe = false,
}: HabitCardProps) {
  const { userDoc } = useUserStore();
  const { isMobile } = useDeviceContext();
  const strikeSystemEnabled = userDoc?.settings?.strikeSystemEnabled ?? true;
  const { showToast } = useToast();
  const [isHolding, setIsHolding] = useState(false);
  const [completeTriggered, setCompleteTriggered] = useState(false);
  const holdTimeoutRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const pointerStartCoordsRef = useRef<{ x: number; y: number } | null>(null);

  const HOLD_DURATION = 500; // ms to hold to verify
  const spotlight = useSpotlightBorder<HTMLDivElement>();
  const canToggle = !disabled && !isResting && !upcomingStatus;
  const target = habit.metric?.targetValue || 1;

  // ─── Level Visual Progression Logic ──────────────────────────────
  const cardStyle = {
    "--card-accent": habit.type === "limiter" ? "var(--strike-red)" : habit.color,
    boxShadow:
      habit.level >= 2 && !isCompletedToday
        ? `0 0 8px 1px ${habit.color}15`
        : "none",
  } as CSSProperties;

  const triggerActionWithToast = () => {
    if (isCompletedToday) {
      playSubtleThud();
      onUndo();
      showToast(`Undid ${habit.title}`);
    } else {
      playMechanicalClick();
      onComplete();

      const isLimiter = habit.type === "limiter";
      const isExceeded = isLimiter && currentValue + 1 > target;
      const toastMessage = isLimiter
        ? isExceeded
          ? strikeSystemEnabled
            ? `[ LIMIT EXCEEDED ] Strike added!`
            : `[ LIMIT EXCEEDED ] Logged!`
          : `Logged ${habit.title}`
        : `Completed ${habit.title}`;

      showToast(toastMessage, {
        actionLabel: "UNDO",
        onAction: () => {
          playSubtleThud();
          onUndo();
        },
      });
    }
  };

  // ─── Interaction Handlers ───────────────────────────────────────
  const startHold = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointerStartCoordsRef.current = { x: e.clientX, y: e.clientY };
    suppressClickRef.current = false;

    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }

    if (!canToggle) return;

    setIsHolding(true);
    setCompleteTriggered(false);
    playHoldHum();

    holdTimeoutRef.current = window.setTimeout(() => {
      stopHoldHum();
      setCompleteTriggered(true);
      setIsHolding(false);
      suppressClickRef.current = true;
      holdTimeoutRef.current = null;
      triggerActionWithToast();
    }, HOLD_DURATION);
  };

  const cancelHold = (suppressClick = false) => {
    stopHoldHum();
    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }
    setIsHolding(false);
    pointerStartCoordsRef.current = null;
    if (suppressClick) {
      suppressClickRef.current = true;
    }
  };

  useEffect(() => {
    if (disabled) {
      cancelHold(false);
    }
  }, [disabled]);

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    spotlight.onPointerMove(e);
    if (!pointerStartCoordsRef.current) return;

    const deltaX = Math.abs(e.clientX - pointerStartCoordsRef.current.x);
    const deltaY = Math.abs(e.clientY - pointerStartCoordsRef.current.y);

    // Explicit horizontal/vertical deadzone cancels hold timer immediately
    if (deltaX > DEADZONE_PX || deltaY > DEADZONE_PX) {
      cancelHold(true);
    }
  };

  const handlePointerLeave = (e: PointerEvent<HTMLDivElement>) => {
    spotlight.onPointerLeave(e);
    if (holdTimeoutRef.current || isHolding) {
      cancelHold(true);
    } else {
      pointerStartCoordsRef.current = null;
    }
  };

  const handlePointerUp = () => {
    if (holdTimeoutRef.current || isHolding) {
      cancelHold(false);
    } else {
      pointerStartCoordsRef.current = null;
    }
  };

  const handleClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onClick();
  };

  useEffect(() => {
    return () => cancelHold(false);
  }, []);

  // ─── Metric Logic ───────────────────────────────────────────────
  const progressPercent = Math.min(100, (currentValue / target) * 100);

  const cardElement = (
    <motion.div
      layout
      variants={DELETE_COLLAPSE_VARIANTS}
      initial={false}
      animate="animate"
      exit="exit"
      transition={SPRING_LAYOUT}
      whileTap={isResting ? undefined : { scale: 0.985 }}
      tabIndex={tabIndex}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      className={`habit-card ${isCompletedToday ? "habit-card--completed" : ""} ${isResting ? "habit-card--resting" : ""} ${isHolding ? "habit-card--holding" : ""} ${disabled ? "habit-card--disabled" : ""} level-tier-${Math.min(habit.level, 10)}${riskScore != null && riskScore > 90 ? " risk-critical" : riskScore != null && riskScore > 75 ? " risk-elevated" : ""}`}
      style={cardStyle}
      onPointerEnter={spotlight.onPointerEnter}
      onPointerDown={startHold}
      onPointerUp={handlePointerUp}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onPointerCancel={handlePointerLeave}
      onClick={handleClick}
      onContextMenu={(e) => {
        e.preventDefault();
      }}
    >
      {/* Lv6 shimmer layer separated from ::before spotlight beam */}
      {habit.level === 6 && <span className="habit-card__shimmer" aria-hidden="true" />}

      {/* GPU scaleX hold-to-verify fill with smooth drain-back on early release */}
      <motion.div
        aria-hidden="true"
        className="habit-card__fill"
        initial={false}
        animate={{ scaleX: isHolding && !completeTriggered ? 1 : 0 }}
        transition={
          isHolding && !completeTriggered
            ? { duration: HOLD_DURATION / 1000, ease: HOLD_POWER_EASE }
            : { duration: 0.18, ease: [0.16, 1, 0.3, 1] }
        }
      />

      <div className="habit-card__content">
        <div className="habit-card__header">
          <div className="habit-card__title-group">
            <LucideIcon
              name={habit.icon}
              size={20}
              className="habit-card__icon"
              style={{ color: isCompletedToday ? "var(--text-muted)" : "var(--card-accent)" }}
            />
            <div className="habit-card__title-stack">
              <span
                className="habit-card__title t-body"
                style={{
                  textDecoration: isCompletedToday ? "line-through" : "none",
                  color: isCompletedToday ? "var(--text-muted)" : "var(--text-primary)",
                }}
              >
                {habit.title}
              </span>
              {doneToday && !isCompletedToday && (
                <span className="habit-card__done-today t-meta">✓ DONE TODAY</span>
              )}
            </div>
            {riskScore != null && riskScore > 75 && !isCompletedToday && (
              <span
                className={`habit-card__risk-tag t-meta ${
                  riskScore > 90 ? "risk-critical-tag" : "risk-elevated-tag"
                }`}
              >
                [ RISK: {riskScore}% ]
              </span>
            )}
          </div>

          {(habit.currentStreak > 0 || habit.level > 0) && (
            <div className="habit-card__stats-group">
              {habit.currentStreak > 0 && (
                <span className="habit-card__streak-wrap t-data">
                  <FlameIcon streak={habit.currentStreak} />
                  <OdometerNumber value={habit.currentStreak} />
                </span>
              )}
              {habit.level > 0 && (
                <LevelBadge level={habit.level} className="habit-card__level" />
              )}
            </div>
          )}
        </div>

        <div className="habit-card__footer">
          <div className="habit-card__badges">
            {disabled && (
              <span className="badge badge--frozen t-meta">[ FROZEN ]</span>
            )}
            <span className="badge t-meta">
              [ {habit.period === "specific_days" ? "SPECIFIC DAYS" : habit.period.toUpperCase()} ]
            </span>
            {habit.type !== "standard" && (
              <span className={`badge t-meta ${habit.type === "limiter" ? "limiter-badge" : ""}`}>
                [ {habit.type.toUpperCase()} ]
              </span>
            )}
            {(() => {
              const habitEndDate = getHabitEndDate(habit);
              if (!habitEndDate) return null;
              const remaining = getRemainingDays(habit, getToday(undefined, userResetTime));
              if (remaining === null) return null;
              const label =
                remaining <= 0
                  ? `ENDED ${habitEndDate}`
                  : remaining === 1
                    ? "FINAL DAY"
                    : `${remaining}D LEFT`;
              return (
                <span className="badge badge--endpoint t-meta" title={`Ends ${habitEndDate}`}>
                  [ {label} ]
                </span>
              );
            })()}
          </div>

          {upcomingStatus ? (
            <div className="habit-card__cooldown t-meta">
              [ {upcomingStatus.toUpperCase()} ]
            </div>
          ) : isResting ? (
            <div className="habit-card__cooldown t-meta">
              [ {getCooldownText(habit, userResetTime)} ]
            </div>
          ) : (
            <>
              {(habit.type === "metric" || habit.type === "limiter") && habit.metric && (
                <div className="habit-card__metric-display t-meta">
                  <OdometerNumber value={Math.floor(currentValue)} />
                  <span>
                    /{Math.floor(target)} {habit.metric.unit}
                  </span>
                </div>
              )}

              {isCompletedToday && (
                <div className="habit-card__complete-check">
                  <CheckmarkDraw size={16} withCircle pulse={completeTriggered} />
                  {completeTriggered && <ConfettiParticles particleCount={16} />}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {habit.type !== "standard" && habit.metric && (
        <div className="habit-card__progress-track">
          <div
            className="habit-card__progress-fill"
            style={{ width: `${progressPercent}%` }}
            data-limit-exceeded={habit.type === "limiter" && currentValue > target}
          />
        </div>
      )}
    </motion.div>
  );

  if (isMobile && !disableSwipe) {
    return (
      <SwipeActionRow
        leftAction={
          canToggle
            ? {
                label: isCompletedToday ? "UNDO" : "DONE",
                icon: isCompletedToday ? <RotateCcw size={14} /> : <Check size={14} />,
                onTrigger: triggerActionWithToast,
                tone: isCompletedToday ? "neutral" : "accent",
              }
            : undefined
        }
        rightAction={{
          label: "DETAILS",
          icon: <Eye size={14} />,
          onTrigger: onClick,
          tone: "neutral",
        }}
      >
        {cardElement}
      </SwipeActionRow>
    );
  }

  return cardElement;
}
