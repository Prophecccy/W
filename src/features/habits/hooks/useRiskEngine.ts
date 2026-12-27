// ─────────────────────────────────────────────────────────────────
// useRiskEngine — Polling hook for Predictive Strike Risk
//
// Runs every 5 minutes, iterates over all active uncompleted habits,
// calculates risk scores via heuristicEngine, and fires native
// OS notifications when a habit crosses the 85% threshold.
// ─────────────────────────────────────────────────────────────────

import { useState, useEffect, useCallback, useRef } from "react";
import { Habit, HabitLog } from "../types";
import { calculateRisk, RiskResult } from "../utils/heuristicEngine";
import { getLogRange } from "../services/logService";
import { isHabitScheduledToday } from "../utils/scheduleEngine";
import { getToday, subtractDays } from "../../../shared/utils/dateUtils";
import { sendNotification } from "../../../shared/services/notificationService";
import { useUserStore } from "../../../shared/stores/userStore";
import { getRandomNudge } from "../utils/riskDialogue";

// ─── Constants ────────────────────────────────────────────────────
const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const NOTIFICATION_THRESHOLD = 85;       // fire native nudge at 85%
const LOOKBACK_DAYS = 30;               // historical window

export interface RiskScoreMap {
  [habitId: string]: number; // habitId → 0–100 score
}

// ─── Persistence Helpers ──────────────────────────────────────────
const WARNING_KEY_PREFIX = "w_risk_warnings_";
const getWarningKey = (resetTime?: string) => `${WARNING_KEY_PREFIX}${getToday(undefined, resetTime)}`;

const pruneOldWarningKeys = (activeKey: string) => {
  try {
    const staleKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(WARNING_KEY_PREFIX) && k !== activeKey) {
        staleKeys.push(k);
      }
    }
    for (const k of staleKeys) {
      localStorage.removeItem(k);
    }
  } catch {}
};

