import { useState, useEffect, useCallback, useMemo } from 'react';
import { db, collection, query, where, onSnapshot, doc, getDoc, getDocs, orderBy } from '../../../shared/config/firebase';
import { useAuthContext } from '../../auth/context';
import { Habit, HabitLog } from '../../habits/types';
import { User } from '../../../shared/types';
import { getToday, getWeekStart, getPeriodStart, isMultiDayMetric, getTotalInRange, subtractDays } from '../../../shared/utils/dateUtils';
import { completeHabit as completeHabitLog, uncompleteHabit as uncompleteHabitLog } from '../../habits/services/logService';
import { isHabitScheduledToday, isHabitResting, isHabitWithinActiveWindow } from '../../habits/utils/scheduleEngine';
import { isTauri } from '../../../shared/utils/tauri';
import { calculateGlobalStreak } from '../../habits/utils/streakEngine';

export interface WidgetData {
  habits: Habit[];
  today: string;
  todayLog: HabitLog | null;
  periodLogs: HabitLog[];
  userDoc: User | null;
  loading: boolean;
  scheduledHabits: Habit[];
  completedCount: number;
  totalScheduled: number;
  globalStreak: number;
  weeklyCompletions: number;
  scheduledLimiters: Habit[];
  completeHabit: (habitId: string, increment?: number) => Promise<void>;
  undoHabit: (habitId: string) => Promise<void>;
  hideHabit: (habitId: string) => void;
  restoreHiddenHabits: () => void;
  hiddenHabitIds: string[];
}

