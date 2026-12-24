import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { X, ArrowUpRight, Flame, Trophy, Calendar, TrendingUp, Target } from "lucide-react";
import { Habit } from "../../habits/types";
import { MonthlySummary, WeeklySummary } from "../types";
import { ChartMonthlyComparison } from "./Charts/ChartMonthlyComparison";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { ConsistencyScore } from "./ConsistencyScore";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { EmptyState } from "../../../shared/components/EmptyState/EmptyState";
import {
  SHEET_MOBILE_VARIANTS,
  SPRING_MODAL,
  SPRING_TACTILE,
} from "../../../shared/constants/motion";
import { playMechanicalClick, playSubtleThud } from "../../../shared/services/tactileAudioService";
import "./AnalyticsDetailModal.css";

export type AnalyticsDetailSection =
  | "trend"
  | "weekly"
  | "completion"
  | "master-score"
  | "heatmap"
  | "insights";

interface AnalyticsDetailModalProps {
  section: AnalyticsDetailSection | null;
  monthSummary: MonthlySummary | null;
  weekSummary: WeeklySummary | null;
  habits: Habit[];
  masterScore: number;
  activeStrikes: number;
  strikeSystemEnabled: boolean;
  onClose: () => void;
  onOpenHabitDeepDive: (habitId: string) => void;
}

const SECTION_TITLES: Record<AnalyticsDetailSection, string> = {
  trend: "[ 30-DAY TREND // DETAILED BREAKDOWN ]",
  weekly: "[ WEEKLY COMPARISON // DETAILED BREAKDOWN ]",
  completion: "[ 30-DAY COMPLETION // PERFORMANCE TIERS ]",
  "master-score": "[ MASTER SCORE // FORMULA & BREAKDOWN ]",
  heatmap: "[ ACTIVITY HEATMAP // EXPANDED VIEW ]",
  insights: "[ SMART INSIGHTS // LEADERBOARD & WEEKDAYS ]",
};

const STRIKE_PENALTIES = [0, 5, 12, 20, 30, 50];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function formatDateLabel(iso: string): string {
  const dt = new Date(iso + "T00:00:00");
  if (isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 768px)").matches : false
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 768px)");
    const sync = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  return isMobile;
}