const readWarnedIds = (resetTime?: string): string[] => {
  try {
    const raw = localStorage.getItem(getWarningKey(resetTime));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const hasWarned = (habitId: string, resetTime?: string) => {
  return readWarnedIds(resetTime).includes(habitId);
};

const markWarned = (habitId: string, resetTime?: string) => {
  const key = getWarningKey(resetTime);
  pruneOldWarningKeys(key);
  const warnedIds = readWarnedIds(resetTime);
  if (!warnedIds.includes(habitId)) {
    warnedIds.push(habitId);
    try {
      localStorage.setItem(key, JSON.stringify(warnedIds));
    } catch {}
  }
};

/**
 * Polls every 5 minutes, calculates risk scores for all uncompleted
 * habits scheduled today, and fires native notifications at threshold.
 *
 * @param habits    Full habit list (from HabitsPage state)
 * @param todayLog  Current day's log (from HabitsPage state)
 * @returns riskScores — Record<habitId, number> updated every cycle
 */
export function useRiskEngine(
  habits: Habit[],
  todayLog: HabitLog | null
): RiskScoreMap {
  const { userDoc } = useUserStore();
  const [riskScores, setRiskScores] = useState<RiskScoreMap>({});
  const historicalLogsRef = useRef<HabitLog[]>([]);
  const lastQueryTimeRef = useRef<number>(0);
  const habitsRef = useRef<Habit[]>(habits);
  const todayLogRef = useRef<HabitLog | null>(todayLog);
  const userDocRef = useRef(userDoc);
  const mountedRef = useRef(true);

  habitsRef.current = habits;
  todayLogRef.current = todayLog;
  userDocRef.current = userDoc;

  // ─── Core calculation cycle ─────────────────────────────────────
  const runCycle = useCallback(async (isCancelled?: () => boolean) => {
    const currentUserDoc = userDocRef.current;
    const currentHabits = habitsRef.current;
    const currentTodayLog = todayLogRef.current;
    if (!currentUserDoc || currentHabits.length === 0) return;

    const resetTime = currentUserDoc.settings.dailyResetTime || "04:00";
    const today = getToday(undefined, resetTime);
    const yesterday = subtractDays(today, 1);
    const weeklyResetDay = currentUserDoc.settings.weeklyResetDay ?? 1;

    // 1. Filter to uncompleted, scheduled, active habits (exclude limiters)
    const activeHabitIds = currentHabits
      .filter((h) => h.isActive && !h.isArchived)
      .map((h) => h.id);

    const uncompleted = currentHabits.filter((h) => {
      if (!h.isActive) return false;
      if (h.type === "limiter") return false;
      if (!isHabitScheduledToday(h, today, weeklyResetDay)) return false;
      const logEntry = currentTodayLog?.habits?.[h.id];
      return !logEntry?.completed;
    });

    if (uncompleted.length === 0) {
      if (mountedRef.current && !isCancelled?.()) {
        setRiskScores({});
      }
      return;
    }

    // 2. Fetch historical logs through yesterday (throttled: once per 15s, timestamp updated only on success)
    const nowTime = Date.now();
    const needsFetch = nowTime - lastQueryTimeRef.current >= 15000 || historicalLogsRef.current.length === 0;

    let historicalLogs = historicalLogsRef.current;
    if (needsFetch) {
      try {
        const startDate = subtractDays(today, LOOKBACK_DAYS);
        const fetched = await getLogRange(startDate, yesterday);
        if (!mountedRef.current || isCancelled?.()) return;
        historicalLogs = fetched;
        historicalLogsRef.current = fetched;
        lastQueryTimeRef.current = nowTime;
      } catch (err) {
        console.warn("[RiskEngine] Failed to fetch historical logs:", err);
      }
    }

    if (!mountedRef.current || isCancelled?.()) return;

    // 3. Calculate scores
    const now = new Date();
    const newScores: RiskScoreMap = {};

    for (const habit of uncompleted) {
      const result: RiskResult = calculateRisk(
        habit,
        historicalLogs,
        resetTime,
        uncompleted.length,
        weeklyResetDay,
        now,
        activeHabitIds,
        currentHabits
      );

      newScores[habit.id] = result.score;

      // 4. Fire notification if enabled, threshold crossed, and not yet warned
      const canNotify =
        Boolean(currentUserDoc.settings.notifications) &&
        currentUserDoc.settings.predictiveWarnings !== false &&
        currentUserDoc.settings.strikeSystemEnabled !== false;

      if (
        canNotify &&
        result.score >= NOTIFICATION_THRESHOLD &&
        !hasWarned(habit.id, resetTime)
      ) {
        markWarned(habit.id, resetTime);

        // Evaluate scenario (guard against malformed resetTime)
        const parts = resetTime.split(":");
        const parsedH = Number(parts[0]);
        const parsedM = Number(parts[1]);
        const rh = parts.length === 2 && Number.isFinite(parsedH) && parsedH >= 0 && parsedH <= 23 ? parsedH : 4;
        const rm = parts.length === 2 && Number.isFinite(parsedM) && parsedM >= 0 && parsedM <= 59 ? parsedM : 0;
        const resetDate = new Date(now);
        resetDate.setHours(rh, rm, 0, 0);
        if (now > resetDate) resetDate.setDate(resetDate.getDate() + 1);
        const hoursToReset = (resetDate.getTime() - now.getTime()) / (1000 * 60 * 60);

        const isLate = hoursToReset <= 3;
        const isHighLoad = uncompleted.length > 4;

        let scenario: "lateTime" | "highLoad" | "generalRisk" = "generalRisk";
        if (isLate) scenario = "lateTime";
        else if (isHighLoad) scenario = "highLoad";

        const nudge = getRandomNudge(scenario, habit.title);
        sendNotification("[ W: STRIKE RISK ]", nudge).catch(() => {}); // non-critical
      }
    }

    if (mountedRef.current && !isCancelled?.()) {
      setRiskScores(newScores);
    }
  }, []);

  // Re-evaluate when dependencies change
  useEffect(() => {
    let cancelled = false;
    runCycle(() => cancelled).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [habits, todayLog, userDoc, runCycle]);

  // Stable polling interval decoupled from state churn
  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    const interval = setInterval(() => {
      runCycle(() => cancelled).catch(() => {});
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      mountedRef.current = false;
      clearInterval(interval);
    };
  }, [runCycle]);

  return riskScores;
}
