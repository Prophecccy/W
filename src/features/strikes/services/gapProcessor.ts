import { HabitLog } from "../../habits/types";
import { isHabitScheduledToday, getHabitEndDate } from "../../habits/utils/scheduleEngine";
import { addStrike } from "./strikeService";
import { getLogRange } from "../../habits/services/logService";
import { getHabits, archiveExpiredEndpointHabits } from "../../habits/services/habitService";
import { getFreezeState, isDateInFreezeRange, checkAutoFreeze } from "../../freeze/services/freezeService";
import { updateUserDoc, getUserDoc } from "../../auth/services/userService";
import { db, auth, doc, updateDoc } from "../../../shared/config/firebase";
import { getToday, formatDate } from "../../../shared/utils/dateUtils";
import { isTauri } from "../../../shared/utils/tauri";

// ─── Gap Processor ──────────────────────────────────────────────
//
// Scans every day between `lastActiveDate + 1` and `yesterday`.
// For each day, checks if each active habit was scheduled.
// If scheduled but not logged → mark as missed → add strike.
//
// Special rules:
//   • Interval habits: only ONE strike per missed due date (tracked
//     by checking the log, not by lastStrikeDate per habit).
//   • Frozen days are skipped entirely — no penalties accrue.
//   • After processing, updates `user.lastActiveDate = today`.
// ────────────────────────────────────────────────────────────────

export interface GapProcessorResult {
  daysProcessed: number;
  missedCount: number;
  strikesAdded: number;
  frozenDaysSkipped: number;
  autoFreezeTriggered: boolean;
  frozenSince: string | null;
}

let logQueue: string[] = [];
let isFlushing = false;
let pendingHeaderReset = false;

const MAX_GAP_DEBUG_LOG_BYTES = 65_536;

async function flushLogQueue() {
  if (isFlushing || (logQueue.length === 0 && !pendingHeaderReset)) return;
  if (
    !import.meta.env.DEV ||
    typeof window === "undefined" ||
    !(window as any).__TAURI_INTERNALS__
  ) {
    // Production & browser mode: never write unencrypted debug logs to AppData
    logQueue = [];
    pendingHeaderReset = false;
    return;
  }
  isFlushing = true;
  try {
    const { writeTextFile, readTextFile, exists, BaseDirectory } = await import("@tauri-apps/plugin-fs");
    let windowLabel = "unknown";
    try {
      windowLabel = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label || "unknown";
    } catch {}
    const logFile = `w_gap_proc_${windowLabel}_debug.log`;
    const shouldReset = pendingHeaderReset;
    pendingHeaderReset = false;
    const toWrite = logQueue.join("\n");
    logQueue = [];

    let currentLogs = "";
    if (!shouldReset) {
      try {
        if (await exists(logFile, { baseDir: BaseDirectory.AppData })) {
          currentLogs = await readTextFile(logFile, { baseDir: BaseDirectory.AppData });
        }
      } catch {}
    }

    let newLogs = shouldReset ? toWrite : `${currentLogs}\n${toWrite}`;
    if (newLogs.length > MAX_GAP_DEBUG_LOG_BYTES) {
      newLogs = newLogs.slice(-MAX_GAP_DEBUG_LOG_BYTES);
    }
    await writeTextFile(logFile, newLogs, { baseDir: BaseDirectory.AppData });
  } catch (e) {
    console.error("Failed to flush log queue:", e);
  } finally {
    isFlushing = false;
    if (logQueue.length > 0 || pendingHeaderReset) {
      flushLogQueue().catch(() => {});
    }
  }
}

function logDebug(message: string) {
  console.log(message);
  const logLine = new Date().toISOString() + " [GAP_PROC]: " + message;
  logQueue.push(logLine);
  flushLogQueue().catch(() => {});
}

let inFlightGapPromise: Promise<GapProcessorResult> = Promise.resolve({
  daysProcessed: 0,
  missedCount: 0,
  strikesAdded: 0,
  frozenDaysSkipped: 0,
  autoFreezeTriggered: false,
  frozenSince: null,
});

