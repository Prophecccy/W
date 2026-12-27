import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Info, Trash2, Undo2, Target, ListChecks } from "lucide-react";
import { HabitCard } from "../../features/habits/components/HabitCard/HabitCard";
import { TodoCard } from "../../features/todos/components/TodoCard/TodoCard";
import { DailyNote } from "../../features/habits/components/DailyNote/DailyNote";
import { OdometerNumber } from "../../shared/components/OdometerNumber/OdometerNumber";
import { SkeletonCard } from "../../shared/components/Skeleton/Skeleton";
import { EmptyState } from "../../shared/components/EmptyState/EmptyState";
import { useToast } from "../../shared/components/Toast/Toast";
import { SwipeActionRow } from "../components/SwipeActionRow/SwipeActionRow";
import type { Habit, HabitLog, HabitGroup } from "../../features/habits/types";
import type { Todo } from "../../features/todos/types";
import { getHabits, deleteHabit, archiveExpiredEndpointHabits } from "../../features/habits/services/habitService";
import { getGroups } from "../../features/habits/services/groupService";
import { getTodayLog, getLogRange, completeHabit, uncompleteHabit } from "../../features/habits/services/logService";
import { getLocalNote } from "../../features/logs/services/localLogService";
import {
  getTodos,
  completeTodo,
  completeNumberedTodoFull,
  stepIncrementNumberedTodo,
  deleteTodo,
  restoreTodo,
  toggleSubTodo,
} from "../../features/todos/services/todoService";
import { applySubTodoToggle, canCompleteParentTodo } from "../../features/todos/utils/subtodoUtils";
import { isHabitScheduledToday, isHabitResting, isHabitWithinActiveWindow } from "../../features/habits/utils/scheduleEngine";
import { HabitDetail } from "../../features/habits/components/HabitDetail/HabitDetail";
import { useLogicalToday } from "../../shared/hooks/useLogicalToday";
import type { User } from "../../shared/types";
import { useTimeLeft } from "../../features/dashboard/hooks/useTimeLeft";
import { isTauri, confirmDialog } from "../../shared/utils/tauri";
import { playMechanicalClick, playSubtleThud } from "../../shared/services/tactileAudioService";
import {
  DELETE_COLLAPSE_VARIANTS,
  ELASTIC_PILL_TRANSITION,
  SPRING_LAYOUT,
} from "../../shared/constants/motion";
import "./MobileDashboard.css";

interface MobileDashboardProps {
  userDoc: User;
  gapResult?: any;
}

type MobileTab = "all" | "habits" | "limiters" | "todos";

