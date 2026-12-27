import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, Shield, ListTodo, Snowflake } from 'lucide-react';
import { HabitCard } from '../../habits/components/HabitCard/HabitCard';
import { TodoCard } from '../../todos/components/TodoCard/TodoCard';
import { DailyNote } from '../../habits/components/DailyNote/DailyNote';
import { Habit, HabitLog, HabitGroup } from '../../habits/types';
import { Todo } from '../../todos/types';
import { getHabits, deleteHabit, archiveExpiredEndpointHabits } from '../../habits/services/habitService';
import { getGroups } from '../../habits/services/groupService';
import { getTodayLog, getLogRange, completeHabit, uncompleteHabit } from '../../habits/services/logService';
import { getLocalNote } from '../../logs/services/localLogService';
import { getTodos, completeTodo, completeNumberedTodoFull, incrementNumberedTodo, deleteTodo, toggleSubTodo } from '../../todos/services/todoService';
import { applySubTodoToggle, canCompleteParentTodo } from '../../todos/utils/subtodoUtils';
import { isHabitScheduledToday, isHabitResting, isHabitWithinActiveWindow } from '../../habits/utils/scheduleEngine';
import { HabitDetail } from '../../habits/components/HabitDetail/HabitDetail';
import { useLogicalToday } from '../../../shared/hooks/useLogicalToday';
import { useScrollMemory } from '../../../shared/hooks/useScrollMemory';
import { SkeletonCard } from '../../../shared/components/Skeleton/Skeleton';
import { EmptyState } from '../../../shared/components/EmptyState/EmptyState';
import { OdometerNumber } from '../../../shared/components/OdometerNumber/OdometerNumber';
import { useToast } from '../../../shared/components/Toast/Toast';
import { ELASTIC_PILL_TRANSITION } from '../../../shared/constants/motion';
import { User } from '../../../shared/types';
import { SleepTube } from './SleepTube';
import { isTauri, confirmDialog } from '../../../shared/utils/tauri';
import { playMechanicalClick } from '../../../shared/services/tactileAudioService';
import { useDeviceContext } from '../../../shared/hooks/useDeviceContext';
import { MobileDashboard } from '../../../mobile/views/MobileDashboard';
import './DashboardPage.css';

interface DashboardOutlet {
  userDoc: User;
  gapResult: any;
}

export function DashboardPage() {
  const { userDoc, gapResult } = useOutletContext<DashboardOutlet>();
  const { isMobile } = useDeviceContext();

  // If operating on mobile or narrow touch viewport, render dedicated MobileDashboard
  if (isMobile) {
    return <MobileDashboard userDoc={userDoc} gapResult={gapResult} />;
  }

  return <DesktopDashboard userDoc={userDoc} />;
}