/**
 * Main entry point. Call after sign-in, before showing dashboard.
 * Serialized via an in-flight promise guard so overlapping calls never double-penalize.
 *
 * @param lastActiveDate  YYYY-MM-DD — the last date the user was active
 * @param today           YYYY-MM-DD — defaults to getToday()
 */
export function processGap(
  lastActiveDate: string,
  today: string = getToday()
): Promise<GapProcessorResult> {
  const run = () => processGapImpl(lastActiveDate, today);
  const next = inFlightGapPromise.then(run, run);
  inFlightGapPromise = next.catch(() => ({
    daysProcessed: 0,
    missedCount: 0,
    strikesAdded: 0,
    frozenDaysSkipped: 0,
    autoFreezeTriggered: false,
    frozenSince: null,
  }));
  return next;
}

async function processGapImpl(
  lastActiveDate: string,
  today: string = getToday()
): Promise<GapProcessorResult> {
  pendingHeaderReset = true;
  logQueue = [`--- NEW RUN: ${new Date().toISOString()} ---`];
  flushLogQueue().catch(() => {});

  logDebug(`processGap entry. lastActiveDate: ${lastActiveDate}, today: ${today}`);
  const result: GapProcessorResult = {
    daysProcessed: 0,
    missedCount: 0,
    strikesAdded: 0,
    frozenDaysSkipped: 0,
    autoFreezeTriggered: false,
    frozenSince: null,
  };

  // Guard: if lastActiveDate is falsy, undefined, or invalid — skip processing and set it to today
  if (!lastActiveDate || !/^\d{4}-\d{2}-\d{2}$/.test(lastActiveDate) || isNaN(new Date(lastActiveDate + "T12:00:00").getTime())) {
    logDebug(`Invalid or missing lastActiveDate: ${lastActiveDate} — setting to today and skipping.`);
    await updateLastActiveDate(today);
    return result;
  }

  // If same day or future — nothing to process
  if (lastActiveDate >= today) {
    logDebug("lastActiveDate is today or future, returning early.");
    return result;
  }

  // Defense-in-depth: In non-Tauri browser environments where Google Drive is linked,
  // do not trigger multi-day gaps or auto-freezes if local storage has not verified sync with Drive recently.
  if (typeof window !== "undefined" && !isTauri()) {
    const isDriveLinked = localStorage.getItem("driveLinked") === "true";
    const lastSyncStr = localStorage.getItem("w_gdrive_state_last_sync");
    const lastSyncTime = lastSyncStr ? parseInt(lastSyncStr, 10) : 0;
    if (isDriveLinked && (!lastSyncTime || Date.now() - lastSyncTime > 24 * 3600 * 1000)) {
      logDebug("Drive is linked on Web but last cloud sync is older than 24 hours or missing. Bypassing gap processor to prevent false penalties on stale multi-device cache.");
      return result;
    }
  }

  // 1. Check for auto-freeze (≥ 3 day absence)
  logDebug("Checking auto-freeze...");
  const autoFreezeResult = await checkAutoFreeze(lastActiveDate, today);
  logDebug(`Auto-freeze check done: ${JSON.stringify(autoFreezeResult)}`);
  if (autoFreezeResult.triggered) {
    result.autoFreezeTriggered = true;
    result.frozenSince = autoFreezeResult.frozenSince;
    logDebug("Auto-freeze triggered! Updating lastActiveDate to today and returning.");
    await updateLastActiveDate(today);
    return result;
  }

  // 2. Fetch freeze state (for manual freezes or historical freeze ranges)
  logDebug("Fetching freeze state...");
  const freezeState = await getFreezeState();
  logDebug(`Freeze state fetched: ${JSON.stringify(freezeState)}`);

  // 3. Fetch all active habits
  logDebug("Fetching active habits...");
  const habits = await getHabits();
  logDebug(`Habits fetched. Count: ${habits.length}`);
  if (habits.length === 0) {
    logDebug("No habits found, updating lastActiveDate and returning.");
    await updateLastActiveDate(today);
    return result;
  }

  // Fetch user settings and strike history once
  let weeklyResetDay = 1;
  let dailyResetTime: string | undefined;
  let strikeSystemEnabled = true;
  let cachedUserDoc: Awaited<ReturnType<typeof getUserDoc>> | null = null;
  const u = auth.currentUser;
  if (u) {
    try {
      logDebug(`Fetching user doc settings for uid: ${u.uid}...`);
      cachedUserDoc = await getUserDoc(u.uid);
      logDebug("User doc settings fetched successfully.");
      if (cachedUserDoc?.settings?.weeklyResetDay !== undefined) {
        weeklyResetDay = cachedUserDoc.settings.weeklyResetDay;
      }
      if (cachedUserDoc?.settings?.dailyResetTime !== undefined) {
        dailyResetTime = cachedUserDoc.settings.dailyResetTime;
      }
      if (cachedUserDoc?.settings?.strikeSystemEnabled !== undefined) {
        strikeSystemEnabled = cachedUserDoc.settings.strikeSystemEnabled;
      }
    } catch (e: any) {
      logDebug(`Failed to fetch user doc for settings: ${e?.message || e}`);
    }
  } else {
    logDebug("No auth.currentUser found when checking settings.");
  }

  // 4. Calculate the date range to process: (lastActiveDate + 1) … yesterday
  const startDate = nextDay(lastActiveDate);
  const yesterday = prevDay(today);
  logDebug(`Processing range: ${startDate} to ${yesterday}`);

  if (startDate > yesterday) {
    logDebug("startDate > yesterday, updating lastActiveDate to yesterday.");
    await archiveExpiredEndpointHabits(habits, today);
    await updateLastActiveDate(yesterday);
    return result;
  }

  // Calculate earliest start date for logs if we have active weekly/monthly metric/limiter habits
  let logFetchStartDate = startDate;
  
  const hasWeeklyMetric = habits.some(
    (h) => h.period === "weekly" && (h.type === "metric" || h.type === "limiter" || h.type === "standard")
  );
  const hasMonthlyMetric = habits.some(
    (h) => h.period === "monthly" && (h.type === "metric" || h.type === "limiter" || h.type === "standard")
  );

  if (hasWeeklyMetric) {
    const weeklyStart = getWeekStart(startDate, weeklyResetDay);
    if (weeklyStart < logFetchStartDate) {
      logFetchStartDate = weeklyStart;
    }
  }
  if (hasMonthlyMetric) {
    const monthlyStart = getMonthStart(startDate);
    if (monthlyStart < logFetchStartDate) {
      logFetchStartDate = monthlyStart;
    }
  }

  // 5. Fetch all logs in the query range (batch read — efficient)
  logDebug(`Fetching logs in range: ${logFetchStartDate} to ${yesterday}`);
  const logs = await getLogRange(logFetchStartDate, yesterday);
  logDebug(`Logs fetched. Count: ${logs.length}`);
  const logMap = new Map<string, HabitLog>();
  for (const log of logs) {
    logMap.set(log.date, log);
  }

  // 6. Track existing strikes to prevent duplicate penalties
  const existingStrikeKeys = new Set<string>(); // "habitId:date"
  if (cachedUserDoc) {
    const history = cachedUserDoc.strikes?.history || [];
    for (const h of history) {
      if (h.habitId && h.date) {
        existingStrikeKeys.add(`${h.habitId}:${h.date}`);
      }
    }
  }

  // Track interval habit strike dates to enforce single-strike-per-due-date
  const intervalStrikeTracker = new Set<string>(); // "habitId:date"
  // Dedup period-end streak mutations by habitId:date
  const periodEndStreakTracker = new Set<string>();

  // 6.5 Fetch active and recently completed todos once before the day-by-day loop
  logDebug("Fetching active/completed todos...");
  let activeTodos: any[] = [];
  try {
    const { getTodos, getCompletedTodos } = await import("../../todos/services/todoService");
    logDebug("Imported todoService. Calling getTodos and getCompletedTodos...");
    const [activeList, completedList] = await Promise.all([
      getTodos(),
      getCompletedTodos()
    ]);
    activeTodos = [...activeList, ...completedList];
    logDebug(`Todos fetched. Count: ${activeTodos.length}`);
  } catch (err: any) {
    logDebug(`Failed to fetch todos for gap processor: ${err?.message || err}`);
  }

  // 7. Day-by-day loop
  let currentDate = new Date(startDate + "T12:00:00");
  const endDate = new Date(yesterday + "T12:00:00");
  logDebug(`Starting day-by-day loop from: ${formatDate(currentDate)} to: ${formatDate(endDate)}`);

  while (currentDate <= endDate) {
    const dateStr = formatDate(currentDate);
    result.daysProcessed++;

    // Skip frozen days
    const isFrozen = isDateInFreezeRange(freezeState, dateStr);
    if (isFrozen) {
      result.frozenDaysSkipped++;
    }

    const dayLog = logMap.get(dateStr);

    for (const habit of habits) {
      // Only process habits that existed before this date
      if (habit.createdAt > new Date(dateStr + "T23:59:59").getTime()) {
        continue;
      }

      // Skip dates past an endpoint habit's configured endDate
      const habitEndStr = getHabitEndDate(habit);
      if (habitEndStr && dateStr > habitEndStr) {
        continue;
      }

      // Special evaluation for multi-day metric/limiter and standard anyday habits
      const isMultiDayPeriodEvaluation =
        (habit.period === "weekly" || habit.period === "monthly") &&
        (habit.type === "metric" || habit.type === "limiter" || habit.type === "standard");

      if (isMultiDayPeriodEvaluation) {
        // BUG 9: Multi-Day Period End Penalty Bypassing via a Single Frozen Day
        // Evaluate multi-day habits on their period end date even if that specific day was frozen.
        let isPeriodEnd = false;
        if (habit.period === "weekly") {
          isPeriodEnd = currentDate.getDay() === (weeklyResetDay === 0 ? 6 : weeklyResetDay - 1);
        } else if (habit.period === "monthly") {
          const next = new Date(currentDate);
          next.setDate(next.getDate() + 1);
          isPeriodEnd = next.getMonth() !== currentDate.getMonth();
        }

        if (!isPeriodEnd) {
          continue;
        }

        // Calculate cumulative progress over the period
        const periodStart =
          habit.period === "weekly"
            ? getWeekStart(dateStr, weeklyResetDay)
            : getMonthStart(dateStr);

        // Partial-period guard: skip habits that started after the period began
        const habitStartStr = habit.startDate || formatDate(new Date(habit.createdAt));
        if (habitStartStr > periodStart) {
          continue;
        }

        // Freeze guard: if the entire period was frozen, skip streak mutations and penalties.
        let activeDaysInPeriod = 0;
        let tempDateForFreezeCheck = new Date(periodStart + "T12:00:00");
        const periodEndDForFreezeCheck = new Date(dateStr + "T12:00:00");
        while (tempDateForFreezeCheck <= periodEndDForFreezeCheck) {
          if (!isDateInFreezeRange(freezeState, formatDate(tempDateForFreezeCheck))) {
            activeDaysInPeriod++;
          }
          tempDateForFreezeCheck.setDate(tempDateForFreezeCheck.getDate() + 1);
        }
        if (activeDaysInPeriod === 0) {
          continue;
        }

        let cumulativeValue = 0;
        let tempDate = new Date(periodStart + "T12:00:00");
        const periodEndD = new Date(dateStr + "T12:00:00");
        while (tempDate <= periodEndD) {
          const log = logMap.get(formatDate(tempDate));
          const entry = log?.habits?.[habit.id];
          if (entry) {
            cumulativeValue +=
              habit.type === "standard"
                ? (entry.value && entry.value > 0 ? entry.value : entry.completed ? 1 : 0)
                : (entry.value || 0);
          }
          tempDate.setDate(tempDate.getDate() + 1);
        }

        const targetValue = habit.type === "standard" ? (habit.frequency || 1) : (habit.metric?.targetValue ?? 0);
        const periodEndKey = `${habit.id}:${dateStr}`;
        const activeUser = auth.currentUser;

        if (habit.type === "limiter") {
          if (cumulativeValue <= targetValue) {
            if (activeUser && !periodEndStreakTracker.has(periodEndKey) && habit.lastCompletedDate !== dateStr) {
              periodEndStreakTracker.add(periodEndKey);
              const habitRef = doc(db, "users", activeUser.uid, "habits", habit.id);
              const currentStreak = (habit.currentStreak || 0) + 1;
              const longestStreak = Math.max(habit.longestStreak || 0, currentStreak);
              await updateDoc(habitRef, {
                currentStreak,
                longestStreak,
                lastCompletedDate: dateStr,
              });
              habit.currentStreak = currentStreak;
              habit.longestStreak = longestStreak;
              habit.lastCompletedDate = dateStr;
            }
            continue;
          }
          // Limiter exceeded: reset streak (deduped by date) before strike check
          if (activeUser && !periodEndStreakTracker.has(periodEndKey)) {
            periodEndStreakTracker.add(periodEndKey);
            const habitRef = doc(db, "users", activeUser.uid, "habits", habit.id);
            await updateDoc(habitRef, { currentStreak: 0 });
            habit.currentStreak = 0;
          }
        } else {
          if (cumulativeValue >= targetValue) continue;
          // Standard/Metric missed: reset streak (deduped by date) before strike check
          if (activeUser && !periodEndStreakTracker.has(periodEndKey)) {
            periodEndStreakTracker.add(periodEndKey);
            const habitRef = doc(db, "users", activeUser.uid, "habits", habit.id);
            await updateDoc(habitRef, { currentStreak: 0 });
            habit.currentStreak = 0;
          }
        }
      } else {
        // Standard non-multi-day habit evaluation (daily, interval, standard weekly/monthly)
        // Skip entirely if this specific day is frozen
        if (isFrozen) {
          continue;
        }

        // Was this habit scheduled on this day?
        if (!isHabitScheduledToday(habit, dateStr, weeklyResetDay)) {
          continue;
        }

        // For daily/interval/specific_days limiters: update streak based on success/failure
        if (habit.type === "limiter" && (habit.period === "daily" || habit.period === "interval" || habit.period === "specific_days")) {
          const logEntry = dayLog?.habits?.[habit.id];
          const hasExceeded = logEntry ? logEntry.value > logEntry.target : false;
          const u = auth.currentUser;
          if (u) {
            const habitRef = doc(db, "users", u.uid, "habits", habit.id);
            if (!hasExceeded) {
              if (habit.lastCompletedDate !== dateStr) {
                const currentStreak = (habit.currentStreak || 0) + 1;
                const longestStreak = Math.max(habit.longestStreak || 0, currentStreak);
                await updateDoc(habitRef, {
                  currentStreak,
                  longestStreak,
                  lastCompletedDate: dateStr,
                });
                habit.currentStreak = currentStreak;
                habit.longestStreak = longestStreak;
                habit.lastCompletedDate = dateStr;
              }
            } else {
              const updates: Record<string, any> = { currentStreak: 0 };
              if (habit.period === "interval") {
                updates.lastCompletedDate = dateStr;
                habit.lastCompletedDate = dateStr;
              }
              await updateDoc(habitRef, updates);
              habit.currentStreak = 0;
            }
          }
        }

        // Was it completed in the log?
        const logEntry = dayLog?.habits?.[habit.id];
        if (!logEntry && habit.type === "limiter") {
          continue;
        }
        if (logEntry && logEntry.completed) {
          continue;
        }

        // For daily metric/limiter: check if value meets target
        if (logEntry && habit.metric) {
          if (habit.type === "limiter") {
            // Limiter: strike only if EXCEEDED the limit
            if (logEntry.value <= logEntry.target) continue;
          } else {
            // Metric: strike only if value didn't reach target
            if (logEntry.value >= logEntry.target) continue;
          }
        }
      }

      // Strike deduplication guard: never accrue duplicate strikes for the same habit on the same day
      const strikeKey = `${habit.id}:${dateStr}`;
      if (existingStrikeKeys.has(strikeKey)) {
        logDebug(`Strike already recorded for ${habit.title} on ${dateStr}, skipping duplicate.`);
        continue;
      }
      existingStrikeKeys.add(strikeKey);

      // Interval strike guard: one strike per due date per habit
      if (habit.period === "interval") {
        if (intervalStrikeTracker.has(strikeKey)) continue;
        intervalStrikeTracker.add(strikeKey);
      }

      // ── MISSED / LIMITER EXCEEDED: add a strike ──
      result.missedCount++;
      if (strikeSystemEnabled) {
        try {
          // BUG 7: Pass "limiter_exceeded" reason for limiter habits so they can be undone
          const strikeReason = habit.type === "limiter" ? "limiter_exceeded" : "missed";
          const strikeResult = await addStrike(habit.id, habit.title, strikeReason, dateStr);
          if (strikeResult.added) {
            result.strikesAdded++;
          }
        } catch {
          // If strikes are already at max (locked out) or offline, do not increment strikesAdded
        }
      }

      // Reset streak for missed standard/metric habits (daily, weekly, monthly, interval)
      if (habit.type !== "limiter") {
        const u = auth.currentUser;
        if (u) {
          const habitRef = doc(db, "users", u.uid, "habits", habit.id);
          const updates: Record<string, any> = { currentStreak: 0 };
          if (habit.period === "interval") {
            updates.lastCompletedDate = dateStr;
            habit.lastCompletedDate = dateStr;
          }
          await updateDoc(habitRef, updates);
          habit.currentStreak = 0;
        }
      }
    }

    // Process todo deadlines chronologically for this day (skip if this specific day is frozen)
    if (!isFrozen && activeTodos.length > 0) {
      try {
        const { checkDeadlinesDetailed } = await import("../../todos/services/deadlineChecker");
        const { strikesAdded: todoStrikes, updatedTodos } = await checkDeadlinesDetailed(
          activeTodos,
          dailyResetTime,
          dateStr
        );
        activeTodos = updatedTodos;
        result.strikesAdded += todoStrikes;
      } catch (err) {
        console.error(`Failed to process todo deadlines for ${dateStr} in gapProcessor:`, err);
      }
    }

    currentDate.setDate(currentDate.getDate() + 1);
  }

  // 9. Auto-archive expired endpoint habits after evaluating up through yesterday, then update lastActiveDate
  await archiveExpiredEndpointHabits(habits, today);
  await updateLastActiveDate(yesterday);

  return result;
}

