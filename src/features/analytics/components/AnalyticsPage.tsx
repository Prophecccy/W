import { useState, useEffect, useMemo, useCallback } from "react";
import { useLocation } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { AlertTriangle } from "lucide-react";
import { useAuth } from "../../auth/hooks/useAuth";
import { getHabits } from "../../habits/services/habitService";
import { generateMonthlySummary, generateWeeklySummary } from "../services/analyticsService";
import { Habit } from "../../habits/types";
import { MonthlySummary, WeeklySummary, InsightCard } from "../types";
import { getToday, formatDate } from "../../../shared/utils/dateUtils";
import { SmartInsightCard } from "./SmartInsightCard";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { ChartWeeklyComparison } from "./Charts/ChartWeeklyComparison";
import { ChartMonthlyComparison } from "./Charts/ChartMonthlyComparison";
import { TimelineReview } from "./TimelineReview";
import { HabitDeepDive } from "./HabitDeepDive";
import { ConsistencyScore } from "./ConsistencyScore";
import { AnalyticsDetailModal, type AnalyticsDetailSection } from "./AnalyticsDetailModal";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";
import { EmptyState } from "../../../shared/components/EmptyState/EmptyState";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { useScrollMemory } from "../../../shared/hooks/useScrollMemory";
import { playMechanicalClick } from "../../../shared/services/tactileAudioService";
import { useUserStore } from "../../../shared/stores/userStore";
import "./AnalyticsPage.css";