export function useWidgetData(): WidgetData {
  const { user } = useAuthContext();
  const [habits, setHabits] = useState<Habit[]>([]);
  const [todayLog, setTodayLog] = useState<HabitLog | null>(null);
  const [streakLogs, setStreakLogs] = useState<HabitLog[]>([]);
  const [userDoc, setUserDoc] = useState<User | null>(null);
  
  const [userLoading, setUserLoading] = useState(true);
  const [habitsLoading, setHabitsLoading] = useState(true);
  const [logLoading, setLogLoading] = useState(true);
  const [periodLoading, setPeriodLoading] = useState(true);

  const [today, setToday] = useState(() => {
    const cachedTime = typeof localStorage !== 'undefined' ? localStorage.getItem("w_daily_reset_time") || "04:00" : "04:00";
    return getToday(undefined, cachedTime);
  });

  // Active Multi-Channel Sync & Fast Reconciliation Loop
  useEffect(() => {
    if (!user) return;
    const currentUid = user.uid;
    let active = true;
    let unsubTauriEvents: (() => void)[] = [];

    // 1. Direct local reconciliation function (does NOT tear down onSnapshot listeners)
    const reconcileLocalState = async () => {
      try {
        const [logSnap, habitsSnap] = await Promise.all([
          getDoc(doc(db, 'users', currentUid, 'logs', today)),
          getDocs(query(collection(db, 'users', currentUid, 'habits'), where('isActive', '==', true))),
        ]);
        if (!active) return;

        if (logSnap.exists()) {
          const freshLog = { date: today, uid: currentUid, ...logSnap.data() } as HabitLog;
          setTodayLog((prev) => {
            const prevStr = JSON.stringify(prev?.habits || {});
            const freshStr = JSON.stringify(freshLog.habits || {});
            if (prevStr !== freshStr) {
              return freshLog;
            }
            return prev;
          });
        } else {
          setTodayLog(null);
        }

        const freshHabits = habitsSnap.docs
          .map((d: any) => ({ id: d.id, ...d.data() } as Habit))
          .sort((a: Habit, b: Habit) => a.order - b.order)
          .filter((h: Habit) => isHabitWithinActiveWindow(h, today));
        setHabits((prev) => {
          const prevKey = JSON.stringify(prev.map((h) => [h.id, h.title, h.period, h.frequency, h.daysOfWeek, h.intervalDays, h.startDate, h.duration?.endDate, h.lastCompletedDate, h.order, h.type, h.metric?.targetValue, h.color, h.icon]));
          const nextKey = JSON.stringify(freshHabits.map((h) => [h.id, h.title, h.period, h.frequency, h.daysOfWeek, h.intervalDays, h.startDate, h.duration?.endDate, h.lastCompletedDate, h.order, h.type, h.metric?.targetValue, h.color, h.icon]));
          return prevKey !== nextKey ? freshHabits : prev;
        });
      } catch (err) {
        console.error("Widget local reconciliation error:", err);
      }
    };

    // 2. DOM CustomEvent listener for intra-window or dispatched sync
    const handleSyncEvent = () => {
      reconcileLocalState();
    };

    if (typeof window !== "undefined") {
      window.addEventListener("w:data-synced", handleSyncEvent);
    }

    // 3. Setup cross-window Tauri IPC listeners (targeted reconciliation only)
    async function setupTauriListeners() {
      if (!isTauri()) return;
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (!active) return;

        const unHabit = await listen("widget-habit-updated", () => {
          reconcileLocalState();
        });

        const unDataSynced = await listen("w_data_synced", () => {
          reconcileLocalState();
        });

        const unLocalWrite = await listen<{ path?: string }>("w_localdb_write", (event) => {
          const p = event.payload?.path;
          const userRoot = `users/${currentUid}`;
          const logsColPath = `users/${currentUid}/logs`;
          const todayLogPath = `users/${currentUid}/logs/${today}`;
          const habitsColPath = `users/${currentUid}/habits`;
          if (
            !p ||
            p === userRoot ||
            p === logsColPath ||
            p === todayLogPath ||
            p === habitsColPath ||
            p.startsWith(`${habitsColPath}/`)
          ) {
            reconcileLocalState();
          }
        });

        if (active) {
          unsubTauriEvents = [unHabit, unDataSynced, unLocalWrite];
        } else {
          unHabit();
          unDataSynced();
          unLocalWrite();
        }
      } catch (err) {
        console.error("Failed to setup widget Tauri listeners:", err);
      }
    }

    setupTauriListeners();

    // 4. Background heartbeat: Reconcile with IndexedDB every 2.5 seconds (zero network overhead, paused when hidden)
    const reconciliationInterval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      reconcileLocalState();
    }, 2500);

    const handleVisibilityReconcile = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        reconcileLocalState();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityReconcile);
    }

    return () => {
      active = false;
      clearInterval(reconciliationInterval);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityReconcile);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("w:data-synced", handleSyncEvent);
      }
      unsubTauriEvents.forEach((unsub) => unsub());
    };
  }, [user, today]);

  // Update today state when userDoc loads or dailyResetTime changes, and poll for midnight/reset rollover
  useEffect(() => {
    const dailyResetTime = userDoc?.settings?.dailyResetTime;
    setToday(getToday(undefined, dailyResetTime));

    const interval = setInterval(() => {
      const freshToday = getToday(undefined, dailyResetTime);
      setToday((prev) => {
        if (prev !== freshToday) {
          console.log(`[Widget Date Rollover] Rolled over from ${prev} to ${freshToday}`);
          return freshToday;
        }
        return prev;
      });
    }, 10000);

    return () => clearInterval(interval);
  }, [userDoc?.settings?.dailyResetTime]);

  // Listen to habits
  useEffect(() => {
    if (!user) {
      setHabits([]);
      setHabitsLoading(false);
      return;
    }

    const habitsRef = collection(db, 'users', user.uid, 'habits');
    const q = query(habitsRef, where('isActive', '==', true));

    const unsub = onSnapshot(q, (snap) => {
      const data = snap.docs.map((d: any) => ({ id: d.id, ...d.data() } as Habit));
      data.sort((a: any, b: any) => a.order - b.order);
      const activeData = data.filter((h: any) => isHabitWithinActiveWindow(h, today));
      setHabits(activeData);
      setHabitsLoading(false);
    }, (err) => {
      console.error("Habits listener error:", err);
      setHabitsLoading(false);
    });

    return unsub;
  }, [user, today]);

  // Listen to today's log
  useEffect(() => {
    if (!user) {
      setTodayLog(null);
      setLogLoading(false);
      return;
    }

    const logRef = doc(db, 'users', user.uid, 'logs', today);
    const unsub = onSnapshot(logRef, (snap) => {
      if (snap.exists()) {
        setTodayLog({ date: today, uid: user.uid, ...snap.data() } as HabitLog);
      } else {
        setTodayLog(null);
      }
      setLogLoading(false);
    }, (err) => {
      console.error("Log listener error:", err);
      setLogLoading(false);
    });

    return unsub;
  }, [user, today]);

  const periodMinStart = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    let minStart = getWeekStart(today, weeklyResetDay);
    for (const h of habits) {
      const start = getPeriodStart(h, today, weeklyResetDay);
      if (start < minStart) minStart = start;
    }
    return minStart;
  }, [habits, today, userDoc?.settings?.weeklyResetDay]);

  // Dedicated history window covering both period progress and global streak (fixes Monday 1-day truncation)
  const historyWindowStart = useMemo(() => {
    const streakStart = subtractDays(today, 365);
    return periodMinStart < streakStart ? periodMinStart : streakStart;
  }, [today, periodMinStart]);

  useEffect(() => {
    if (!user) {
      setStreakLogs([]);
      setPeriodLoading(false);
      return;
    }

    const logsRef = collection(db, 'users', user.uid, 'logs');
    const q = query(
      logsRef,
      where('date', '>=', historyWindowStart),
      where('date', '<=', today),
      orderBy('date', 'asc')
    );

    const unsub = onSnapshot(q, (snap) => {
      const data = snap.docs.map((d: any) => d.data() as HabitLog);
      setStreakLogs(data);
      setPeriodLoading(false);
    }, (err) => {
      console.error("Period/streak logs listener error:", err);
      setPeriodLoading(false);
    });

    return unsub;
  }, [user, today, historyWindowStart]);

  const periodLogs = useMemo(
    () => streakLogs.filter((l) => l.date >= periodMinStart),
    [streakLogs, periodMinStart]
  );

  // Listen to user doc (strikes, freeze, wallpapers)
  useEffect(() => {
    if (!user) {
      setUserDoc(null);
      setUserLoading(false);
      return;
    }

    const userRef = doc(db, 'users', user.uid);
    const unsub = onSnapshot(userRef, (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        setUserDoc({ uid: snap.id, ...data } as User);
        if (typeof window !== "undefined" && data?.settings?.dailyResetTime) {
          localStorage.setItem("w_daily_reset_time", data.settings.dailyResetTime);
        }
      } else {
        setUserDoc(null);
      }
      setUserLoading(false);
    }, (err) => {
      console.error("User doc listener error:", err);
      setUserLoading(false);
    });

    return unsub;
  }, [user]);

  const [hiddenHabitIds, setHiddenHabitIds] = useState<string[]>(() => {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem(`w_widget_hidden_habits_${today}`);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  // Re-read hidden habits on date change
  useEffect(() => {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(`w_widget_hidden_habits_${today}`);
      setHiddenHabitIds(raw ? JSON.parse(raw) : []);
    } catch {
      setHiddenHabitIds([]);
    }
  }, [today]);

  const hideHabit = useCallback((habitId: string) => {
    setHiddenHabitIds((prev) => {
      if (prev.includes(habitId)) return prev;
      const next = [...prev, habitId];
      try {
        localStorage.setItem(`w_widget_hidden_habits_${today}`, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, [today]);

  const restoreHiddenHabits = useCallback(() => {
    setHiddenHabitIds([]);
    try {
      localStorage.removeItem(`w_widget_hidden_habits_${today}`);
    } catch {}
  }, [today]);

  // Compute derived data
  const loading = userLoading || habitsLoading || logLoading || periodLoading;
  
  const scheduledHabits = habits.filter(h => {
    if (hiddenHabitIds.includes(h.id)) return false;
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    if (!isHabitScheduledToday(h, today, weeklyResetDay)) return false;
    if (isHabitResting(h, userDoc?.settings?.dailyResetTime)) return false;
    if (h.type === 'limiter') return false;

    // For multi-day metric habits (weekly, monthly, interval with metric target):
    // If period target was already reached on a prior day and no interaction occurred today,
    // omit from today's scheduled protocols.
    if (isMultiDayMetric(h) && h.metric) {
      const target = h.metric.targetValue;
      const start = getPeriodStart(h, today, weeklyResetDay);
      const total = getTotalInRange(periodLogs, h.id, start);
      const periodCompleted = target > 0 && total >= target;
      const entry = todayLog?.habits?.[h.id];
      const interactedToday = (entry?.completions?.length ?? 0) > 0 || (entry?.value ?? 0) > 0;
      if (periodCompleted && !interactedToday) {
        return false;
      }
    }

    return true;
  });

  const scheduledLimiters = habits.filter(h => {
    if (hiddenHabitIds.includes(h.id)) return false;
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    return isHabitScheduledToday(h, today, weeklyResetDay) && 
      !isHabitResting(h, userDoc?.settings?.dailyResetTime) &&
      h.type === 'limiter';
  });

  const completedCount = scheduledHabits.filter(h => {
    const entry = todayLog?.habits?.[h.id];
    if (isMultiDayMetric(h)) {
      return (entry?.completions?.length ?? 0) > 0 || (entry?.value ?? 0) > 0;
    }
    return entry?.completed === true;
  }).length;

  const totalScheduled = scheduledHabits.length;

  // Global streak (uses full dedicated streak history window)
  const globalStreak = calculateGlobalStreak(habits, streakLogs, userDoc?.settings?.weeklyResetDay ?? 1, userDoc?.settings?.dailyResetTime);

  const weeklyCompletions = periodLogs.reduce((acc, log) => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    const currentWeekStart = getWeekStart(today, weeklyResetDay);
    if (log.date < currentWeekStart) return acc;

    const completionsInLog = Object.entries(log.habits || {})
      .filter(([habitId, entry]) => {
        const h = habits.find(x => x.id === habitId);
        if (h) return entry.completed && h.type !== 'limiter';
        return entry.completed; // Standard/metric completions are true; limiters are never true
      })
      .length;
    return acc + completionsInLog;
  }, 0);

  const completeHabit = useCallback(async (habitId: string, increment = 1) => {
    if (!user) return;
    if (userDoc?.freeze?.active) {
      console.warn("Widget is frozen. Habit completion is disabled.");
      return;
    }
    const strikeSystemEnabled = userDoc?.settings?.strikeSystemEnabled ?? true;
    if (strikeSystemEnabled && (userDoc?.strikes?.current ?? 0) >= 5) {
      console.warn("Widget is locked. Habit completion is suspended.");
      return;
    }
    try {
      await completeHabitLog(habitId, increment, undefined, "", userDoc?.settings?.dailyResetTime);
      if (isTauri()) {
        const { emit } = await import('@tauri-apps/api/event');
        await emit('widget-habit-updated', { habitId, action: 'complete' });
      }
    } catch (e) {
      console.error('Widget: Failed to complete habit', e);
      window.dispatchEvent(new CustomEvent('w:toast', { detail: '[ FAILED TO LOG HABIT ]' }));
    }
  }, [user, userDoc]);

  const undoHabit = useCallback(async (habitId: string) => {
    if (!user) return;
    if (userDoc?.freeze?.active) {
      console.warn("Widget is frozen. Habit undo is disabled.");
      return;
    }
    const strikeSystemEnabled = userDoc?.settings?.strikeSystemEnabled ?? true;
    if (strikeSystemEnabled && (userDoc?.strikes?.current ?? 0) >= 5) {
      console.warn("Widget is locked. Habit undo is suspended.");
      return;
    }
    try {
      await uncompleteHabitLog(habitId, userDoc?.settings?.dailyResetTime);
      if (isTauri()) {
        const { emit } = await import('@tauri-apps/api/event');
        await emit('widget-habit-updated', { habitId, action: 'undo' });
      }
    } catch (e) {
      console.error('Widget: Failed to undo habit', e);
      window.dispatchEvent(new CustomEvent('w:toast', { detail: '[ FAILED TO UNDO HABIT ]' }));
    }
  }, [user, userDoc]);

  return {
    habits,
    today,
    todayLog,
    periodLogs,
    userDoc,
    loading,
    scheduledHabits,
    completedCount,
    totalScheduled,
    globalStreak,
    weeklyCompletions,
    scheduledLimiters,
    completeHabit,
    undoHabit,
    hideHabit,
    restoreHiddenHabits,
    hiddenHabitIds,
  };
}
