import { useEffect, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { motion } from "framer-motion";
import { Habit } from "../../habits/types";
import { HabitAnalytics } from "../types";
import { generateHabitAnalytics } from "../services/analyticsService";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { getLogRange } from "../../habits/services/logService";
import { getToday, formatDate } from "../../../shared/utils/dateUtils";
import { useUserStore } from "../../../shared/stores/userStore";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";
import { EmptyState } from "../../../shared/components/EmptyState/EmptyState";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { playMechanicalClick, playSubtleThud } from "../../../shared/services/tactileAudioService";
import "./HabitDeepDive.css";

interface Props {
  habit: Habit;
  onClose: () => void;
}

export function HabitDeepDive({ habit, onClose }: Props) {
  const [stats, setStats] = useState<HabitAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const { userDoc } = useUserStore();
  const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        playSubtleThud();
        onCloseRef.current();
      } else if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previousFocus?.focus?.();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const endDate = getToday();

        const creationDate = new Date(habit.createdAt);
        const habitStartDate = habit.startDate
          ? new Date(habit.startDate + "T00:00:00")
          : creationDate;
        const earliestHabitDate = habitStartDate < creationDate ? habitStartDate : creationDate;
        const ninetyDaysAgo = new Date();
        ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
        const startD = earliestHabitDate < ninetyDaysAgo ? earliestHabitDate : ninetyDaysAgo;

        const logs = await getLogRange(formatDate(startD), endDate);
        if (cancelled) return;

        const computed = generateHabitAnalytics(habit, logs, weeklyResetDay);
        setStats(computed);
      } catch (err) {
        if (cancelled) return;
        console.error("Failed to analyze habit:", err);
        setError("Could not load habit history. Check storage access and retry.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [habit, weeklyResetDay, reloadToken]);

  const handleClose = () => {
    playSubtleThud();
    onClose();
  };

  const renderBody = () => {
    if (loading) {
      return (
        <div className="hdd-grid" aria-busy="true" aria-label="Loading habit deep dive">
          <SkeletonCard rows={2} height={116} />
          <SkeletonCard rows={2} height={116} />
          <SkeletonCard rows={2} height={116} />
          <div className="heatmap-wrapper">
            <SkeletonCard rows={6} height={280} />
          </div>
          <div className="tod-chart">
            <SkeletonCard rows={4} height={180} />
          </div>
        </div>
      );
    }

    if (error || !stats) {
      return (
        <div className="analytics-card hdd-error-card" role="alert">
          <EmptyState
            icon={<AlertTriangle size={26} />}
            title="ANALYSIS UNAVAILABLE"
            description={error || "No analytics could be computed for this habit."}
            actionLabel="RETRY"
            onAction={() => {
              playMechanicalClick();
              setReloadToken((t) => t + 1);
            }}
          />
        </div>
      );
    }

    const morningCount = stats.timeOfDayDistribution.slice(6, 12).reduce((a, b) => a + b, 0);
    const afternoonCount = stats.timeOfDayDistribution.slice(12, 18).reduce((a, b) => a + b, 0);
    const eveningCount = stats.timeOfDayDistribution.slice(18, 22).reduce((a, b) => a + b, 0);
    const nightCount = [
      ...stats.timeOfDayDistribution.slice(22, 24),
      ...stats.timeOfDayDistribution.slice(0, 6),
    ].reduce((a, b) => a + b, 0);

    const periods = [
      { label: "Morning", range: "6 AM – 12 PM", count: morningCount, icon: "🌅" },
      { label: "Afternoon", range: "12 PM – 6 PM", count: afternoonCount, icon: "☀️" },
      { label: "Evening", range: "6 PM – 10 PM", count: eveningCount, icon: "🌇" },
      { label: "Night", range: "10 PM – 6 AM", count: nightCount, icon: "🌙" },
    ];

    const totalCompletions = periods.reduce((sum, p) => sum + p.count, 0);
    const maxPeriodCount = Math.max(...periods.map((p) => p.count), 1);
    const peakPeriod = periods.reduce(
      (prev, current) => (prev.count > current.count ? prev : current),
      periods[0]
    );

    return (
      <div className="hdd-grid">
        <div className="analytics-card metric-card">
          <span className="t-label text-muted">ALL-TIME RATE</span>
          <span className="t-display">
            <OdometerNumber value={stats.completionRateAllTime} suffix="%" />
          </span>
        </div>
        <div className="analytics-card metric-card">
          <span className="t-label text-muted">CURRENT STREAK</span>
          <span className="t-display">
            <OdometerNumber value={habit.currentStreak} /> <span>days</span>
          </span>
        </div>
        <div className="analytics-card metric-card">
          <span className="t-label text-muted">LONGEST STREAK</span>
          <span className="t-display">
            <OdometerNumber value={habit.longestStreak} /> <span>days</span>
          </span>
        </div>

        <div className="analytics-card heatmap-wrapper">
          <h3 className="t-label">[ ACTIVITY HISTORY ]</h3>
          <ActivityHeatmap habit={habit} habitId={habit.id} />
        </div>

        <div className="analytics-card tod-chart">
          <h3 className="t-label">[ TIME OF DAY ]</h3>
          <div className="tod-content">
            <div className="tod-summary-box">
              <span className="tod-summary-title">Peak Activity</span>
              {totalCompletions > 0 ? (
                <p className="tod-summary-highlight">
                  Most active during <span>{peakPeriod.label}</span> ({peakPeriod.icon}) with{" "}
                  <span>{peakPeriod.count}</span> completion{peakPeriod.count !== 1 ? "s" : ""}.
                </p>
              ) : (
                <p className="tod-summary-highlight" style={{ opacity: 0.65 }}>
                  No completion times recorded yet.
                </p>
              )}
            </div>
            <div className="tod-progress-list">
              {periods.map((p, idx) => {
                const fraction = totalCompletions > 0 ? p.count / maxPeriodCount : 0;
                return (
                  <div key={p.label} className="tod-row">
                    <span className="tod-row-icon" aria-hidden="true">{p.icon}</span>
                    <div className="tod-row-info">
                      <span className="tod-row-label">{p.label}</span>
                      <span className="tod-row-range">{p.range}</span>
                    </div>
                    <div className="tod-progress-container">
                      <motion.div
                        className="tod-progress-fill"
                        style={{ transformOrigin: "left center" }}
                        initial={{ scaleX: 0 }}
                        animate={{ scaleX: fraction }}
                        transition={{
                          duration: 0.45,
                          delay: idx * 0.05,
                          ease: [0.16, 1, 0.3, 1],
                        }}
                      />
                    </div>
                    <span className="tod-row-count">
                      {p.count} {p.count === 1 ? "log" : "logs"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      ref={dialogRef}
      className="habit-deep-dive"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hdd-title"
    >
      <div className="hdd-header">
        <h2 id="hdd-title" className="t-display hdd-title">
          [ {habit.title.toUpperCase()} ]
        </h2>
        <button
          ref={closeBtnRef}
          type="button"
          onClick={handleClose}
          className="btn-close"
          aria-label="Close habit deep dive"
          title="Close (Esc)"
        >
          <X size={22} />
        </button>
      </div>

      {renderBody()}
    </div>
  );
}
