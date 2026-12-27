import { useEffect, useState, useMemo, useRef, useCallback } from "react";
import type { CSSProperties, MouseEvent, TouchEvent } from "react";
import { Habit, HabitLog } from "../../habits/types";
import { getLogRange } from "../../habits/services/logService";
import { getHabits } from "../../habits/services/habitService";
import { isHabitScheduledToday } from "../../habits/utils/scheduleEngine";
import { useAuth } from "../../auth/hooks/useAuth";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { getToday, formatDate } from "../../../shared/utils/dateUtils";
import { useUserStore } from "../../../shared/stores/userStore";
import { getCompletionRate } from "../services/analyticsService";
import { SPRING_LAYOUT } from "../../../shared/constants/motion";
import { playMechanicalClick } from "../../../shared/services/tactileAudioService";
import "./ActivityHeatmap.css";

interface Props {
  habitId?: string;
  habit?: Habit;
}

interface Cell {
  date: string;
  rate: number;
  completedCount: number;
  scheduledCount: number;
  isGhost: boolean;
  isEmpty: boolean;
}

interface MonthData {
  year: number;
  month: number;
  cells: Cell[];
  efficiency: number;
}

interface CachedScope {
  months: Map<string, MonthData>;
  oldestDate: string;
}

const FULL_MONTH_NAMES = [
  "JANUARY",
  "FEBRUARY",
  "MARCH",
  "APRIL",
  "MAY",
  "JUNE",
  "JULY",
  "AUGUST",
  "SEPTEMBER",
  "OCTOBER",
  "NOVEMBER",
  "DECEMBER",
];

function monthKey(year: number, month: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

function getAccentContrastColor(): string {
  if (typeof window === "undefined") return "#ffffff";
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  let r = 91;
  let g = 141;
  let b = 239;

  if (raw.startsWith("#")) {
    const hex = raw.slice(1);
    if (hex.length === 3) {
      r = parseInt(hex[0] + hex[0], 16);
      g = parseInt(hex[1] + hex[1], 16);
      b = parseInt(hex[2] + hex[2], 16);
    } else if (hex.length >= 6) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    }
  } else {
    const match = raw.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (match) {
      r = Number(match[1]);
      g = Number(match[2]);
      b = Number(match[3]);
    }
  }

  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 150 ? "#0b0c0e" : "#ffffff";
}