export function AnalyticsDetailModal({
  section,
  monthSummary,
  weekSummary,
  habits,
  masterScore,
  activeStrikes,
  strikeSystemEnabled,
  onClose,
  onOpenHabitDeepDive,
}: AnalyticsDetailModalProps) {
  const navigate = useNavigate();
  const isMobile = useIsMobileViewport();
  const modalRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!section) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const rafId = requestAnimationFrame(() => {
      closeBtnRef.current?.focus();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        playSubtleThud();
        onClose();
        return;
      }

      if (e.key === "Tab" && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !modalRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !modalRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
      previousFocus?.focus?.();
    };
  }, [section, onClose]);

  const monthStats = useMemo(() => {
    const days = monthSummary?.days || [];
    const scheduledDays = days.filter((d) => d.totalScheduled > 0);
    const totalDone = days.reduce((acc, d) => acc + d.totalCompleted, 0);
    const totalSched = days.reduce((acc, d) => acc + d.totalScheduled, 0);
    const perfectDays = scheduledDays.filter((d) => d.completionRate >= 100).length;
    const strongDays = scheduledDays.filter((d) => d.completionRate >= 80 && d.completionRate < 100).length;
    const partialDays = scheduledDays.filter((d) => d.completionRate > 0 && d.completionRate < 80).length;
    const missedDays = scheduledDays.filter((d) => d.completionRate === 0).length;
    const peakDay =
      scheduledDays.length > 0
        ? scheduledDays.reduce((best, d) => (d.completionRate > best.completionRate ? d : best), scheduledDays[0])
        : null;
    const lowDay =
      scheduledDays.length > 0
        ? scheduledDays.reduce((worst, d) => (d.completionRate < worst.completionRate ? d : worst), scheduledDays[0])
        : null;

    return {
      totalDone,
      totalSched,
      scheduledCount: scheduledDays.length,
      perfectDays,
      strongDays,
      partialDays,
      missedDays,
      peakDay,
      lowDay,
    };
  }, [monthSummary]);

  const weekdayStats = useMemo(() => {
    const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const buckets = Array.from({ length: 7 }, (_, i) => ({
      dayIndex: i,
      name: names[i],
      sumRate: 0,
      count: 0,
    }));

    for (const d of monthSummary?.days || []) {
      if (d.totalScheduled <= 0) continue;
      const dow = new Date(d.date + "T00:00:00").getDay();
      if (!isNaN(dow)) {
        buckets[dow].sumRate += d.completionRate;
        buckets[dow].count += 1;
      }
    }

    const order = [1, 2, 3, 4, 5, 6, 0];
    return order.map((idx) => {
      const b = buckets[idx];
      return {
        name: b.name,
        avgRate: b.count > 0 ? Math.round(b.sumRate / b.count) : 0,
        samples: b.count,
      };
    });
  }, [monthSummary]);

  const sortedHabits = useMemo(
    () =>
      [...habits].sort(
        (a, b) =>
          (b.currentStreak || 0) - (a.currentStreak || 0) ||
          (b.longestStreak || 0) - (a.longestStreak || 0)
      ),
    [habits]
  );

  const maxStreak = habits.length > 0 ? Math.max(...habits.map((h) => h.currentStreak || 0), 0) : 0;
  const streakBonus = habits.length > 0 ? Math.min(15, Math.floor(maxStreak / 2)) : 0;
  const strikePenalty = strikeSystemEnabled ? STRIKE_PENALTIES[Math.min(activeStrikes, 5)] || 0 : 0;
  const baseRate = monthSummary?.completionRate || 0;

  return (
    <AnimatePresence>
      {section && (
        <motion.div
          className="analytics-detail-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={() => {
            playSubtleThud();
            onClose();
          }}
        >
          <motion.div
            ref={modalRef}
            className="analytics-detail-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="analytics-detail-title"
            variants={isMobile ? SHEET_MOBILE_VARIANTS : undefined}
            initial={isMobile ? "hidden" : { opacity: 0, scale: 0.96, y: 12 }}
            animate={isMobile ? "visible" : { opacity: 1, scale: 1, y: 0 }}
            exit={isMobile ? "exit" : { opacity: 0, scale: 0.96, y: 12 }}
            transition={isMobile ? undefined : SPRING_MODAL}
            onClick={(e) => e.stopPropagation()}
          >
            {isMobile && <div className="analytics-detail__sheet-handle" aria-hidden="true" />}

            <header className="analytics-detail__header">
              <h2 id="analytics-detail-title" className="t-label">
                {SECTION_TITLES[section]}
              </h2>
              <motion.button
                ref={closeBtnRef}
                type="button"
                className="analytics-detail__close"
                whileTap={{ scale: 0.94 }}
                transition={SPRING_TACTILE}
                onClick={() => {
                  playSubtleThud();
                  onClose();
                }}
                aria-label="Close detail dialog"
                title="Close (Esc)"
              >
                <X size={18} />
              </motion.button>
            </header>

            <div className="analytics-detail__body">
              {section === "trend" && (
                <>
                  <div className="analytics-detail__kpis">
                    <div className="detail-kpi">
                      <span className="t-meta">30-DAY AVG</span>
                      <span className="t-display">
                        <OdometerNumber value={monthSummary?.completionRate || 0} suffix="%" />
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">PEAK DAY</span>
                      <span className="t-body">
                        {monthStats.peakDay
                          ? `${formatDateLabel(monthStats.peakDay.date)} (${monthStats.peakDay.completionRate}%)`
                          : "—"}
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">LOWEST DAY</span>
                      <span className="t-body">
                        {monthStats.lowDay
                          ? `${formatDateLabel(monthStats.lowDay.date)} (${monthStats.lowDay.completionRate}%)`
                          : "—"}
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">TOTAL COMPLETED</span>
                      <span className="t-body">
                        <OdometerNumber value={monthStats.totalDone} /> / {monthStats.totalSched}
                      </span>
                    </div>
                  </div>

                  <div className="analytics-detail__chart-box">
                    <ChartMonthlyComparison currentMonth={monthSummary} height={240} />
                  </div>

                  <div className="analytics-detail__table">
                    <div className="detail-table__head t-meta">
                      <span>DATE</span>
                      <span>COMPLETED</span>
                      <span>RATE</span>
                    </div>
                    {[...(monthSummary?.days || [])].reverse().map((d, idx) => (
                      <div key={d.date} className="detail-table__row">
                        <span className="t-data">{formatDateLabel(d.date)}</span>
                        <span className="t-data">
                          {d.totalCompleted} / {d.totalScheduled}
                        </span>
                        <div className="detail-table__rate-cell">
                          <div className="detail-table__bar">
                            <motion.div
                              className="detail-table__bar-fill"
                              initial={{ scaleX: 0 }}
                              animate={{ scaleX: Math.max(0, Math.min(1, d.completionRate / 100)) }}
                              transition={{
                                duration: 0.4,
                                delay: Math.min(idx * 0.015, 0.25),
                                ease: [0.16, 1, 0.3, 1],
                              }}
                            />
                          </div>
                          <span className="t-data">{d.completionRate}%</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {section === "weekly" && (
                <>
                  <div className="analytics-detail__kpis">
                    <div className="detail-kpi">
                      <span className="t-meta">THIS WEEK</span>
                      <span className="t-display">
                        <OdometerNumber value={weekSummary?.completionRate || 0} suffix="%" />
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">LAST WEEK</span>
                      <span className="t-body">
                        <OdometerNumber value={weekSummary?.previousWeekCompletionRate || 0} suffix="%" />
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">BEST DAY</span>
                      <span className="t-body">
                        {weekSummary?.bestDay
                          ? `${formatDateLabel(weekSummary.bestDay.date)} (${weekSummary.bestDay.completionRate}%)`
                          : "—"}
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">WORST DAY</span>
                      <span className="t-body">
                        {weekSummary?.worstDay
                          ? `${formatDateLabel(weekSummary.worstDay.date)} (${weekSummary.worstDay.completionRate}%)`
                          : "—"}
                      </span>
                    </div>
                  </div>

                  <div className="detail-weekly-bars">
                    {(weekSummary?.days || []).map((d, idx) => (
                      <div key={d.date} className="detail-weekly-row">
                        <span className="t-data detail-weekly-row__date">{formatDateLabel(d.date)}</span>
                        <div className="detail-weekly-row__track">
                          <motion.div
                            className="detail-weekly-row__fill"
                            initial={{ scaleX: 0 }}
                            animate={{ scaleX: Math.max(0, Math.min(1, d.completionRate / 100)) }}
                            transition={{
                              duration: 0.45,
                              delay: idx * 0.04,
                              ease: [0.16, 1, 0.3, 1],
                            }}
                          />
                        </div>
                        <span className="t-data detail-weekly-row__stats">
                          {d.completionRate}% ({d.totalCompleted}/{d.totalScheduled})
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {section === "completion" && (
                <>
                  <div className="analytics-detail__kpis">
                    <div className="detail-kpi">
                      <span className="t-meta">CURRENT 30D</span>
                      <span className="t-display">
                        <OdometerNumber value={monthSummary?.completionRate || 0} suffix="%" />
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">PREVIOUS 30D</span>
                      <span className="t-body">
                        <OdometerNumber value={monthSummary?.previousMonthCompletionRate || 0} suffix="%" />
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">TOTAL DONE</span>
                      <span className="t-body">
                        <OdometerNumber value={monthStats.totalDone} />
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">SCHEDULED</span>
                      <span className="t-body">
                        <OdometerNumber value={monthStats.totalSched} />
                      </span>
                    </div>
                  </div>

                  <div className="detail-tiers">
                    {[
                      { label: "PERFECT DAYS (100%)", count: monthStats.perfectDays, cls: "tier--perfect" },
                      { label: "STRONG DAYS (80–99%)", count: monthStats.strongDays, cls: "tier--strong" },
                      { label: "PARTIAL DAYS (1–79%)", count: monthStats.partialDays, cls: "tier--partial" },
                      { label: "MISSED DAYS (0%)", count: monthStats.missedDays, cls: "tier--missed" },
                    ].map((tier, idx) => {
                      const pct =
                        monthStats.scheduledCount > 0
                          ? Math.round((tier.count / monthStats.scheduledCount) * 100)
                          : 0;
                      return (
                        <div key={tier.label} className="detail-tier-row">
                          <div className="detail-tier-row__head">
                            <span className="t-meta">{tier.label}</span>
                            <span className="t-data">
                              {tier.count} days ({pct}%)
                            </span>
                          </div>
                          <div className="detail-tier-row__track">
                            <motion.div
                              className={`detail-tier-row__fill ${tier.cls}`}
                              initial={{ scaleX: 0 }}
                              animate={{ scaleX: Math.max(0, Math.min(1, pct / 100)) }}
                              transition={{
                                duration: 0.45,
                                delay: idx * 0.05,
                                ease: [0.16, 1, 0.3, 1],
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {section === "master-score" && (
                <div className="detail-master">
                  <div className="detail-master__gauge">
                    <ConsistencyScore rate={masterScore} size={140} />
                  </div>
                  <div className="detail-master__formula">
                    <div className="formula-row">
                      <span className="t-meta">BASE 30-DAY COMPLETION</span>
                      <span className="t-data">+{baseRate} pts</span>
                    </div>
                    <div className="formula-row">
                      <span className="t-meta">STREAK BONUS (MAX STREAK {maxStreak}d ÷ 2, CAP +15)</span>
                      <span className="t-data formula-pos">+{streakBonus} pts</span>
                    </div>
                    <div className="formula-row">
                      <span className="t-meta">
                        STRIKE PENALTY ({strikeSystemEnabled ? `${activeStrikes} ACTIVE` : "SYSTEM OFF"})
                      </span>
                      <span className="t-data formula-neg">-{strikePenalty} pts</span>
                    </div>
                    <div className="formula-row formula-row--total">
                      <span className="t-label">FINAL MASTER SCORE</span>
                      <span className="t-display">
                        <OdometerNumber value={masterScore} /> / 100
                      </span>
                    </div>
                    <p className="t-meta detail-master__tip">
                      <TrendingUp size={13} aria-hidden="true" />
                      <span>
                        {strikePenalty > 0
                          ? "Clearing active strikes immediately recovers your deducted points."
                          : streakBonus < 15
                          ? "Reach a 30-day streak on any habit to unlock the full +15 streak bonus."
                          : "Maximum streak bonus active with zero strike penalties."}
                      </span>
                    </p>
                  </div>
                </div>
              )}

              {section === "heatmap" && (
                <>
                  <div className="analytics-detail__kpis">
                    <div className="detail-kpi">
                      <span className="t-meta">PERFECT DAYS</span>
                      <span className="t-body">
                        <OdometerNumber value={monthStats.perfectDays} />
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">STRONG DAYS</span>
                      <span className="t-body">
                        <OdometerNumber value={monthStats.strongDays} />
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">MISSED DAYS</span>
                      <span className="t-body">
                        <OdometerNumber value={monthStats.missedDays} />
                      </span>
                    </div>
                    <div className="detail-kpi">
                      <span className="t-meta">30D EFFICIENCY</span>
                      <span className="t-display">
                        <OdometerNumber value={monthSummary?.completionRate || 0} suffix="%" />
                      </span>
                    </div>
                  </div>
                  <div className="detail-heatmap-wrap">
                    <ActivityHeatmap />
                  </div>
                </>
              )}

              {section === "insights" && (
                <>
                  <div className="detail-section-block">
                    <h3 className="t-label detail-subheading">
                      <Calendar size={13} aria-hidden="true" /> [ DAY-OF-WEEK PERFORMANCE (30D) ]
                    </h3>
                    <div className="detail-weekdays-grid">
                      {weekdayStats.map((wd, idx) => (
                        <div key={wd.name} className="detail-weekday-card">
                          <span className="t-meta">{wd.name}</span>
                          <span className="t-body">
                            <OdometerNumber value={wd.avgRate} suffix="%" />
                          </span>
                          <div className="detail-weekday-bar">
                            <motion.div
                              className="detail-weekday-bar__fill"
                              initial={{ scaleX: 0 }}
                              animate={{ scaleX: Math.max(0, Math.min(1, wd.avgRate / 100)) }}
                              transition={{
                                duration: 0.4,
                                delay: idx * 0.035,
                                ease: [0.16, 1, 0.3, 1],
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="detail-section-block">
                    <h3 className="t-label detail-subheading">
                      <Trophy size={13} aria-hidden="true" /> [ HABIT STREAK LEADERBOARD ]
                    </h3>
                    <div className="detail-leaderboard">
                      {sortedHabits.length === 0 ? (
                        <EmptyState
                          icon={<Target size={24} />}
                          title="No habits created yet."
                          description="Create your first habit to start building streaks and unlocking weekday performance trends."
                          actionLabel="GO TO HABITS"
                          onAction={() => {
                            onClose();
                            navigate("/habits");
                          }}
                        />
                      ) : (
                        sortedHabits.map((h, idx) => (
                          <div key={h.id} className="detail-leader-row">
                            <div className="detail-leader-row__left">
                              <span className="t-data detail-leader-rank">#{idx + 1}</span>
                              <span className="t-body">{h.title}</span>
                            </div>
                            <div className="detail-leader-row__right">
                              <span className="t-data detail-leader-streak">
                                <Flame size={12} aria-hidden="true" /> {h.currentStreak || 0}d (Best {h.longestStreak || 0}d)
                              </span>
                              <button
                                type="button"
                                className="detail-leader-btn"
                                onClick={() => {
                                  playMechanicalClick();
                                  onClose();
                                  onOpenHabitDeepDive(h.id);
                                }}
                              >
                                <span className="t-label">[ DEEP DIVE ]</span>
                                <ArrowUpRight size={12} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