function DesktopDashboard({ userDoc }: { userDoc: User }) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [log, setLog] = useState<HabitLog | null>(null);
  const [periodLogs, setPeriodLogs] = useState<HabitLog[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [groups, setGroups] = useState<HabitGroup[]>([]);
  const [selectedHabitId, setSelectedHabitId] = useState<string | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [mobileTab, setMobileTab] = useState<'all' | 'habits' | 'limiters' | 'todos'>('all');
  const scrollMem = useScrollMemory<HTMLDivElement>('dashboard-desktop');

  const today = useLogicalToday(userDoc?.settings?.dailyResetTime);

  useEffect(() => {
    let active = true;
    let unsubPromise: Promise<(() => void)[]> | null = null;

    const handleDataSynced = () => {
      console.log('Dashboard: Received w:data-synced event, refreshing state...');
      setRefreshTrigger(prev => prev + 1);
    };

    if (typeof window !== "undefined") {
      window.addEventListener("w:data-synced", handleDataSynced);
    }

    async function setupListeners() {
      if (!isTauri()) return [];
      try {
        const { listen } = await import('@tauri-apps/api/event');
        if (!active) return [];
        
        const unHabit = await listen('widget-habit-updated', (event) => {
          console.log('Dashboard: Received widget-habit-updated event', event);
          setRefreshTrigger(prev => prev + 1);
        });
        const unTodo = await listen('widget-todo-updated', (event) => {
          console.log('Dashboard: Received widget-todo-updated event', event);
          setRefreshTrigger(prev => prev + 1);
        });

        const unSynced = await listen("w_data_synced", () => {
          console.log("Dashboard: Received w_data_synced event");
          if (active) setRefreshTrigger(prev => prev + 1);
        });
        const unLocalDb = await listen("w_localdb_write", () => {
          console.log("Dashboard: Received w_localdb_write event");
          if (active) setRefreshTrigger(prev => prev + 1);
        });

        return [unHabit, unTodo, unSynced, unLocalDb];
      } catch (e) {
        console.error('Failed to setup listeners', e);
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
    setLog(prev => (prev && prev.date !== today ? null : prev));
    async function loadData() {
      try {
        const [fetchedHabits, fetchedLog, fetchedTodos, fetchedGroups, localNote] = await Promise.all([
          getHabits(),
          getTodayLog(userDoc?.settings?.dailyResetTime),
          getTodos(),
          getGroups(),
          getLocalNote(today).catch((err) => {
            console.warn("[DashboardPage] Failed to load local note:", err);
            return "";
          })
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
        const scheduled = activeHabits.filter(h => isHabitScheduledToday(h, today, weeklyResetDay));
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
        console.error("Unified Dashboard Load Error", e);
      } finally {
        if (active) setLoading(false);
      }
    }
    loadData();
    return () => {
      active = false;
    };
  }, [today, userDoc?.settings?.weeklyResetDay, userDoc?.settings?.dailyResetTime, refreshTrigger]);

  useEffect(() => {
    const handleSaved = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (customEvent.detail && customEvent.detail.date === today) {
        setLog(prev => prev ? { ...prev, notes: customEvent.detail.notes } : prev);
      }
    };
    window.addEventListener("w:note-saved", handleSaved);
    return () => window.removeEventListener("w:note-saved", handleSaved);
  }, [today]);

  // Derived state for Habits
  const scheduledHabits = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    const filtered = habits.filter(h => {
      if (isHabitResting(h, userDoc?.settings?.dailyResetTime)) return false;

      if (isMultiDayMetric(h) && h.metric) {
        const target = h.metric.targetValue;
        const start = getPeriodStart(h, today, weeklyResetDay);
        const total = getTotalInRange(periodLogs, h.id, start);
        if (target > 0 && total >= target) return false;
      }

      const isComplete = !!log?.habits?.[h.id]?.completed;
      if (isComplete) return false;
      return isHabitScheduledToday(h, today, weeklyResetDay) && h.type !== 'limiter';
    });

    return filtered.sort((a, b) => {
      const aEntry = log?.habits?.[a.id];
      const bEntry = log?.habits?.[b.id];
      const aDoneToday = (aEntry?.completions?.length ?? 0) > 0 || (aEntry?.value ?? 0) > 0;
      const bDoneToday = (bEntry?.completions?.length ?? 0) > 0 || (bEntry?.value ?? 0) > 0;
      return Number(aDoneToday) - Number(bDoneToday);
    });
  }, [habits, log, today, periodLogs, userDoc?.settings?.weeklyResetDay]);

  // Derived state for Limiters
  const scheduledLimiters = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    return habits.filter(h => {
      if (h.type !== 'limiter') return false;
      if (isHabitResting(h, userDoc?.settings?.dailyResetTime)) return false;
      return isHabitScheduledToday(h, today, weeklyResetDay);
    }).sort((a, b) => {
      const aEntry = log?.habits?.[a.id];
      const bEntry = log?.habits?.[b.id];
      const aDoneToday = (aEntry?.completions?.length ?? 0) > 0 || (aEntry?.value ?? 0) > 0;
      const bDoneToday = (bEntry?.completions?.length ?? 0) > 0 || (bEntry?.value ?? 0) > 0;
      return Number(aDoneToday) - Number(bDoneToday);
    });
  }, [habits, log, today, userDoc?.settings?.weeklyResetDay]);

  // Derived state for Todos (Current Active Todos)
  const currentTodos = useMemo(() => {
    return todos.filter(t => {
      const isFuture = t.future && t.future > today;
      const isExpiredAndDisappeared = t.postDeadlineAction === "disappear" && t.deadline && t.deadline < today;
      return !isFuture && !isExpiredAndDisappeared;
    });
  }, [todos, today]);

  // Derived metrics for Mobile Telemetry Cluster
  const totalScheduledHabits = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    return habits.filter(h => {
      if (isHabitResting(h, userDoc?.settings?.dailyResetTime)) return false;
      return isHabitScheduledToday(h, today, weeklyResetDay) && h.type !== 'limiter';
    }).length;
  }, [habits, today, userDoc?.settings?.weeklyResetDay, userDoc?.settings?.dailyResetTime]);

  const completedHabitsCount = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    return habits.filter(h => {
      if (isHabitResting(h, userDoc?.settings?.dailyResetTime)) return false;
      if (!isHabitScheduledToday(h, today, weeklyResetDay) || h.type === 'limiter') return false;
      if (isMultiDayMetric(h) && h.metric) {
        const target = h.metric.targetValue;
        const start = getPeriodStart(h, today, weeklyResetDay);
        const total = getTotalInRange(periodLogs, h.id, start);
        return target > 0 && total >= target;
      }
      return !!log?.habits?.[h.id]?.completed;
    }).length;
  }, [habits, log, today, periodLogs, userDoc?.settings?.weeklyResetDay, userDoc?.settings?.dailyResetTime]);

  const progressPercentage = totalScheduledHabits > 0 
    ? Math.round((completedHabitsCount / totalScheduledHabits) * 100) 
    : 0;

  // Actions for Habits
  const handleHabitComplete = async (habitId: string) => {
    if (userDoc?.freeze?.active) {
      window.dispatchEvent(new CustomEvent("w:toast", { detail: "[ APP IS FROZEN ]" }));
      return;
    }
    const originalLog = log ? JSON.parse(JSON.stringify(log)) : null;
    const originalPeriodLogs = periodLogs ? JSON.parse(JSON.stringify(periodLogs)) : [];
    try {
      const habit = habits.find(h => h.id === habitId);
      const target = habit?.metric?.targetValue ?? 1;
      setLog(prev => {
        const currentLog = prev || { date: today, uid: userDoc?.uid || '', habits: {} };
        const existing = currentLog.habits?.[habitId];
        const existingValue = existing?.value ?? 0;
        const newValue = existingValue + 1;
        const isCompleted =
          habit?.type === "metric"
            ? newValue >= target
            : habit?.type === "limiter"
              ? false
              : true;
              
        const updatedHabitEntry = {
          completed: isCompleted,
          value: newValue,
          target,
          completions: [...(existing?.completions ?? []), { timestamp: Date.now(), value: 1 }],
              updatedAt: Date.now(),
        };

        setPeriodLogs(prevPeriod => {
          const index = prevPeriod.findIndex(l => l.date === today);
          if (index !== -1) {
            const updated = [...prevPeriod];
            updated[index] = {
              ...updated[index],
              habits: {
                ...updated[index].habits,
                [habitId]: updatedHabitEntry
              }
            };
            return updated;
          } else {
            const newLogEntry: HabitLog = {
              date: today,
              uid: userDoc?.uid || '',
              habits: { [habitId]: updatedHabitEntry }
            };
            return [...prevPeriod, newLogEntry];
          }
        });

        return {
          ...currentLog,
          habits: {
            ...currentLog.habits,
            [habitId]: updatedHabitEntry
          }
        };
      });
      await completeHabit(habitId, 1, target, "", userDoc?.settings?.dailyResetTime);
      // Notify other windows (HabitsPage, widget) about the change
      if (isTauri()) {
        import('@tauri-apps/api/event').then(({ emit }) => {
          emit('widget-habit-updated', { habitId, action: 'complete', source: 'dashboard' }).catch(() => {});
        });
      }
    } catch (e) {
      console.error(e);
      if (originalLog) {
        setLog(originalLog);
      }
      setPeriodLogs(originalPeriodLogs);
      window.dispatchEvent(new CustomEvent("w:toast", { detail: "[ LOG COMPILATION FAILED ]" }));
    }
  };

  const handleHabitUndo = async (habitId: string) => {
    if (userDoc?.freeze?.active) {
      window.dispatchEvent(new CustomEvent("w:toast", { detail: "[ APP IS FROZEN ]" }));
      return;
    }
    const originalLog = log ? JSON.parse(JSON.stringify(log)) : null;
    const originalPeriodLogs = periodLogs ? JSON.parse(JSON.stringify(periodLogs)) : [];
    try {
      const existing = log?.habits?.[habitId];
      if (!existing || !existing.completions?.length) {
        if (log) {
          const newHabits = { ...log.habits };
          delete newHabits[habitId];
          setLog({ ...log, habits: newHabits });
        }
        setPeriodLogs(prevPeriod => {
          const index = prevPeriod.findIndex(l => l.date === today);
          if (index === -1) return prevPeriod;
          const updated = [...prevPeriod];
          const logHabits = { ...updated[index].habits };
          delete logHabits[habitId];
          updated[index] = { ...updated[index], habits: logHabits };
          return updated;
        });
      } else {
        const newCompletions = existing.completions.slice(0, -1);
        const lastValue = existing.completions[existing.completions.length - 1].value;
        const newValue = Math.max(0, (existing.value ?? 0) - lastValue);
        const habit = habits.find(h => h.id === habitId);
        const isCompleted = habit?.type === "metric"
          ? newValue >= (existing.target ?? 1)
          : habit?.type === "limiter"
            ? false
            : newCompletions.length > 0;
        const updatedHabitEntry = { ...existing, completions: newCompletions, value: newValue, completed: isCompleted, updatedAt: Date.now() };
        if (log) {
          setLog({ ...log, habits: { ...log.habits, [habitId]: updatedHabitEntry } });
        }
        setPeriodLogs(prevPeriod => {
          const index = prevPeriod.findIndex(l => l.date === today);
          if (index === -1) return prevPeriod;
          const updated = [...prevPeriod];
          updated[index] = {
            ...updated[index],
            habits: {
              ...updated[index].habits,
              [habitId]: updatedHabitEntry
            }
          };
          return updated;
        });
      }
      await uncompleteHabit(habitId, userDoc?.settings?.dailyResetTime);
      // Notify other windows (HabitsPage, widget) about the change
      if (isTauri()) {
        import('@tauri-apps/api/event').then(({ emit }) => {
          emit('widget-habit-updated', { habitId, action: 'undo', source: 'dashboard' }).catch(() => {});
        });
      }
    } catch (e) {
      console.error(e);
      if (originalLog) {
        setLog(originalLog);
      }
      setPeriodLogs(originalPeriodLogs);
      window.dispatchEvent(new CustomEvent("w:toast", { detail: "[ LOG COMPILATION FAILED ]" }));
    }
  };

  // Actions for Todos
  const handleTodoComplete = async (todoId: string, updatedTodo?: Todo) => {
    try {
      const completedTodo = updatedTodo || todos.find(t => t.id === todoId);
      if (completedTodo) {
        if (!canCompleteParentTodo(completedTodo)) {
          return;
        }
        setTodos(prev => prev.filter(t => t.id !== todoId));
        if (completedTodo.type === "numbered") {
           await completeNumberedTodoFull(todoId, completedTodo);
        } else {
           await completeTodo(todoId);
        }
      }
    } catch (e) {
      console.error(e);
      setRefreshTrigger(prev => prev + 1); // trigger reload to revert optimistic UI
    }
  };

  const handleToggleSubTodo = async (todoId: string, subtodoId: string) => {
    const todo = todos.find(t => t.id === todoId);
    if (!todo) return;

    const prevSubtodos = todo.subtodos || [];
    const preview = applySubTodoToggle(todo, subtodoId);
    if (!preview.ok) return;

    if (preview.shouldCompleteParent) {
      setTodos(prev => prev.filter(t => t.id !== todoId));
    } else {
      setTodos(prev =>
        prev.map(t =>
          t.id === todoId
            ? { ...t, subtodos: preview.subtodos, updatedAt: Date.now() }
            : t
        )
      );
    }

    try {
      const res = await toggleSubTodo(todoId, subtodoId);
      if (!res.ok) {
        showToast("[ SUB-TODO UPDATE FAILED — REVERTED ]");
        setRefreshTrigger(prev => prev + 1);
      } else if (preview.shouldCompleteParent) {
        showToast(`[ TODO COMPLETED ] - ${todo.title}`, {
          actionLabel: "UNDO",
          onAction: async () => {
            try {
              const { updateTodo } = await import('../../todos/services/todoService');
              await updateTodo(todoId, {
                status: "active",
                completedAt: null,
                subtodos: prevSubtodos,
              });
              setRefreshTrigger(prev => prev + 1);
            } catch {
              showToast("[ UNDO FAILED — RETRY ]");
              setRefreshTrigger(prev => prev + 1);
            }
          },
        });
      }
    } catch (e) {
      console.error("Failed to toggle sub-todo:", e);
      showToast("[ SUB-TODO UPDATE FAILED — REVERTED ]");
      setRefreshTrigger(prev => prev + 1);
    }
  };

  const handleTodoClick = async (todoId: string) => {
    const todo = todos.find(t => t.id === todoId);
    if (!todo) return;

    if (todo.type === "numbered" && todo.numbered) {
       try {
          const newCurrent = todo.numbered.current + 1;
          const updatedTodo: Todo = {
            ...todo,
            numbered: { ...todo.numbered, current: newCurrent }
          };
          if (newCurrent >= todo.numbered.target) {
            handleTodoComplete(todoId, updatedTodo);
          } else {
            setTodos(prev => prev.map(t => 
              t.id === todoId ? updatedTodo : t
            ));
            await incrementNumberedTodo(todoId, updatedTodo);
          }
       } catch (e) {
          console.error(e);
          setRefreshTrigger(prev => prev + 1); // trigger reload to revert optimistic UI
       }
    }
  };

  const handleDelete = async (todoId: string) => {
    try {
      setTodos(prev => prev.filter(t => t.id !== todoId));
      await deleteTodo(todoId);
    } catch (e) {
      console.error(e);
      window.dispatchEvent(new CustomEvent("w:toast", { detail: "[ DELETE FAILED — RETRY ]" }));
      setRefreshTrigger(prev => prev + 1); // trigger reload to revert optimistic UI
    }
  };

  if (loading) {
    return (
      <div className="dashboard-page dashboard-loading" role="status" aria-busy="true" aria-label="Loading dashboard">
        <div className="dashboard-loading__grid">
          <SkeletonCard rows={4} height={240} />
          <SkeletonCard rows={3} height={180} />
          <SkeletonCard rows={3} height={180} />
        </div>
        <SkeletonCard rows={2} height={110} />
      </div>
    );
  }

  const isDefaultCycle = !userDoc?.settings?.wakeUpTime || !userDoc?.settings?.bedTime || (userDoc?.settings?.wakeUpTime === "07:00" && userDoc?.settings?.bedTime === "23:00");
  const isAppFrozen = !!userDoc?.freeze?.active;

  const mobileTabs: Array<{ id: 'all' | 'habits' | 'limiters' | 'todos'; label: string }> = [
    { id: 'all', label: 'ALL' },
    { id: 'habits', label: `HABITS (${scheduledHabits.length})` },
    ...(scheduledLimiters.length > 0
      ? [{ id: 'limiters' as const, label: `LIMITERS (${scheduledLimiters.length})` }]
      : []),
    { id: 'todos', label: `TODOS (${currentTodos.length})` },
  ];

  return (
    <div className="dashboard-page" ref={scrollMem.ref}>
      <div className="dashboard-page__content">
        {isDefaultCycle && (
          <button
            type="button"
            className="calibration-banner"
            onClick={() => navigate('/settings')}
          >
            <div className="calibration-banner__copy">
              <span className="t-label calibration-banner__title">[ CALIBRATION REQUIRED ]</span>
              <span className="t-meta calibration-banner__desc">
                Your wake/sleep cycle is using default values. Select to calibrate your Waking Fuel gauge in Settings.
              </span>
            </div>
            <span className="t-meta calibration-banner__cta">CONFIGURE &rarr;</span>
          </button>
        )}

        {isAppFrozen && (
          <div className="dashboard-frozen-hint t-meta" role="status">
            <Snowflake size={12} aria-hidden="true" />
            <span>[ FROZEN ] Habit completion is paused — tap any card for read-only details.</span>
          </div>
        )}

        <div className="dashboard-mobile-tabs scroll-fade-x" role="tablist" aria-label="Dashboard sections">
          {mobileTabs.map((tab) => {
            const active = mobileTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`dashboard-mobile-tab ${active ? 'dashboard-mobile-tab--active' : ''}`}
                onClick={() => {
                  scrollMem.save();
                  playMechanicalClick();
                  setMobileTab(tab.id);
                  scrollMem.restore();
                }}
              >
                {active && (
                  <motion.span
                    layoutId="dash-mobile-tabs"
                    className="dashboard-mobile-tab__pill"
                    transition={ELASTIC_PILL_TRANSITION}
                  />
                )}
                <span className="dashboard-mobile-tab__label">[ {tab.label} ]</span>
              </button>
            );
          })}
        </div>
        <div className="dashboard-grid">
          
          {/* COLUMN 1: SLEEP TUBE */}
          <SleepTube settings={userDoc?.settings} />

          {/* MOBILE TELEMETRY CLUSTER (GHOST ELEVATION) */}
          <div className="dashboard-mobile-stats">
            <div className="dashboard-mobile-stats__cell">
              <span className="dashboard-mobile-stats__label t-label">COMPLETED</span>
              <span className="dashboard-mobile-stats__value t-data">
                <OdometerNumber value={completedHabitsCount} />
              </span>
            </div>

            <div className="dashboard-mobile-stats__divider" />

            <div className="dashboard-mobile-stats__cell">
              <span className="dashboard-mobile-stats__label t-label">TOTAL</span>
              <span className="dashboard-mobile-stats__value t-data">
                <OdometerNumber value={totalScheduledHabits} />
              </span>
            </div>

            <div className="dashboard-mobile-stats__divider" />

            <div className="dashboard-mobile-stats__cell">
              <span className="dashboard-mobile-stats__label t-label">PROGRESS</span>
              <span className="dashboard-mobile-stats__value t-data">
                <OdometerNumber value={progressPercentage} suffix="%" />
              </span>
            </div>
          </div>

          {/* COLUMN 2: HABITS */}
          <div className={`dashboard-column ${mobileTab !== 'all' && mobileTab !== 'habits' ? 'dashboard-column--mobile-hidden' : ''}`}>
            <div className="dashboard-column__header">
              <h2 className="t-label" title="[ TODAY'S HABITS ]">[ TODAY'S HABITS ]</h2>
              <button 
                type="button"
                className="t-meta dashboard-column__add"
                onClick={() => {
                  navigate("/habits");
                  setTimeout(() => window.dispatchEvent(new CustomEvent("w:open-habit-form")), 50);
                }}
              >
                + ADD
              </button>
            </div>
            
            {scheduledHabits.length === 0 ? (
              <EmptyState
                icon={<CheckCircle2 size={20} strokeWidth={1.6} />}
                title="ALL ASSIGNED HABITS COMPLETED"
                description="You are clear for today. Add another protocol or review your full schedule."
                actionLabel="[ + NEW HABIT ]"
                onAction={() => {
                  navigate("/habits");
                  setTimeout(() => window.dispatchEvent(new CustomEvent("w:open-habit-form")), 50);
                }}
              />
            ) : (
              <div className="dashboard-list">
                <AnimatePresence mode="popLayout" initial={false}>
                  {scheduledHabits.map(h => (
                    <HabitCard 
                      key={h.id} 
                      habit={h} 
                      isCompletedToday={false} 
                      doneToday={(() => {
                        const entry = log?.habits?.[h.id];
                        const interactedToday = (entry?.completions?.length ?? 0) > 0 || (entry?.value ?? 0) > 0;
                        if (h.type === 'limiter') {
                          return interactedToday;
                        }
                        if (!isMultiDayMetric(h) || !h.metric) return false;
                        const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
                        const start = getPeriodStart(h, today, weeklyResetDay);
                        const total = getTotalInRange(periodLogs, h.id, start);
                        const periodCompleted = h.metric.targetValue > 0 ? total >= h.metric.targetValue : false;
                        return interactedToday && !periodCompleted;
                      })()}
                      onComplete={() => handleHabitComplete(h.id)} 
                      onUndo={() => handleHabitUndo(h.id)}
                      onClick={() => setSelectedHabitId(h.id)}
                      currentValue={isMultiDayMetric(h) ? getTotalInRange(periodLogs, h.id, getPeriodStart(h, today, userDoc?.settings?.weeklyResetDay ?? 1)) : (log?.habits?.[h.id]?.value || 0)}
                      disabled={isAppFrozen}
                    />
                  ))}
                </AnimatePresence>
              </div>
            )}
          </div>

          {/* COLUMN 2.5: LIMITERS */}
          <div className={`dashboard-column ${mobileTab !== 'all' && mobileTab !== 'limiters' ? 'dashboard-column--mobile-hidden' : ''}`}>
            <div className="dashboard-column__header">
              <h2 className="t-label" title="[ LIMITERS ]" style={{ color: "var(--strike-red)" }}>[ LIMITERS ]</h2>
              <button 
                type="button"
                className="t-meta dashboard-column__add"
                onClick={() => {
                  navigate("/habits");
                  setTimeout(() => window.dispatchEvent(new CustomEvent("w:open-habit-form")), 50);
                }}
              >
                + ADD
              </button>
            </div>

            {scheduledLimiters.length === 0 ? (
              <EmptyState
                icon={<Shield size={20} strokeWidth={1.6} />}
                title="NO ACTIVE LIMITERS"
                description="Track habits you want to cap or reduce with automated strike limits."
                actionLabel="[ + ADD LIMITER ]"
                onAction={() => {
                  navigate("/habits");
                  setTimeout(() => window.dispatchEvent(new CustomEvent("w:open-habit-form")), 50);
                }}
              />
            ) : (
              <div className="dashboard-list">
                <AnimatePresence mode="popLayout" initial={false}>
                  {scheduledLimiters.map(h => (
                    <HabitCard 
                      key={h.id} 
                      habit={h} 
                      isCompletedToday={false} 
                      doneToday={(() => {
                        const entry = log?.habits?.[h.id];
                        return (entry?.completions?.length ?? 0) > 0 || (entry?.value ?? 0) > 0;
                      })()}
                      onComplete={() => handleHabitComplete(h.id)} 
                      onUndo={() => handleHabitUndo(h.id)}
                      onClick={() => setSelectedHabitId(h.id)}
                      currentValue={isMultiDayMetric(h) ? getTotalInRange(periodLogs, h.id, getPeriodStart(h, today, userDoc?.settings?.weeklyResetDay ?? 1)) : (log?.habits?.[h.id]?.value || 0)}
                      disabled={isAppFrozen}
                    />
                  ))}
                </AnimatePresence>
              </div>
            )}
          </div>

          {/* COLUMN 3: TODOS */}
          <div className={`dashboard-column ${mobileTab !== 'all' && mobileTab !== 'todos' ? 'dashboard-column--mobile-hidden' : ''}`}>
            <div className="dashboard-column__header">
              <h2 className="t-label" title="[ ACTIVE TODOS ]">[ ACTIVE TODOS ]</h2>
              <button 
                type="button"
                className="t-meta dashboard-column__add"
                onClick={() => {
                  navigate("/todos");
                  setTimeout(() => window.dispatchEvent(new CustomEvent("w:open-todo-form")), 50);
                }}
              >
                + ADD
              </button>
            </div>

            {currentTodos.length === 0 ? (
              <EmptyState
                icon={<ListTodo size={20} strokeWidth={1.6} />}
                title="NO ACTIVE TODOS"
                description="Capture a one-off task or multi-step goal to keep your queue focused."
                actionLabel="[ + NEW TODO ]"
                onAction={() => {
                  navigate("/todos");
                  setTimeout(() => window.dispatchEvent(new CustomEvent("w:open-todo-form")), 50);
                }}
              />
            ) : (
              <div className="dashboard-list">
                <AnimatePresence initial={false}>
                  {currentTodos.map(todo => (
                    <TodoCard 
                      key={todo.id} 
                      todo={todo} 
                      dailyResetTime={userDoc?.settings?.dailyResetTime}
                      onComplete={() => handleTodoComplete(todo.id)}
                      onClick={() => handleTodoClick(todo.id)}
                      onToggleSubTodo={(subtodoId) => handleToggleSubTodo(todo.id, subtodoId)}
                      onDelete={() => handleDelete(todo.id)}
                    />
                  ))}
                </AnimatePresence>
              </div>
            )}
          </div>

        </div>
      </div>

      <div className="dashboard-page__footer">
        <DailyNote
          key={today}
          initialNote={log?.date === today ? (log.notes || '') : ''}
          dailyResetTime={userDoc?.settings?.dailyResetTime}
          date={today}
        />
      </div>

      <AnimatePresence>
        {selectedHabitId && habits.find(h => h.id === selectedHabitId) && (
          <HabitDetail
            habit={habits.find(h => h.id === selectedHabitId)!}
            onClose={() => setSelectedHabitId(null)}
            userResetTime={userDoc?.settings?.dailyResetTime}
            groups={groups}
            onGroupCreated={(newG) => setGroups(prev => [...prev, newG])}
            onUpdate={(updated) => {
              if (updated.isArchived) {
                setHabits(prev => prev.filter(h => h.id !== updated.id));
              } else {
                setHabits(prev => prev.map(h => h.id === updated.id ? updated : h));
              }
              setRefreshTrigger(prev => prev + 1);
            }}
            onDeleteRequest={async (habit) => {
              const confirmed = await confirmDialog("PERMANENTLY PURGE HABIT?");
              if (confirmed) {
                try {
                  await deleteHabit(habit.id);
                  setHabits(prev => prev.filter(h => h.id !== habit.id));
                  setSelectedHabitId(null);
                  setRefreshTrigger(prev => prev + 1);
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

function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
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
  return (habit.type === "metric" || habit.type === "limiter") && (habit.period === "weekly" || habit.period === "monthly" || habit.period === "interval");
}

function getTotalInRange(logs: HabitLog[], habitId: string, startDate: string): number {
  let total = 0;
  for (const log of logs) {
    if (log.date < startDate) continue;
    total += log.habits?.[habitId]?.value ?? 0;
  }
  return total;
}