export function MobileDashboard({ userDoc }: MobileDashboardProps) {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [log, setLog] = useState<HabitLog | null>(null);
  const [periodLogs, setPeriodLogs] = useState<HabitLog[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [groups, setGroups] = useState<HabitGroup[]>([]);
  const [selectedHabitId, setSelectedHabitId] = useState<string | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [mobileTab, setMobileTab] = useState<MobileTab>("all");

  // Preserve scrollTop of #mobile-main-scroll per segment tab
  const tabScrollRef = useRef<Record<MobileTab, number>>({
    all: 0,
    habits: 0,
    limiters: 0,
    todos: 0,
  });

  const handleTabSwitch = useCallback(
    (nextTab: MobileTab) => {
      if (nextTab === mobileTab) return;
      playMechanicalClick();
      const scroller = document.getElementById("mobile-main-scroll");
      if (scroller) {
        tabScrollRef.current[mobileTab] = scroller.scrollTop;
        try {
          sessionStorage.setItem(`w_scroll_mem:mobile-dash:${mobileTab}`, String(scroller.scrollTop));
        } catch {
          /* ignore quota */
        }
      }
      setMobileTab(nextTab);
    },
    [mobileTab]
  );

  useEffect(() => {
    const scroller = document.getElementById("mobile-main-scroll");
    if (!scroller) return;
    let targetY = tabScrollRef.current[mobileTab];
    try {
      const saved = sessionStorage.getItem(`w_scroll_mem:mobile-dash:${mobileTab}`);
      if (saved !== null) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed) && parsed >= 0) targetY = parsed;
      }
    } catch {
      /* ignore */
    }
    requestAnimationFrame(() => {
      scroller.scrollTop = targetY;
    });
  }, [mobileTab]);

  const today = useLogicalToday(userDoc?.settings?.dailyResetTime);

  const timeLeft = useTimeLeft(
    userDoc?.settings?.wakeUpTime || "07:00",
    userDoc?.settings?.bedTime || "23:00"
  );

  useEffect(() => {
    let active = true;
    let unsubPromise: Promise<(() => void)[]> | null = null;

    const handleDataSynced = () => {
      setRefreshTrigger((prev) => prev + 1);
    };

    if (typeof window !== "undefined") {
      window.addEventListener("w:data-synced", handleDataSynced);
    }

    async function setupListeners() {
      if (!isTauri()) return [];
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (!active) return [];

        const unHabit = await listen("widget-habit-updated", () => {
          setRefreshTrigger((prev) => prev + 1);
        });
        const unTodo = await listen("widget-todo-updated", () => {
          setRefreshTrigger((prev) => prev + 1);
        });
        const unSynced = await listen("w_data_synced", () => {
          if (active) setRefreshTrigger((prev) => prev + 1);
        });
        const unLocalDb = await listen("w_localdb_write", () => {
          if (active) setRefreshTrigger((prev) => prev + 1);
        });

        return [unHabit, unTodo, unSynced, unLocalDb];
      } catch (e) {
        console.error("Failed to setup listeners in MobileDashboard", e);
        return [];
      }
    }

    unsubPromise = setupListeners();

    return () => {
      active = false;
      if (typeof window !== "undefined") {
        window.removeEventListener("w:data-synced", handleDataSynced);
      }
      if (unsubPromise) {
        unsubPromise.then((unsubs) => unsubs.forEach((unsub) => unsub())).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLog((prev) => (prev && prev.date !== today ? null : prev));
    async function loadData() {
      try {
        const [fetchedHabits, fetchedLog, fetchedTodos, fetchedGroups, localNote] = await Promise.all([
          getHabits(),
          getTodayLog(userDoc?.settings?.dailyResetTime),
          getTodos(),
          getGroups(),
          getLocalNote(today).catch((err) => {
            console.warn("MobileDashboard: Failed to read local note (vault may be locked):", err);
            return "";
          }),
        ]);
        if (!active) return;
        fetchedLog.notes = localNote;
        archiveExpiredEndpointHabits(fetchedHabits, today).catch(() => {});

        const activeHabits = fetchedHabits.filter((h) => isHabitWithinActiveWindow(h, today));
        setHabits(activeHabits);
        setGroups(fetchedGroups);
        setLog(fetchedLog);
        setTodos(fetchedTodos);

        const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
        const scheduled = activeHabits.filter((h) => isHabitScheduledToday(h, today, weeklyResetDay));
        let minStart = today;
        for (const h of scheduled) {
          if (!isMultiDayMetric(h)) continue;
          const start = getPeriodStart(h, today, weeklyResetDay);
          if (start < minStart) minStart = start;
        }

        if (scheduled.some(isMultiDayMetric)) {
          const logs = await getLogRange(minStart, today);
          if (!active) return;
          setPeriodLogs(logs);
        } else {
          if (!active) return;
          setPeriodLogs([]);
        }
      } catch (e) {
        console.error("MobileDashboard Load Error", e);
      } finally {
        if (active) setLoading(false);
      }
    }
    loadData();
    return () => {
      active = false;
    };
  }, [today, userDoc?.settings?.weeklyResetDay, userDoc?.settings?.dailyResetTime, refreshTrigger]);

  // ── Optimistic Habit Complete / Undo with Rollback ─────────────────
  const handleCompleteHabitOptimistic = useCallback(
    async (h: Habit) => {
      if (userDoc?.freeze?.active) {
        showToast("[ APP IS FROZEN ]");
        return;
      }
      const prevLog = log;
      const prevPeriodLogs = periodLogs;
      const existing = log?.habits?.[h.id];
      const existingVal = existing?.value ?? 0;
      const target = h.metric?.targetValue ?? 1;
      const nextVal = existingVal + 1;
      const multiDay = isMultiDayMetric(h);
      const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
      const periodTotalAfter = multiDay
        ? getTotalInRange(periodLogs, h.id, getPeriodStart(h, today, weeklyResetDay)) + 1
        : nextVal;
      const nextCompleted = h.type === "limiter" ? false : periodTotalAfter >= target;

      // Optimistically patch today's log
      if (log) {
        const nextEntry = {
          completed: nextCompleted,
          value: nextVal,
          target,
          completions: [...(existing?.completions ?? []), { timestamp: Date.now(), value: 1 }],
        };
        setLog({
          ...log,
          habits: { ...log.habits, [h.id]: nextEntry },
        });
      }

      // Optimistically patch periodLogs for multi-day metric/limiter habits
      if (multiDay) {
        setPeriodLogs((prev) => {
          const idx = prev.findIndex((p) => p.date === today);
          if (idx === -1) {
            return [
              ...prev,
              {
                date: today,
                uid: log?.uid ?? h.uid,
                habits: {
                  [h.id]: {
                    completed: nextCompleted,
                    value: nextVal,
                    target,
                    completions: [...(existing?.completions ?? []), { timestamp: Date.now(), value: 1 }],
                  },
                },
              },
            ];
          }
          const cur = prev[idx];
          const curEntry = cur.habits?.[h.id];
          const copy = [...prev];
          copy[idx] = {
            ...cur,
            habits: {
              ...cur.habits,
              [h.id]: {
                completed: nextCompleted,
                value: (curEntry?.value ?? 0) + 1,
                target,
                completions: [...(curEntry?.completions ?? []), { timestamp: Date.now(), value: 1 }],
              },
            },
          };
          return copy;
        });
      }

      try {
        await completeHabit(h.id, 1, target, "", userDoc?.settings?.dailyResetTime);
        setRefreshTrigger((prev) => prev + 1);
      } catch (err) {
        console.error("[MobileDashboard] completeHabit failed, rolling back:", err);
        setLog(prevLog);
        setPeriodLogs(prevPeriodLogs);
        showToast(
          err instanceof Error && /freeze/i.test(err.message)
            ? "[ FROZEN — COMPLETION DISABLED ]"
            : "[ UPDATE FAILED — REVERTED ]"
        );
      }
    },
    [log, periodLogs, today, userDoc?.settings?.dailyResetTime, userDoc?.settings?.weeklyResetDay, showToast]
  );

  const handleUndoHabitOptimistic = useCallback(
    async (h: Habit) => {
      const prevLog = log;
      const prevPeriodLogs = periodLogs;

      if (log) {
        const nextHabits = { ...log.habits };
        delete nextHabits[h.id];
        setLog({ ...log, habits: nextHabits });
      }

      if (isMultiDayMetric(h)) {
        setPeriodLogs((prev) =>
          prev.map((entry) => {
            if (entry.date !== today || !entry.habits?.[h.id]) return entry;
            const nextHabits = { ...entry.habits };
            delete nextHabits[h.id];
            return { ...entry, habits: nextHabits };
          })
        );
      }

      try {
        await uncompleteHabit(h.id, userDoc?.settings?.dailyResetTime);
        setRefreshTrigger((prev) => prev + 1);
      } catch (err) {
        console.error("[MobileDashboard] uncompleteHabit failed, rolling back:", err);
        setLog(prevLog);
        setPeriodLogs(prevPeriodLogs);
        showToast("[ UNDO FAILED — REVERTED ]");
      }
    },
    [log, periodLogs, today, userDoc?.settings?.dailyResetTime, showToast]
  );

  // ── Todo Actions (with Safe Delete + Undo Toast) ───────────────────
  const handleCompleteTodo = useCallback(
    async (t: Todo) => {
      if (!canCompleteParentTodo(t)) {
        showToast("[ COMPLETE SUB-DIRECTIVES FIRST ]");
        return;
      }
      const prevTodos = todos;
      setTodos((prev) => prev.filter((item) => item.id !== t.id));
      try {
        if (t.type === "numbered") {
          await completeNumberedTodoFull(t.id, t);
        } else {
          await completeTodo(t.id);
        }
      } catch (err) {
        console.error("[MobileDashboard] completeTodo failed:", err);
        setTodos(prevTodos);
        showToast("[ COMPLETE FAILED — REVERTED ]");
      }
    },
    [todos, showToast]
  );

  const handleDeleteTodoSafe = useCallback(
    async (t: Todo) => {
      const prevTodos = todos;
      setTodos((prev) => prev.filter((item) => item.id !== t.id));
      try {
        await deleteTodo(t.id);
        showToast(`[ DIRECTIVE DELETED ] — ${t.title}`, {
          actionLabel: "UNDO",
          duration: 6000,
          onAction: async () => {
            setTodos((prev) => {
              if (prev.some((item) => item.id === t.id)) return prev;
              return [...prev, t].sort((a, b) => a.order - b.order);
            });
            try {
              await restoreTodo(t);
              showToast("[ DIRECTIVE SAVED ]");
            } catch (err) {
              console.error("[MobileDashboard] restoreTodo failed:", err);
              setRefreshTrigger((prev) => prev + 1);
              showToast("[ RESTORE FAILED ]");
            }
          },
        });
      } catch (err) {
        console.error("[MobileDashboard] deleteTodo failed:", err);
        setTodos(prevTodos);
        showToast("[ DELETE FAILED — REVERTED ]");
      }
    },
    [todos, showToast]
  );

  const openQuickAdd = () => {
    playMechanicalClick();
    window.dispatchEvent(new CustomEvent("w:open-quick-add"));
  };

  // Derived habits
  const scheduledHabits = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    return habits
      .filter((h) => {
        if (isHabitResting(h, userDoc?.settings?.dailyResetTime)) return false;
        if (isMultiDayMetric(h) && h.metric) {
          const target = h.metric.targetValue;
          const start = getPeriodStart(h, today, weeklyResetDay);
          const total = getTotalInRange(periodLogs, h.id, start);
          if (target > 0 && total >= target) return false;
        }
        const isComplete = !!log?.habits?.[h.id]?.completed;
        if (isComplete) return false;
        return isHabitScheduledToday(h, today, weeklyResetDay) && h.type !== "limiter";
      })
      .sort((a, b) => {
        const aEntry = log?.habits?.[a.id];
        const bEntry = log?.habits?.[b.id];
        const aDoneToday = (aEntry?.completions?.length ?? 0) > 0 || (aEntry?.value ?? 0) > 0;
        const bDoneToday = (bEntry?.completions?.length ?? 0) > 0 || (bEntry?.value ?? 0) > 0;
        return Number(aDoneToday) - Number(bDoneToday);
      });
  }, [habits, log, today, periodLogs, userDoc?.settings?.weeklyResetDay, userDoc?.settings?.dailyResetTime]);

  const scheduledLimiters = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    return habits
      .filter((h) => {
        if (h.type !== "limiter") return false;
        if (isHabitResting(h, userDoc?.settings?.dailyResetTime)) return false;
        return isHabitScheduledToday(h, today, weeklyResetDay);
      })
      .sort((a, b) => {
        const aEntry = log?.habits?.[a.id];
        const bEntry = log?.habits?.[b.id];
        const aDoneToday = (aEntry?.completions?.length ?? 0) > 0 || (aEntry?.value ?? 0) > 0;
        const bDoneToday = (bEntry?.completions?.length ?? 0) > 0 || (bEntry?.value ?? 0) > 0;
        return Number(aDoneToday) - Number(bDoneToday);
      });
  }, [habits, log, today, userDoc?.settings?.weeklyResetDay, userDoc?.settings?.dailyResetTime]);

  const currentTodos = useMemo(() => {
    return todos.filter((t) => {
      const isFuture = t.future && t.future > today;
      const isExpiredAndDisappeared =
        t.postDeadlineAction === "disappear" && t.deadline && t.deadline < today;
      return !isFuture && !isExpiredAndDisappeared;
    });
  }, [todos, today]);

  const totalScheduledHabits = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    return habits.filter((h) => {
      if (isHabitResting(h, userDoc?.settings?.dailyResetTime)) return false;
      return isHabitScheduledToday(h, today, weeklyResetDay) && h.type !== "limiter";
    }).length;
  }, [habits, today, userDoc?.settings?.weeklyResetDay, userDoc?.settings?.dailyResetTime]);

  const completedHabitsCount = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    return habits.filter((h) => {
      if (isHabitResting(h, userDoc?.settings?.dailyResetTime)) return false;
      if (!isHabitScheduledToday(h, today, weeklyResetDay) || h.type === "limiter") return false;
      if (isMultiDayMetric(h) && h.metric) {
        const target = h.metric.targetValue;
        const start = getPeriodStart(h, today, weeklyResetDay);
        const total = getTotalInRange(periodLogs, h.id, start);
        return target > 0 && total >= target;
      }
      return !!log?.habits?.[h.id]?.completed;
    }).length;
  }, [habits, log, today, periodLogs, userDoc?.settings?.weeklyResetDay, userDoc?.settings?.dailyResetTime]);

  const progressPercentage =
    totalScheduledHabits > 0 ? Math.round((completedHabitsCount / totalScheduledHabits) * 100) : 0;

  const handleToggleSubTodo = async (todoId: string, subtodoId: string) => {
    const todo = todos.find((t) => t.id === todoId);
    if (!todo) return;

    const preview = applySubTodoToggle(todo, subtodoId);
    if (!preview.ok) return;

    if (preview.shouldCompleteParent) {
      setTodos((prev) => prev.filter((t) => t.id !== todoId));
    } else {
      setTodos((prev) =>
        prev.map((t) =>
          t.id === todoId
            ? { ...t, subtodos: preview.subtodos, updatedAt: Date.now() }
            : t
        )
      );
    }

    try {
      const res = await toggleSubTodo(todoId, subtodoId);
      if (!res.ok) {
        setRefreshTrigger((prev) => prev + 1);
      }
    } catch (e) {
      console.error("Failed to toggle sub-todo:", e);
      setRefreshTrigger((prev) => prev + 1);
    }
  };

  const currentStrikes = userDoc?.strikes?.current ?? 0;
  const fuelPct = Math.max(0, Math.min(100, Math.round(timeLeft.percent)));

  const tabs: { id: MobileTab; label: string }[] = [
    { id: "all", label: "[ ALL ]" },
    { id: "habits", label: `[ HABITS (${scheduledHabits.length}) ]` },
    ...(scheduledLimiters.length > 0
      ? [{ id: "limiters" as MobileTab, label: `[ LIMITERS (${scheduledLimiters.length}) ]` }]
      : []),
    { id: "todos", label: `[ TODOS (${currentTodos.length}) ]` },
  ];

  if (loading) {
    return (
      <div className="mobile-dashboard" aria-busy="true" aria-label="Loading mobile dashboard">
        <SkeletonCard rows={1} height={84} />
        <div className="mobile-dashboard__stats-deck">
          <SkeletonCard rows={1} height={68} />
          <SkeletonCard rows={1} height={68} />
          <SkeletonCard rows={1} height={68} />
          <SkeletonCard rows={1} height={68} />
        </div>
        <div className="mobile-cards-stack">
          <SkeletonCard rows={2} height={82} />
          <SkeletonCard rows={2} height={82} />
          <SkeletonCard rows={2} height={82} />
        </div>
      </div>
    );
  }

  return (
    <div className="mobile-dashboard">
      {/* ─── 1. Mobile Horizontal Fuel Strip ─── */}
      <div className="mobile-dashboard__fuel-card">
        <div className="mobile-dashboard__fuel-header">
          <span className="mobile-dashboard__fuel-title t-label">[ WAKING FUEL ]</span>
          <span
            className={`mobile-dashboard__fuel-badge ${timeLeft.phase === "sleeping" ? "badge--sleep" : ""}`}
          >
            {timeLeft.phase === "sleeping" ? (
              "[ RECOVERY ]"
            ) : (
              <>
                <OdometerNumber value={fuelPct} suffix="%" /> OPERATIONAL
              </>
            )}
          </span>
        </div>
        <div className="mobile-dashboard__fuel-track">
          <div
            className={`mobile-dashboard__fuel-bar ${timeLeft.percent <= 15 ? "bar--critical" : ""}`}
            style={{ width: `${fuelPct}%` }}
          />
        </div>
      </div>

      {/* ─── 2. Tactical Telemetry Metrics Deck ─── */}
      <div className="mobile-dashboard__stats-deck">
        <div className="mobile-stats-cell">
          <span className="mobile-stats-cell__label t-label">DONE</span>
          <span className="mobile-stats-cell__value t-data">
            <OdometerNumber value={completedHabitsCount} />
          </span>
        </div>
        <div className="mobile-stats-divider" />
        <div className="mobile-stats-cell">
          <span className="mobile-stats-cell__label t-label">PENDING</span>
          <span className="mobile-stats-cell__value t-data">
            <OdometerNumber value={scheduledHabits.length} />
          </span>
        </div>
        <div className="mobile-stats-divider" />
        <div className="mobile-stats-cell">
          <span className="mobile-stats-cell__label t-label">STRIKES</span>
          <span
            className={`mobile-stats-cell__value t-data ${currentStrikes >= 3 ? "text-warning" : ""}`}
          >
            <OdometerNumber value={currentStrikes} suffix="/5" />
          </span>
        </div>
        <div className="mobile-stats-divider" />
        <div className="mobile-stats-cell">
          <span className="mobile-stats-cell__label t-label">PROGRESS</span>
          <span className="mobile-stats-cell__value t-data">
            <OdometerNumber value={progressPercentage} suffix="%" />
          </span>
        </div>
      </div>

      {/* ─── 3. Tactical Segment Filter Tabs ─── */}
      <div className="mobile-dashboard__tabs scroll-fade-x" role="tablist" aria-label="Dashboard sections">
        {tabs.map((tabItem) => {
          const isActive = mobileTab === tabItem.id;
          return (
            <button
              key={tabItem.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`mobile-tab-btn ${isActive ? "mobile-tab-btn--active" : ""}`}
              onClick={() => handleTabSwitch(tabItem.id)}
            >
              {isActive && (
                <motion.span
                  layoutId="mobile-dash-tabs"
                  className="mobile-tab-btn__pill"
                  transition={ELASTIC_PILL_TRANSITION}
                  aria-hidden="true"
                />
              )}
              <span className="mobile-tab-btn__label">{tabItem.label}</span>
            </button>
          );
        })}
      </div>

      {/* ─── 4. Stream of Active Directives ─── */}
      <div className="mobile-dashboard__stream">
        {/* HABITS SECTION */}
        {(mobileTab === "all" || mobileTab === "habits") && (
          <section className="mobile-section">
            <div className="mobile-section__header">
              <span className="t-label">[ ACTIVE PROTOCOLS ]</span>
              <span className="t-meta">{scheduledHabits.length} REMAINING</span>
            </div>
            {scheduledHabits.length === 0 ? (
              <EmptyState
                icon={<Target size={22} />}
                title={
                  totalScheduledHabits > 0
                    ? "ALL PROTOCOLS COMPLETE"
                    : "NO HABITS SCHEDULED TODAY"
                }
                description={
                  totalScheduledHabits > 0
                    ? "Every scheduled habit for today has been executed. Add another protocol if needed."
                    : "Tap the button below or the + FAB to initialize your first daily habit."
                }
                actionLabel="+ NEW HABIT"
                onAction={openQuickAdd}
              />
            ) : (
              <div className="mobile-cards-stack">
                <AnimatePresence mode="popLayout" initial={false}>
                  {scheduledHabits.map((h) => {
                    const hEntry = log?.habits?.[h.id];
                    const isDoneToday =
                      (hEntry?.completions?.length ?? 0) > 0 || (hEntry?.value ?? 0) > 0;
                    return (
                      <motion.div
                        key={h.id}
                        layout
                        variants={DELETE_COLLAPSE_VARIANTS}
                        initial="initial"
                        animate="animate"
                        exit="exit"
                        transition={SPRING_LAYOUT}
                      >
                        <SwipeActionRow
                          leftAction={{
                            label: "DONE",
                            icon: <Check size={16} aria-hidden="true" />,
                            tone: "accent",
                            onTrigger: () => handleCompleteHabitOptimistic(h),
                          }}
                          rightAction={
                            isDoneToday
                              ? {
                                  label: "UNDO",
                                  icon: <Undo2 size={16} aria-hidden="true" />,
                                  tone: "neutral",
                                  onTrigger: () => handleUndoHabitOptimistic(h),
                                }
                              : {
                                  label: "DETAILS",
                                  icon: <Info size={16} aria-hidden="true" />,
                                  tone: "neutral",
                                  onTrigger: () => {
                                    playSubtleThud();
                                    setSelectedHabitId(h.id);
                                  },
                                }
                          }
                        >
                          <HabitCard
                            habit={h}
                            isCompletedToday={false}
                            doneToday={isDoneToday}
                            currentValue={hEntry?.value ?? 0}
                            disableSwipe
                            onComplete={() => handleCompleteHabitOptimistic(h)}
                            onUndo={() => handleUndoHabitOptimistic(h)}
                            onClick={() => {
                              playSubtleThud();
                              setSelectedHabitId(h.id);
                            }}
                            userResetTime={userDoc?.settings?.dailyResetTime}
                          />
                        </SwipeActionRow>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </div>
            )}
          </section>
        )}

        {/* LIMITERS SECTION */}
        {(mobileTab === "all" || mobileTab === "limiters") && scheduledLimiters.length > 0 && (
          <section className="mobile-section">
            <div className="mobile-section__header">
              <span className="t-label">[ ACTIVE LIMITERS ]</span>
              <span className="t-meta">{scheduledLimiters.length} ACTIVE</span>
            </div>
            <div className="mobile-cards-stack">
              <AnimatePresence mode="popLayout" initial={false}>
                {scheduledLimiters.map((h) => {
                  const hEntry = log?.habits?.[h.id];
                  const isDoneToday =
                    (hEntry?.completions?.length ?? 0) > 0 || (hEntry?.value ?? 0) > 0;
                  return (
                    <motion.div
                      key={h.id}
                      layout
                      variants={DELETE_COLLAPSE_VARIANTS}
                      initial="initial"
                      animate="animate"
                      exit="exit"
                      transition={SPRING_LAYOUT}
                    >
                      <SwipeActionRow
                        leftAction={{
                          label: "+1 LOG",
                          icon: <Check size={16} aria-hidden="true" />,
                          tone: "accent",
                          onTrigger: () => handleCompleteHabitOptimistic(h),
                        }}
                        rightAction={
                          isDoneToday
                            ? {
                                label: "UNDO",
                                icon: <Undo2 size={16} aria-hidden="true" />,
                                tone: "neutral",
                                onTrigger: () => handleUndoHabitOptimistic(h),
                              }
                            : {
                                label: "DETAILS",
                                icon: <Info size={16} aria-hidden="true" />,
                                tone: "neutral",
                                onTrigger: () => {
                                  playSubtleThud();
                                  setSelectedHabitId(h.id);
                                },
                              }
                        }
                      >
                        <HabitCard
                          habit={h}
                          isCompletedToday={false}
                          doneToday={isDoneToday}
                          currentValue={hEntry?.value ?? 0}
                          onComplete={() => handleCompleteHabitOptimistic(h)}
                          onUndo={() => handleUndoHabitOptimistic(h)}
                          onClick={() => {
                            playSubtleThud();
                            setSelectedHabitId(h.id);
                          }}
                          userResetTime={userDoc?.settings?.dailyResetTime}
                        />
                      </SwipeActionRow>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            </div>
          </section>
        )}

        {/* TODOS SECTION */}
        {(mobileTab === "all" || mobileTab === "todos") && (
          <section className="mobile-section">
            <div className="mobile-section__header">
              <span className="t-label">[ DIRECTIVES ]</span>
              <span className="t-meta">{currentTodos.length} QUEUED</span>
            </div>
            {currentTodos.length === 0 ? (
              <EmptyState
                icon={<ListChecks size={22} />}
                title="QUEUE CLEAR"
                description="Zero pending directives. Swipe right on tasks to complete or left to delete with undo."
                actionLabel="+ NEW DIRECTIVE"
                onAction={openQuickAdd}
              />
            ) : (
              <div className="mobile-cards-stack">
                <AnimatePresence mode="popLayout" initial={false}>
                  {currentTodos.map((t) => (
                    <motion.div
                      key={t.id}
                      layout
                      variants={DELETE_COLLAPSE_VARIANTS}
                      initial="initial"
                      animate="animate"
                      exit="exit"
                      transition={SPRING_LAYOUT}
                    >
                      <SwipeActionRow
                        leftAction={
                          canCompleteParentTodo(t)
                            ? {
                                label: "DONE",
                                icon: <Check size={16} aria-hidden="true" />,
                                tone: "accent",
                                onTrigger: () => handleCompleteTodo(t),
                              }
                            : undefined
                        }
                        rightAction={{
                          label: "DELETE",
                          icon: <Trash2 size={16} aria-hidden="true" />,
                          tone: "danger",
                          onTrigger: () => handleDeleteTodoSafe(t),
                        }}
                      >
                        <TodoCard
                          todo={t}
                          disableSwipe
                          onComplete={() => handleCompleteTodo(t)}
                          onClick={async () => {
                            if (t.type === "numbered" && t.numbered) {
                              const prevTodos = todos;
                              const nextVal = t.numbered.current + 1;
                              if (nextVal >= t.numbered.target) {
                                setTodos((prev) => prev.filter((item) => item.id !== t.id));
                              } else {
                                const updated = {
                                  ...t,
                                  numbered: { ...t.numbered, current: nextVal },
                                };
                                setTodos((prev) =>
                                  prev.map((item) => (item.id === t.id ? updated : item))
                                );
                              }
                              try {
                                await stepIncrementNumberedTodo(t.id);
                              } catch (err) {
                                console.error("[MobileDashboard] Failed to increment numbered todo:", err);
                                setTodos(prevTodos);
                                showToast("[ UPDATE FAILED — REVERTED ]");
                              }
                            } else {
                              playMechanicalClick();
                            }
                          }}
                          onToggleSubTodo={(subtodoId) => handleToggleSubTodo(t.id, subtodoId)}
                          onDelete={() => handleDeleteTodoSafe(t)}
                          dailyResetTime={userDoc?.settings?.dailyResetTime}
                        />
                      </SwipeActionRow>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            )}
          </section>
        )}

        {/* DAILY LOGBOOK NOTE */}
        <section className="mobile-section mobile-section--note">
          <DailyNote
            key={today}
            initialNote={log?.date === today ? (log.notes ?? "") : ""}
            dailyResetTime={userDoc?.settings?.dailyResetTime}
            date={today}
          />
        </section>
      </div>

      {/* ─── Detail Modal / Sheet ─── */}
      <AnimatePresence>
        {selectedHabitId && habits.find((h) => h.id === selectedHabitId) && (
          <HabitDetail
            habit={habits.find((h) => h.id === selectedHabitId)!}
            onClose={() => setSelectedHabitId(null)}
            userResetTime={userDoc?.settings?.dailyResetTime}
            groups={groups}
            onGroupCreated={(newG) => setGroups((prev) => [...prev, newG])}
            onUpdate={(updated) => {
              if (updated.isArchived) {
                setHabits((prev) => prev.filter((h) => h.id !== updated.id));
              } else {
                setHabits((prev) => prev.map((h) => (h.id === updated.id ? updated : h)));
              }
              setRefreshTrigger((prev) => prev + 1);
            }}
            onDeleteRequest={async (habit) => {
              const confirmed = await confirmDialog("PERMANENTLY PURGE HABIT?");
              if (confirmed) {
                try {
                  await deleteHabit(habit.id);
                  setHabits((prev) => prev.filter((h) => h.id !== habit.id));
                  setSelectedHabitId(null);
                  setRefreshTrigger((prev) => prev + 1);
                } catch (e) {
                  console.error("Failed to delete habit", e);
                }
              }
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────────────
function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getWeekStart(dateStr: string, weekStartDay: number): string {
  const d = new Date(dateStr + "T12:00:00");
  if (isNaN(d.getTime())) return dateStr;
  let safety = 0;
  while (d.getDay() !== weekStartDay && safety < 10) {
    d.setDate(d.getDate() - 1);
    safety++;
  }
  return formatDate(d);
}

function getMonthStart(dateStr: string): string {
  return `${dateStr.slice(0, 7)}-01`;
}

function getIntervalStart(habit: Habit, todayStr: string): string {
  if (habit.period !== "interval" || habit.intervalDays <= 0) return todayStr;
  const created = new Date(habit.createdAt);
  created.setHours(12, 0, 0, 0);
  const today = new Date(todayStr + "T12:00:00");
  const diffDays = Math.floor((today.getTime() - created.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) return formatDate(created);
  const segmentStart = diffDays - (diffDays % habit.intervalDays);
  created.setDate(created.getDate() + segmentStart);
  return formatDate(created);
}

function getPeriodStart(habit: Habit, todayStr: string, weekStartDay: number): string {
  if (habit.period === "weekly") return getWeekStart(todayStr, weekStartDay);
  if (habit.period === "monthly") return getMonthStart(todayStr);
  if (habit.period === "interval") return getIntervalStart(habit, todayStr);
  return todayStr;
}

function isMultiDayMetric(habit: Habit): boolean {
  return (
    (habit.type === "metric" || habit.type === "limiter") &&
    (habit.period === "weekly" || habit.period === "monthly" || habit.period === "interval")
  );
}

function getTotalInRange(logs: HabitLog[], habitId: string, startDate: string): number {
  let total = 0;
  for (const log of logs) {
    if (log.date < startDate) continue;
    total += log.habits?.[habitId]?.value ?? 0;
  }
  return total;
}