export function AnalyticsPage() {
  const { user } = useAuth();
  const { userDoc } = useUserStore();
  const [habits, setHabits] = useState<Habit[]>([]);
  const [monthSummary, setMonthSummary] = useState<MonthlySummary | null>(null);
  const [weekSummary, setWeekSummary] = useState<WeeklySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  // For deep dive
  const [selectedHabitId, setSelectedHabitId] = useState<string | null>(null);
  const [activeDetailSection, setActiveDetailSection] = useState<AnalyticsDetailSection | null>(null);
  const location = useLocation();
  const { ref: scrollRef } = useScrollMemory<HTMLDivElement>("analytics-page");

  const openDetailSection = (sec: AnalyticsDetailSection) => {
    playMechanicalClick();
    setActiveDetailSection(sec);
  };

  const openHabitDeepDive = (habitId: string) => {
    setSelectedHabitId(habitId);
    const searchParams = new URLSearchParams(window.location.search);
    searchParams.set("habit", habitId);
    const newUrl = window.location.pathname + "?" + searchParams.toString();
    window.history.replaceState({}, "", newUrl);
  };

  const handleRetry = useCallback(() => {
    playMechanicalClick();
    setReloadToken((t) => t + 1);
  }, []);

  // Sync selectedHabitId with the 'habit' query parameter
  useEffect(() => {
    const searchParams = new URLSearchParams(location.search);
    const habitParam = searchParams.get("habit");
    setSelectedHabitId(habitParam || null);
  }, [location.search]);

  useEffect(() => {
    let isMounted = true;

    async function load() {
      if (!user) return;
      setLoading(true);
      setError(null);

      try {
        const h = await getHabits();
        if (!isMounted) return;
        setHabits(h);

        const dailyResetTime = userDoc?.settings?.dailyResetTime;
        const today = new Date(getToday(undefined, dailyResetTime) + "T00:00:00");
        const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;

        const weekEnd = new Date(today);
        const weekStart = new Date(weekEnd);
        weekStart.setDate(weekEnd.getDate() - 6);

        const pWeekEnd = new Date(weekStart);
        pWeekEnd.setDate(pWeekEnd.getDate() - 1);
        const pWeekStart = new Date(pWeekEnd);
        pWeekStart.setDate(pWeekStart.getDate() - 6);

        const monthEnd = new Date(today);
        const monthStart = new Date(monthEnd);
        monthStart.setDate(monthStart.getDate() - 29);

        const pMonthEnd = new Date(monthStart);
        pMonthEnd.setDate(pMonthEnd.getDate() - 1);
        const pMonthStart = new Date(pMonthEnd);
        pMonthStart.setDate(pMonthStart.getDate() - 29);

        const [wSum, mSum] = await Promise.all([
          generateWeeklySummary(
            formatDate(weekStart),
            formatDate(weekEnd),
            formatDate(pWeekStart),
            formatDate(pWeekEnd),
            h,
            weeklyResetDay,
            dailyResetTime
          ),
          generateMonthlySummary(
            formatDate(monthStart),
            formatDate(monthEnd),
            formatDate(pMonthStart),
            formatDate(pMonthEnd),
            h,
            weeklyResetDay,
            dailyResetTime
          ),
        ]);

        if (!isMounted) return;
        setWeekSummary(wSum);
        setMonthSummary(mSum);
      } catch (err) {
        if (!isMounted) return;
        console.error("Failed to load analytics:", err);
        setError("Could not calculate analytics right now. Check local storage or network and retry.");
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    load();
    return () => {
      isMounted = false;
    };
  }, [user, userDoc?.settings?.weeklyResetDay, userDoc?.settings?.dailyResetTime, reloadToken]);

  const insights: InsightCard[] = useMemo(() => {
    if (!monthSummary || !weekSummary) return [];

    const sortedByStreak = [...habits].sort((a, b) => b.currentStreak - a.currentStreak);
    const topStreak = sortedByStreak[0];

    return [
      {
        id: "consistency",
        title: "MOST CONSISTENT",
        value: monthSummary.mostConsistent?.title || (habits.length > 0 ? "Complete a habit!" : "Add a habit first"),
        subValue: monthSummary.mostConsistent ? "Top performer" : "Needs completions",
        icon: "Crown",
      },
      {
        id: "improved",
        title: "MOST IMPROVED",
        value: monthSummary.mostImproved?.title || "More data needed",
        subValue: monthSummary.mostImproved ? "Trending up this period" : "Track for a few days",
        icon: "TrendingUp",
      },
      {
        id: "best-day",
        title: "BEST DAY",
        value: weekSummary.bestDay
          ? new Date(weekSummary.bestDay.date + "T00:00:00").toLocaleDateString("en-US", { weekday: "long" })
          : "No activity yet",
        subValue: weekSummary.bestDay
          ? `${weekSummary.bestDay.completionRate}% completion`
          : "Complete habits to see trends",
        icon: "CalendarCheck",
      },
      {
        id: "streak",
        title: "HIGHEST STREAK",
        value: topStreak ? topStreak.title : "No habits yet",
        subValue: topStreak
          ? `${topStreak.currentStreak} day${topStreak.currentStreak !== 1 ? "s" : ""} active`
          : "Create your first habit",
        icon: "Flame",
      },
    ];
  }, [monthSummary, weekSummary, habits]);

  const displayInsights = loading
    ? (Array.from({ length: 4 }, (_, idx) => ({
        id: `skel-${idx}`,
        title: "",
        value: "",
        subValue: "",
        icon: "",
      })) as InsightCard[])
    : insights;

  const masterScore = useMemo(() => {
    const rate = monthSummary?.completionRate || 0;
    const strikeSystemEnabled = userDoc?.settings?.strikeSystemEnabled ?? true;
    const strikesCount = strikeSystemEnabled ? userDoc?.strikes?.current || 0 : 0;

    let score = rate;
    const strikePenalties = [0, 5, 12, 20, 30, 50];
    const penalty = strikePenalties[Math.min(strikesCount, 5)] || 0;
    score -= penalty;

    if (habits.length > 0) {
      const maxStreak = Math.max(...habits.map((h) => h.currentStreak || 0), 0);
      const streakBonus = Math.min(15, Math.floor(maxStreak / 2));
      score += streakBonus;
    }

    return Math.max(0, Math.min(100, Math.round(score)));
  }, [monthSummary?.completionRate, userDoc?.strikes?.current, userDoc?.settings?.strikeSystemEnabled, habits]);

  const currentMonthRate = monthSummary?.completionRate || 0;
  const previousMonthRate = monthSummary?.previousMonthCompletionRate || 0;
  const selectedHabit = selectedHabitId ? habits.find((h) => h.id === selectedHabitId) : undefined;

  return (
    <div className="analytics-page" ref={scrollRef}>
      <div className="analytics-page__inner">
        <header className="analytics-header">
          <p className="t-meta" style={{ opacity: 0.6 }}>
            {loading ? "CALCULATING TRENDS..." : error ? "DATA UNAVAILABLE" : "DATA REFRESHED"}
          </p>
        </header>

        {error && !loading ? (
          <section className="analytics-card analytics-error-card" role="alert">
            <EmptyState
              icon={<AlertTriangle size={28} />}
              title="ANALYTICS LOAD FAILED"
              description={error}
              actionLabel="RETRY"
              onAction={handleRetry}
            />
          </section>
        ) : (
          <>
            <section className="smart-insights-row">
              {displayInsights.map((i) => (
                <SmartInsightCard
                  key={i.id}
                  insight={i}
                  loading={loading}
                  onClick={!loading && !i.id.startsWith("skel-") ? () => openDetailSection("insights") : undefined}
                />
              ))}
            </section>

            <AnimatePresence mode="wait" initial={false}>
              {loading ? (
                <motion.div
                  key="analytics-skeleton"
                  className="analytics-grid"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                  aria-busy="true"
                  aria-label="Loading analytics dashboard"
                >
                  <div className="analytics-card heatmap-card analytics-skeleton-card">
                    <SkeletonCard rows={6} height={280} />
                  </div>
                  <div className="analytics-card rate-card analytics-skeleton-card">
                    <SkeletonCard rows={2} height={150} />
                  </div>
                  <div className="analytics-card chart-card analytics-skeleton-card">
                    <SkeletonCard rows={4} height={220} />
                  </div>
                  <div className="analytics-card chart-card analytics-skeleton-card">
                    <SkeletonCard rows={4} height={220} />
                  </div>
                  <div className="analytics-card rate-card analytics-skeleton-card">
                    <SkeletonCard rows={3} height={150} />
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="analytics-content"
                  className="analytics-grid"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                >
                  <div
                    className="analytics-card heatmap-card analytics-card--clickable"
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      if ((e.target as Element).closest(".carousel-nav-btn, .heatmap-cell, .heatmap-selected-summary")) {
                        return;
                      }
                      openDetailSection("heatmap");
                    }}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openDetailSection("heatmap");
                      }
                    }}
                  >
                    <div className="analytics-card__top-bar">
                      <span className="analytics-expand-tag t-label">[ EXPAND ↗ ]</span>
                    </div>
                    <ActivityHeatmap />
                  </div>

                  <div
                    className="analytics-card rate-card analytics-card--clickable"
                    role="button"
                    tabIndex={0}
                    onClick={() => openDetailSection("completion")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openDetailSection("completion");
                      }
                    }}
                  >
                    <div className="analytics-card__head">
                      <h2 className="t-label">[ 30-DAY COMPLETION ]</h2>
                      <span className="analytics-expand-tag t-label">[ ↗ ]</span>
                    </div>
                    <div className="rate-content">
                      <span className="t-display">
                        <OdometerNumber value={currentMonthRate} suffix="%" />
                      </span>
                      <div className={`trend ${currentMonthRate >= previousMonthRate ? "up" : "down"}`}>
                        {currentMonthRate >= previousMonthRate ? "↗" : "↘"}{" "}
                        <OdometerNumber value={Math.abs(currentMonthRate - previousMonthRate)} suffix="%" /> vs last
                      </div>
                    </div>
                  </div>

                  <div
                    className="analytics-card chart-card analytics-card--clickable"
                    role="button"
                    tabIndex={0}
                    onClick={() => openDetailSection("weekly")}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openDetailSection("weekly");
                      }
                    }}
                  >
                    <div className="analytics-card__head">
                      <h2 className="t-label">[ WEEKLY COMPARISON ]</h2>
                      <span className="analytics-expand-tag t-label">[ EXPAND ↗ ]</span>
                    </div>
                    <ChartWeeklyComparison currentWeek={weekSummary} />
                  </div>

                  <div
                    className="analytics-card chart-card analytics-card--clickable"
                    role="button"
                    tabIndex={0}
                    onClick={() => openDetailSection("trend")}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openDetailSection("trend");
                      }
                    }}
                  >
                    <div className="analytics-card__head">
                      <h2 className="t-label">[ 30-DAY TREND ]</h2>
                      <span className="analytics-expand-tag t-label">[ EXPAND ↗ ]</span>
                    </div>
                    <ChartMonthlyComparison currentMonth={monthSummary} />
                  </div>

                  <div
                    className="analytics-card rate-card analytics-card--clickable"
                    role="button"
                    tabIndex={0}
                    onClick={() => openDetailSection("master-score")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openDetailSection("master-score");
                      }
                    }}
                  >
                    <div className="analytics-card__head">
                      <h2 className="t-label">[ MASTER SCORE ]</h2>
                      <span className="analytics-expand-tag t-label">[ ↗ ]</span>
                    </div>
                    <ConsistencyScore rate={masterScore} size={100} />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <TimelineReview />

            <div className="analytics-card">
              <h2 className="t-label">[ HABITS LIST (Click for Deep Dive) ]</h2>
              {habits.length === 0 && !loading ? (
                <EmptyState
                  title="No habits created yet."
                  description="Add a daily or weekly habit to unlock per-habit deep dives."
                />
              ) : (
                <div className="habits-list-container">
                  {habits.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      className="habit-deep-dive-trigger"
                      onClick={() => openHabitDeepDive(h.id)}
                    >
                      {h.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <AnalyticsDetailModal
        section={activeDetailSection}
        monthSummary={monthSummary}
        weekSummary={weekSummary}
        habits={habits}
        masterScore={masterScore}
        activeStrikes={userDoc?.strikes?.current || 0}
        strikeSystemEnabled={userDoc?.settings?.strikeSystemEnabled ?? true}
        onClose={() => setActiveDetailSection(null)}
        onOpenHabitDeepDive={openHabitDeepDive}
      />

      <AnimatePresence>
        {selectedHabit && (
          <motion.div
            initial={{ opacity: 0, y: 28 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 28 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            style={{ position: "fixed", inset: 0, zIndex: 1120 }}
          >
            <HabitDeepDive
              habit={selectedHabit}
              onClose={() => {
                setSelectedHabitId(null);
                const searchParams = new URLSearchParams(window.location.search);
                if (searchParams.has("habit")) {
                  searchParams.delete("habit");
                  const newSearch = searchParams.toString();
                  const newUrl = window.location.pathname + (newSearch ? `?${newSearch}` : "");
                  window.history.replaceState({}, "", newUrl);
                }
              }}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
