import { useState, useCallback, useEffect, useRef, type MouseEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { EyeOff, Eye, RotateCcw } from "lucide-react";
import { Habit, HabitLog } from "../../../habits/types";
import { WidgetHabitCard } from "./WidgetHabitCard";
import { getPeriodStart, isMultiDayMetric, getTotalInRange } from "../../../../shared/utils/dateUtils";
import { playMechanicalClick } from "../../../../shared/services/tactileAudioService";
import { DELETE_COLLAPSE_VARIANTS, ORIGIN_MENU_VARIANTS, SPRING_LAYOUT } from "../../../../shared/constants/motion";

interface WidgetHabitListProps {
  today: string;
  scheduledHabits: Habit[];
  scheduledLimiters: Habit[];
  todayLog: HabitLog | null;
  periodLogs: HabitLog[];
  weeklyResetDay: number;
  onComplete: (habitId: string, increment?: number) => void;
  onUndo: (habitId: string) => void;
  onHideHabit?: (habitId: string) => void;
  onRestoreHidden?: () => void;
  hiddenCount?: number;
  isFrozen?: boolean;
  isLocked?: boolean;
}

export function WidgetHabitList({
  today,
  scheduledHabits,
  scheduledLimiters,
  todayLog,
  periodLogs,
  weeklyResetDay,
  onComplete,
  onUndo,
  onHideHabit,
  onRestoreHidden,
  hiddenCount = 0,
  isFrozen = false,
  isLocked = false,
}: WidgetHabitListProps) {
  const [contextMenu, setContextMenu] = useState<{
    habitId: string;
    title: string;
    x: number;
    y: number;
    originX: number;
    originY: number;
  } | null>(null);
  const [lastHiddenTitle, setLastHiddenTitle] = useState<string | null>(null);
  const hideToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCardContextMenu = useCallback((e: MouseEvent, habit: Habit) => {
    e.preventDefault();
    e.stopPropagation();

    const menuWidth = 176;
    const menuHeight = 44;
    const maxX = window.innerWidth - menuWidth - 8;
    const maxY = window.innerHeight - menuHeight - 8;
    const x = Math.min(Math.max(8, e.clientX), Math.max(8, maxX));
    const y = Math.min(Math.max(8, e.clientY), Math.max(8, maxY));

    setContextMenu({
      habitId: habit.id,
      title: habit.title,
      x,
      y,
      originX: e.clientX - x,
      originY: e.clientY - y,
    });
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const handleClickOutside = () => setContextMenu(null);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("pointerdown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("blur", handleClickOutside);
    window.addEventListener("scroll", handleClickOutside, true);
    return () => {
      window.removeEventListener("pointerdown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("blur", handleClickOutside);
      window.removeEventListener("scroll", handleClickOutside, true);
    };
  }, [contextMenu]);

  useEffect(() => {
    return () => {
      if (hideToastTimerRef.current) clearTimeout(hideToastTimerRef.current);
    };
  }, []);

  const getTarget = (habit: Habit) => {
    return habit.metric?.targetValue ?? 0;
  };

  const getStatus = (habit: Habit) => {
    const entry = todayLog?.habits?.[habit.id];
    const interactedToday = (entry?.completions?.length ?? 0) > 0 || (entry?.value ?? 0) > 0;

    if (isMultiDayMetric(habit)) {
      const target = getTarget(habit);
      const start = getPeriodStart(habit, today, weeklyResetDay);
      const periodCompleted = target > 0 ? getTotalInRange(periodLogs, habit.id, start) >= target : false;
      const isCompletedToday = periodCompleted && interactedToday;
      const sortBucket = isCompletedToday ? 2 : interactedToday ? 1 : 0;
      return { sortBucket, isCompletedToday, doneToday: interactedToday && !periodCompleted };
    }

    const completedToday = entry?.completed === true;
    return { sortBucket: completedToday ? 2 : 0, isCompletedToday: completedToday, doneToday: false };
  };

  const sortByCompletion = (habits: Habit[]) => {
    return [...habits].sort((a, b) => getStatus(a).sortBucket - getStatus(b).sortBucket);
  };

  const sortedHabits = sortByCompletion(scheduledHabits);

  return (
    <div className="widget-habit-list">
      {/* Scheduled Habits */}
      <AnimatePresence mode="popLayout" initial={false}>
        {sortedHabits.map((habit) => {
          const status = getStatus(habit);
          const isMulti = habit.period === "weekly" || habit.period === "monthly" || habit.period === "interval";
          const start = getPeriodStart(habit, today, weeklyResetDay);
          const currentValue = isMulti
            ? getTotalInRange(periodLogs, habit.id, start)
            : todayLog?.habits?.[habit.id]?.value || 0;
          const completions = todayLog?.habits?.[habit.id]?.completions || [];
          return (
            <motion.div
              key={habit.id}
              layout
              variants={DELETE_COLLAPSE_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
              transition={SPRING_LAYOUT}
            >
              <WidgetHabitCard
                habit={habit}
                isCompletedToday={status.isCompletedToday}
                doneToday={status.doneToday}
                currentValue={currentValue}
                completions={completions}
                onComplete={onComplete}
                onUndo={onUndo}
                onContextMenu={handleCardContextMenu}
                disabled={isFrozen || isLocked}
              />
            </motion.div>
          );
        })}
      </AnimatePresence>

      {scheduledHabits.length === 0 && (
        <div className="widget-habit-list__empty t-meta">
          NO HABITS SCHEDULED TODAY
        </div>
      )}

      {/* Limiters Section */}
      {scheduledLimiters && scheduledLimiters.length > 0 && (
        <div className="widget-habit-list__limiters-section" style={{ marginTop: "16px" }}>
          <div
            className="widget-habit-list__section-title t-label"
            style={{ color: "var(--strike-red)", marginBottom: "8px", textShadow: "var(--text-shadow-sharp)" }}
          >
            [ LIMITERS ]
          </div>
          <AnimatePresence mode="popLayout" initial={false}>
            {[...scheduledLimiters]
              .sort((a, b) => {
                const entryA = todayLog?.habits?.[a.id];
                const entryB = todayLog?.habits?.[b.id];
                const intA = (entryA?.completions?.length ?? 0) > 0 || (entryA?.value ?? 0) > 0 ? 1 : 0;
                const intB = (entryB?.completions?.length ?? 0) > 0 || (entryB?.value ?? 0) > 0 ? 1 : 0;
                return intA - intB;
              })
              .map((habit: Habit) => {
                const entry = todayLog?.habits?.[habit.id];
                const interactedToday = (entry?.completions?.length ?? 0) > 0 || (entry?.value ?? 0) > 0;
                const isMulti = habit.period === "weekly" || habit.period === "monthly" || habit.period === "interval";
                const start = getPeriodStart(habit, today, weeklyResetDay);
                const currentValue = isMulti
                  ? getTotalInRange(periodLogs, habit.id, start)
                  : todayLog?.habits?.[habit.id]?.value || 0;
                const completions = todayLog?.habits?.[habit.id]?.completions || [];

                return (
                  <motion.div
                    key={habit.id}
                    layout
                    variants={DELETE_COLLAPSE_VARIANTS}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    transition={SPRING_LAYOUT}
                  >
                    <WidgetHabitCard
                      habit={habit}
                      isCompletedToday={false}
                      doneToday={interactedToday && !(habit.metric && currentValue > habit.metric.targetValue)}
                      currentValue={currentValue}
                      completions={completions}
                      onComplete={onComplete}
                      onUndo={onUndo}
                      onContextMenu={handleCardContextMenu}
                      disabled={isFrozen || isLocked}
                    />
                  </motion.div>
                );
              })}
          </AnimatePresence>
        </div>
      )}

      {/* Hide Undo Toast */}
      <AnimatePresence>
        {lastHiddenTitle && onRestoreHidden && (
          <motion.div
            key="hide-undo-toast"
            role="status"
            className="widget-habit-list__undo-toast"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
          >
            <span className="t-meta">HID {lastHiddenTitle.toUpperCase()}</span>
            <button
              type="button"
              className="widget-habit-list__undo-toast-btn"
              onClick={() => {
                playMechanicalClick();
                if (hideToastTimerRef.current) clearTimeout(hideToastTimerRef.current);
                setLastHiddenTitle(null);
                onRestoreHidden();
              }}
            >
              <RotateCcw size={11} />
              <span>UNDO</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Restore Hidden Habits Bar */}
      {hiddenCount > 0 && onRestoreHidden && (
        <div className="widget-habit-list__restore-bar">
          <button
            type="button"
            className="widget-habit-list__restore-btn"
            onClick={() => {
              playMechanicalClick();
              setLastHiddenTitle(null);
              onRestoreHidden();
            }}
          >
            <Eye size={12} strokeWidth={2.2} />
            <span>[ {hiddenCount} HIDDEN · RESTORE ]</span>
          </button>
        </div>
      )}

      {/* Origin-aware Context Menu Popup */}
      <AnimatePresence>
        {contextMenu && (
          <motion.div
            key="habit-context-menu"
            role="menu"
            aria-label={`Actions for ${contextMenu.title}`}
            className="widget-habit-context-menu"
            variants={ORIGIN_MENU_VARIANTS}
            initial="hidden"
            animate="visible"
            exit="exit"
            style={{
              top: contextMenu.y,
              left: contextMenu.x,
              transformOrigin: `${contextMenu.originX}px ${contextMenu.originY}px`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              className="widget-habit-context-menu__item"
              onClick={() => {
                const { habitId, title } = contextMenu;
                setContextMenu(null);
                playMechanicalClick();
                onHideHabit?.(habitId);
                setLastHiddenTitle(title);
                if (hideToastTimerRef.current) clearTimeout(hideToastTimerRef.current);
                hideToastTimerRef.current = setTimeout(() => setLastHiddenTitle(null), 5000);
              }}
            >
              <EyeOff size={13} strokeWidth={2.5} />
              <span>[ HIDE HABIT ]</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