function buildMonthData(
  m: Date,
  logMap: Record<string, HabitLog>,
  logs: HabitLog[],
  habits: Habit[],
  habitId: string | undefined,
  targetHabit: Habit | null | undefined,
  todayStr: string,
  oldestHabitDateStr: string,
  weeklyResetDay: number,
  dailyResetTime?: string
): MonthData {
  const mYear = m.getFullYear();
  const mMonth = m.getMonth();
  const daysInMonth = new Date(mYear, mMonth + 1, 0).getDate();
  const cells: Cell[] = [];

  const firstDayOfMonth = new Date(mYear, mMonth, 1).getDay();
  const startOffsetDays = (firstDayOfMonth + 6) % 7;

  for (let i = 0; i < startOffsetDays; i++) {
    cells.push({
      date: `empty-start-${mYear}-${mMonth}-${i}`,
      rate: -1,
      completedCount: 0,
      scheduledCount: 0,
      isGhost: true,
      isEmpty: true,
    });
  }

  let totalCompleted = 0;
  let totalScheduled = 0;

  for (let i = 1; i <= daysInMonth; i++) {
    const d = new Date(mYear, mMonth, i);
    const dateStr = formatDate(d);

    const scheduledHabits = habitId
      ? habits.filter((h) => h.id === habitId && isHabitScheduledToday(h, dateStr, weeklyResetDay))
      : habits.filter((h) => isHabitScheduledToday(h, dateStr, weeklyResetDay));

    let scheduled = scheduledHabits.length;
    let completed = 0;

    const log = logMap[dateStr];
    if (log) {
      if (habitId) {
        const entry = log.habits?.[habitId];
        const hasActivity = Boolean(
          entry && (entry.completed || (entry.completions?.length ?? 0) > 0 || (entry.value ?? 0) > 0)
        );
        if (hasActivity) {
          completed = 1;
        }
      } else {
        completed = habits.filter((h) => {
          const entry = log.habits?.[h.id];
          if (!entry) return false;
          if (entry.completed) return true;
          if (h.period === "weekly" || h.period === "monthly" || h.period === "interval") {
            return (entry.value ?? 0) > 0 || (entry.completions?.length ?? 0) > 0;
          }
          return false;
        }).length;
      }
    }

    if (completed > scheduled) {
      scheduled = completed;
    }

    totalScheduled += scheduled;
    totalCompleted += completed;

    let rate = 0;
    if (dateStr > todayStr || (dateStr < oldestHabitDateStr && completed === 0)) {
      rate = 0;
      totalScheduled -= scheduled;
      totalCompleted -= completed;
    } else {
      rate = scheduled === 0 ? 0 : Math.round((completed / scheduled) * 100);
    }

    cells.push({
      date: dateStr,
      rate,
      completedCount: completed,
      scheduledCount: scheduled,
      isGhost: (dateStr < oldestHabitDateStr && completed === 0) || dateStr > todayStr,
      isEmpty: false,
    });
  }

  const remainder = cells.length % 7;
  if (remainder !== 0) {
    const trailingEmpty = 7 - remainder;
    for (let i = 0; i < trailingEmpty; i++) {
      cells.push({
        date: `empty-end-${mYear}-${mMonth}-${i}`,
        rate: -1,
        completedCount: 0,
        scheduledCount: 0,
        isGhost: true,
        isEmpty: true,
      });
    }
  }

  const monthStartStr = formatDate(new Date(mYear, mMonth, 1));
  const monthEndStr = formatDate(new Date(mYear, mMonth, daysInMonth));

  const efficiency =
    targetHabit?.period === "weekly" || targetHabit?.period === "interval"
      ? getCompletionRate(
          logs,
          [targetHabit],
          monthStartStr,
          monthEndStr,
          targetHabit.id,
          weeklyResetDay,
          dailyResetTime
        )
      : totalScheduled === 0
      ? 0
      : Math.round((totalCompleted / totalScheduled) * 100);

  return {
    year: mYear,
    month: mMonth,
    cells,
    efficiency,
  };
}

