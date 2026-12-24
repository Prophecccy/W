import { useState } from "react";
import { motion } from "framer-motion";
import { BarChart3 } from "lucide-react";
import { WeeklySummary } from "../../types";
import { EmptyState } from "../../../../shared/components/EmptyState/EmptyState";
import "./ChartWeeklyComparison.css";

interface Props {
  currentWeek: WeeklySummary | null;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function ChartWeeklyComparison({ currentWeek }: Props) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  if (!currentWeek || currentWeek.days.length === 0) {
    return (
      <EmptyState
        icon={<BarChart3 size={22} />}
        title="No weekly data yet"
        description="Complete scheduled habits this week to populate your day-by-day comparison."
        className="chart-weekly-empty"
      />
    );
  }

  const hasAnyData = currentWeek.days.some((d) => d.totalScheduled > 0);
  const activeDay = activeIdx !== null ? currentWeek.days[activeIdx] : null;
  const activeDayLabel = activeDay
    ? DAY_NAMES[new Date(activeDay.date + "T12:00:00").getDay()]
    : "";

  return (
    <div className="chart-weekly">
      {activeDay && hasAnyData && (
        <div className="chart-weekly__tooltip t-meta" role="status" aria-live="polite">
          <span>{activeDayLabel}</span>
          <span className="chart-weekly__tooltip-rate">{activeDay.completionRate}%</span>
          <span className="chart-weekly__tooltip-count">
            ({activeDay.totalCompleted}/{activeDay.totalScheduled})
          </span>
        </div>
      )}

      <div
        className="chart-bars"
        style={{ opacity: hasAnyData ? 1 : 0.3, pointerEvents: hasAnyData ? "auto" : "none" }}
      >
        {currentWeek.days.map((day, idx) => {
          const dayName = DAY_NAMES[new Date(day.date + "T12:00:00").getDay()];
          const scaleFraction =
            day.totalScheduled > 0 ? Math.max(day.completionRate, 3) / 100 : 0;
          const isSelected = activeIdx === idx;

          return (
            <button
              key={day.date}
              type="button"
              className={`bar-group ${isSelected ? "is-selected" : ""}`}
              aria-label={`${dayName}: ${day.completionRate}% (${day.totalCompleted}/${day.totalScheduled})`}
              aria-pressed={isSelected}
              onMouseEnter={() => setActiveIdx(idx)}
              onMouseLeave={() => setActiveIdx((prev) => (prev === idx ? null : prev))}
              onFocus={() => setActiveIdx(idx)}
              onBlur={() => setActiveIdx((prev) => (prev === idx ? null : prev))}
              onClick={(e) => {
                e.stopPropagation();
                setActiveIdx((prev) => (prev === idx ? null : idx));
              }}
            >
              <div className="bar-container">
                <motion.div
                  className="bar-fill"
                  style={{ transformOrigin: "bottom center" }}
                  initial={{ scaleY: 0 }}
                  animate={{ scaleY: scaleFraction }}
                  transition={{ delay: idx * 0.05, type: "spring", stiffness: 320, damping: 24 }}
                />
              </div>
              <span className="t-meta day-label">{dayName}</span>
            </button>
          );
        })}
      </div>

      {!hasAnyData && (
        <div className="chart-weekly__overlay">
          <div className="chart-weekly__overlay-chip t-meta">
            No scheduled activity this week yet
          </div>
        </div>
      )}
    </div>
  );
}