// ─── Helpers ────────────────────────────────────────────────────

async function updateLastActiveDate(today: string): Promise<void> {
  logDebug(`updateLastActiveDate: entry. today: ${today}`);
  const u = auth.currentUser;
  if (!u) {
    logDebug("updateLastActiveDate: no currentUser, returning.");
    return;
  }
  logDebug(`updateLastActiveDate: calling updateUserDoc for ${u.uid}...`);
  try {
    await updateUserDoc(u.uid, { lastActiveDate: today } as any);
    logDebug("updateLastActiveDate: updateUserDoc resolved successfully.");
  } catch (err: any) {
    logDebug(`updateLastActiveDate: updateUserDoc threw: ${err?.message || err}`);
    throw err;
  }
}

function nextDay(dateStr: string): string {
  const d = new Date(dateStr + "T12:00:00");
  d.setDate(d.getDate() + 1);
  return formatDate(d);
}

function prevDay(dateStr: string): string {
  const d = new Date(dateStr + "T12:00:00");
  d.setDate(d.getDate() - 1);
  return formatDate(d);
}

function getWeekStart(dateStr: string, weekStartDay: number): string {
  const d = new Date(dateStr + "T12:00:00");
  if (isNaN(d.getTime())) {
    console.warn("[getWeekStart] Invalid dateStr:", dateStr, "— returning dateStr as-is.");
    return dateStr;
  }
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