export function ActivityHeatmap({ habitId: propHabitId, habit }: Props) {
  const habitId = habit?.id || propHabitId;
  const { user } = useAuth();
  const { userDoc } = useUserStore();
  const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
  const dailyResetTime = userDoc?.settings?.dailyResetTime;

  const [monthsData, setMonthsData] = useState<MonthData[]>([]);
  const [currentViewDate, setCurrentViewDate] = useState(() => {
    const [y, m] = getToday(undefined, dailyResetTime).split("-").map(Number);
    return new Date(y, m - 1, 1);
  });
  const [isLoading, setIsLoading] = useState(false);
  const [oldestDate, setOldestDate] = useState<string>(() => getToday(undefined, dailyResetTime));
  const [selectedCell, setSelectedCell] = useState<Cell | null>(null);
  const [lowGraphics, setLowGraphics] = useState(
    () => typeof document !== "undefined" && document.body.classList.contains("low-graphics")
  );
  const [accentContrast, setAccentContrast] = useState<string>(() => getAccentContrastColor());

  const cacheRef = useRef<Map<string, CachedScope>>(new Map());
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const scopeKey = `${habitId || "__global__"}:${weeklyResetDay}:${dailyResetTime ?? ""}:${user?.metadata?.creationTime ?? "local"}:${
    habit?.startDate ?? ""
  }:${habit?.createdAt ?? ""}`;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncLowGraphics = () => setLowGraphics(document.body.classList.contains("low-graphics"));
    syncLowGraphics();
    const classObserver = new MutationObserver(syncLowGraphics);
    classObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });

    const updateContrast = () => setAccentContrast(getAccentContrastColor());
    updateContrast();
    const styleObserver = new MutationObserver(updateContrast);
    styleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });

    return () => {
      classObserver.disconnect();
      styleObserver.disconnect();
    };
  }, []);

  const maxCompletions = useMemo(() => {
    if (habitId) return 1;
    let maxVal = 1;
    for (const mData of monthsData) {
      for (const cell of mData.cells) {
        if (!cell.isGhost && !cell.isEmpty && cell.completedCount > maxVal) {
          maxVal = cell.completedCount;
        }
      }
    }
    return maxVal;
  }, [monthsData, habitId]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const year = currentViewDate.getFullYear();
      const month = currentViewDate.getMonth();
      const months = [-1, 0, 1].map((offset) => new Date(year, month + offset, 1));
      const keys = months.map((m) => monthKey(m.getFullYear(), m.getMonth()));

      let scope = cacheRef.current.get(scopeKey);
      if (!scope) {
        scope = { months: new Map(), oldestDate: getToday(undefined, dailyResetTime) };
        cacheRef.current.set(scopeKey, scope);
      }

      // Instant hit when all 3 visible months are already cached
      if (keys.every((k) => scope!.months.has(k))) {
        setMonthsData(keys.map((k) => scope!.months.get(k)!));
        setOldestDate(scope.oldestDate);
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      try {
        const startD = months[0];
        const lastMonth = months[months.length - 1];
        const daysInLastMonth = new Date(lastMonth.getFullYear(), lastMonth.getMonth() + 1, 0).getDate();
        const endD = new Date(lastMonth.getFullYear(), lastMonth.getMonth(), daysInLastMonth);

        const [logs, habits] = await Promise.all([
          getLogRange(formatDate(startD), formatDate(endD)),
          getHabits(),
        ]);
        if (cancelled) return;

        const logMap: Record<string, HabitLog> = {};
        for (const log of logs) logMap[log.date] = log;

        const todayStr = getToday(undefined, dailyResetTime);
        const targetHabit = habit || (habitId ? habits.find((h) => h.id === habitId) : null);

        let oldestHabitDateStr = scope.oldestDate;
        let computedOldest = todayStr;
        if (targetHabit) {
          let habitStart = targetHabit.startDate || formatDate(new Date(targetHabit.createdAt));
          for (const log of logs) {
            const entry = log.habits?.[targetHabit.id];
            if (entry && (entry.completed || (entry.completions?.length ?? 0) > 0 || (entry.value ?? 0) > 0)) {
              if (log.date < habitStart) habitStart = log.date;
            }
          }
          computedOldest = habitStart;
        } else if (habits.length > 0) {
          computedOldest = habits.reduce((min, h) => {
            const d = h.startDate || formatDate(new Date(h.createdAt));
            return d < min ? d : min;
          }, todayStr);
        }

        if (computedOldest < oldestHabitDateStr || scope.months.size === 0) {
          oldestHabitDateStr = computedOldest;
          scope.oldestDate = oldestHabitDateStr;
        }

        const generatedMonths = months.map((m) => {
          const data = buildMonthData(
            m,
            logMap,
            logs,
            habits,
            habitId,
            targetHabit,
            todayStr,
            oldestHabitDateStr,
            weeklyResetDay,
            dailyResetTime
          );
          scope!.months.set(monthKey(data.year, data.month), data);
          return data;
        });

        setOldestDate(oldestHabitDateStr);
        setMonthsData(generatedMonths);
      } catch (err) {
        if (!cancelled) console.error("Failed to load heatmap data:", err);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [currentViewDate, habitId, habit, weeklyResetDay, dailyResetTime, scopeKey, user?.metadata?.creationTime]);

  const [oldestYear, oldestMonth] = oldestDate.split("-").map(Number);

  const isLeftDisabled =
    currentViewDate.getFullYear() < oldestYear ||
    (currentViewDate.getFullYear() === oldestYear && currentViewDate.getMonth() <= oldestMonth - 1);

  const [todayYear, todayMonth] = getToday(undefined, dailyResetTime).split("-").map(Number);
  const isRightDisabled =
    currentViewDate.getFullYear() > todayYear ||
    (currentViewDate.getFullYear() === todayYear && currentViewDate.getMonth() >= todayMonth - 1);

  const stepPrev = useCallback(() => {
    if (isLeftDisabled || isLoading) return;
    playMechanicalClick();
    setCurrentViewDate((prev) => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
  }, [isLeftDisabled, isLoading]);

  const stepNext = useCallback(() => {
    if (isRightDisabled || isLoading) return;
    playMechanicalClick();
    setCurrentViewDate((prev) => new Date(prev.getFullYear(), prev.getMonth() + 1, 1));
  }, [isRightDisabled, isLoading]);

  const handlePrevMonth = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    stepPrev();
  };

  const handleNextMonth = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    stepNext();
  };

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (!t) return;
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;

    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    // Clean horizontal deadzone so vertical page scrolling stays smooth
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0) stepNext();
      else stepPrev();
    }
  };

  const centerMonth = monthsData[1];
  const prevTitle = isLeftDisabled
    ? "Already at earliest habit history month"
    : "View previous month";
  const nextTitle = isRightDisabled
    ? "Cannot view future months beyond today"
    : "View next month";

  const describeCell = (c: Cell): string =>
    habitId
      ? c.completedCount > 0
        ? `${c.date}: Completed`
        : c.scheduledCount > 0
        ? `${c.date}: Missed`
        : `${c.date}: Rest Day (Not scheduled)`
      : `${c.date}: ${c.completedCount} habit${c.completedCount === 1 ? "" : "s"} completed`;

  return (
    <div
      className="activity-heatmap-container"
      style={{ "--heatmap-accent-contrast": accentContrast } as CSSProperties}
    >
      <div className="heatmap-global-header">
        {centerMonth && (
          <div className="heatmap-dynamic-title">
            <span className="bracket-text">[</span>
            <span className="accent-text month-name">{FULL_MONTH_NAMES[centerMonth.month]}</span>
            <span className="year-text">{centerMonth.year}</span>
            <span className="bracket-text">]</span>
          </div>
        )}
        <h2 className="t-label">[ ACTIVITY HEATMAP ]</h2>
        {(isLeftDisabled || isRightDisabled) && (
          <span className="heatmap-boundary-note t-meta">
            {isLeftDisabled && isRightDisabled
              ? "Showing current month (earliest record)"
              : isRightDisabled
              ? "Latest available month"
              : "Earliest recorded month"}
          </span>
        )}
      </div>

      <div
        className="heatmap-carousel-wrapper"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <button
          type="button"
          onClick={handlePrevMonth}
          disabled={isLeftDisabled}
          aria-label={prevTitle}
          title={prevTitle}
          className="carousel-nav-btn prev"
        >
          <ChevronLeft size={22} />
        </button>

        <div className="heatmap-carousel">
          <AnimatePresence initial={false} mode="popLayout">
            {monthsData.map((mData, index) => {
              const offset = index - 1;
              const absOffset = Math.abs(offset);
              const flankClass = offset < 0 ? "is-prev" : offset > 0 ? "is-next" : "";
              const targetFilter =
                absOffset === 0 || lowGraphics
                  ? "none"
                  : "blur(1.5px) grayscale(100%)";

              return (
                <motion.div
                  key={`${mData.year}-${mData.month}`}
                  className={`month-block offset-${absOffset} ${flankClass}`}
                  layout
                  aria-hidden={absOffset > 0 || undefined}
                  initial={{ opacity: 0, scale: 0.84, x: offset > 0 ? 48 : -48 }}
                  animate={{
                    opacity: absOffset === 0 ? 1 : 0.36,
                    scale: absOffset === 0 ? 1 : 0.84,
                    x: 0,
                    zIndex: 3 - absOffset,
                    filter: targetFilter,
                  }}
                  exit={{ opacity: 0, scale: 0.72, x: offset > 0 ? -48 : 48 }}
                  transition={{
                    layout: SPRING_LAYOUT,
                    opacity: { duration: 0.2, ease: [0.16, 1, 0.3, 1] },
                    scale: SPRING_LAYOUT,
                    filter: { duration: 0.2, ease: [0.16, 1, 0.3, 1] },
                    x: SPRING_LAYOUT,
                  }}
                >
                  <div className="month-card">
                    <div className="month-card-header">
                      <div className="month-card-efficiency">
                        <div className="efficiency-label">EFFICIENCY:</div>
                        <div className="efficiency-value">{mData.efficiency}%</div>
                      </div>
                    </div>

                    <div className="month-card-weekdays">
                      <span>M</span>
                      <span>T</span>
                      <span>W</span>
                      <span>T</span>
                      <span>F</span>
                      <span>S</span>
                      <span>S</span>
                    </div>

                    <div className="activity-heatmap">
                      {mData.cells.map((c) => {
                        if (c.isEmpty) {
                          return <div key={c.date} className="heatmap-cell empty" aria-hidden="true" />;
                        }

                        let level = 0;
                        if (habitId) {
                          if (c.completedCount > 0 || c.rate > 0) {
                            if (c.rate >= 100 || c.completedCount > 0) level = 4;
                            else if (c.rate >= 66) level = 3;
                            else if (c.rate >= 33) level = 2;
                            else level = 1;
                          }
                        } else if (c.completedCount > 0) {
                          level = Math.max(
                            1,
                            Math.min(4, Math.ceil((c.completedCount / maxCompletions) * 4))
                          );
                        }

                        const dayNum = parseInt(c.date.split("-")[2], 10);
                        const isRestDay =
                          !!habitId && !c.isGhost && c.scheduledCount === 0 && c.completedCount === 0;
                        const tooltipText = describeCell(c);
                        const isSelected = selectedCell?.date === c.date && absOffset === 0;

                        if (c.isGhost || absOffset > 0) {
                          return (
                            <div
                              key={c.date}
                              className={`heatmap-cell level-${level} ${c.isGhost ? "ghost" : ""} ${
                                isRestDay ? "rest-day" : ""
                              }`}
                              title={tooltipText}
                            >
                              <span className="cell-date">{dayNum}</span>
                            </div>
                          );
                        }

                        return (
                          <button
                            key={c.date}
                            type="button"
                            className={`heatmap-cell level-${level} ${isRestDay ? "rest-day" : ""} ${
                              isSelected ? "is-selected" : ""
                            }`}
                            title={tooltipText}
                            aria-label={tooltipText}
                            aria-pressed={isSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              playMechanicalClick();
                              setSelectedCell((prev) => (prev?.date === c.date ? null : c));
                            }}
                          >
                            <span className="cell-date">{dayNum}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>

        <button
          type="button"
          onClick={handleNextMonth}
          disabled={isRightDisabled}
          aria-label={nextTitle}
          title={nextTitle}
          className="carousel-nav-btn next"
        >
          <ChevronRight size={22} />
        </button>
      </div>

      {selectedCell && (
        <div
          className="heatmap-selected-summary t-meta"
          role="status"
          aria-live="polite"
          onClick={(e) => e.stopPropagation()}
        >
          <span>{describeCell(selectedCell)}</span>
          <button
            type="button"
            className="heatmap-selected-clear t-label"
            onClick={() => setSelectedCell(null)}
            aria-label="Clear selected day"
          >
            [ CLEAR ]
          </button>
        </div>
      )}

      <div className="heatmap-legend">
        <span className="legend-label">LESS</span>
        <div className="legend-items-container" aria-hidden="true">
          <div className="heatmap-cell level-0" />
          <div className="heatmap-cell level-1" />
          <div className="heatmap-cell level-2" />
          <div className="heatmap-cell level-3" />
          <div className="heatmap-cell level-4" />
        </div>
        <span className="legend-label">MORE</span>
      </div>
    </div>
  );
}
