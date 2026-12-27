import { getLogRange } from "../../habits/services/logService";
import { Habit, HabitLog } from "../../habits/types";
import {
  DayActivity,
  HabitAnalytics,
  MonthlySummary,
  WeeklySummary,
} from "../types";
import {
  isHabitScheduledToday,
  getHabitEndDate,
  getHabitStartDate,
} from "../../habits/utils/scheduleEngine";

import { getToday, formatDate, addDays } from "../../../shared/utils/dateUtils";

function getWeekStartLocal(dateStr: string, weekStartDay: number = 1): string {
  const d = new Date(dateStr + "T12:00:00");
  if (isNaN(d.getTime())) return dateStr;
  let safety = 0;
  while (d.getDay() !== weekStartDay && safety < 10) {
    d.setDate(d.getDate() - 1);
    safety++;
  }
  return formatDate(d);
}

function isLimiterViolated(
  habit: Habit,
  entry: HabitLog["habits"][string] | undefined,
): boolean {
  if (!entry) return false;
  const target = entry.target ?? habit.metric?.targetValue ?? 0;
  return (entry.value ?? 0) > target;
}

function isStandardEntryCompleted(entry: HabitLog["habits"][string] | undefined): boolean {
  return Boolean(entry && (entry.completed || (entry.completions?.length ?? 0) > 0));
}

function isEntryCountedInPeriod(
  habit: Habit,
  entry: HabitLog["habits"][string] | undefined,
): boolean {
  if (!entry) return false;
  if (habit.type === "limiter") return !isLimiterViolated(habit, entry);
  if (habit.period === "weekly" || habit.period === "monthly" || habit.period === "interval") {
    return Boolean(entry.completed || (entry.completions?.length ?? 0) > 0 || (entry.value ?? 0) > 0);
  }
  return Boolean(entry.completed);
}

/**
 * Evaluates whether a habit was historically scheduled on `dateStr` using period rules
 * and log history instead of the mutable `lastCompletedDate` snapshot.
 */
function isHabitScheduledOnDate(
  habit: Habit,
  dateStr: string,
  weeklyResetDay: number = 1,
  logMap?: Record<string, HabitLog>,
): boolean {
  const statelessHabit: Habit = { ...habit, lastCompletedDate: null };
  if (!isHabitScheduledToday(statelessHabit, dateStr, weeklyResetDay)) {
    return false;
  }
  if (!logMap) return true;

  if (habit.period === "weekly" && habit.type === "standard") {
    const weekStart = getWeekStartLocal(dateStr, weeklyResetDay);
    const freq = Math.max(1, habit.frequency || 1);
    let priorCompletions = 0;
    let cursor = new Date(weekStart + "T12:00:00");
    const targetDate = new Date(dateStr + "T12:00:00");
    while (cursor < targetDate) {
      const cStr = formatDate(cursor);
      const entry = logMap[cStr]?.habits?.[habit.id];
      if (isStandardEntryCompleted(entry)) {
        priorCompletions += 1;
      }
      cursor.setDate(cursor.getDate() + 1);
    }
    if (priorCompletions >= freq) return false;
  } else if (habit.period === "monthly" && habit.type === "standard") {
    const monthStart = `${dateStr.slice(0, 7)}-01`;
    const freq = Math.max(1, habit.frequency || 1);
    let priorCompletions = 0;
    let cursor = new Date(monthStart + "T12:00:00");
    const targetDate = new Date(dateStr + "T12:00:00");
    while (cursor < targetDate) {
      const cStr = formatDate(cursor);
      const entry = logMap[cStr]?.habits?.[habit.id];
      if (isStandardEntryCompleted(entry)) {
        priorCompletions += 1;
      }
      cursor.setDate(cursor.getDate() + 1);
    }
    if (priorCompletions >= freq) return false;
  } else if (habit.period === "interval") {
    const intervalDays = Math.max(1, habit.intervalDays || 1);
    if (intervalDays > 1) {
      for (let offset = 1; offset < intervalDays; offset++) {
        const prevStr = addDays(dateStr, -offset);
        const prevEntry = logMap[prevStr]?.habits?.[habit.id];
        if (prevEntry && (prevEntry.completed || (prevEntry.completions?.length ?? 0) > 0)) {
          return false;
        }
      }
    }
  }

  return true;
}

function getWeeklyPeriodUnits(
  logs: HabitLog[],
  habit: Habit,
  startDateStr: string,
  endDateStr: string,
  weeklyResetDay: number = 1,
  dailyResetTime?: string,
): { scheduled: number; completed: number } {
  const logMap: Record<string, HabitLog> = {};
  for (const log of logs) {
    if (log.date) logMap[log.date] = log;
  }

  const target = habit.type === "standard" ? (habit.frequency || 1) : (habit.metric?.targetValue ?? 1);
  const todayStr = getToday(undefined, dailyResetTime);
  const habitStart = getHabitStartDate(habit);
  const habitEnd = getHabitEndDate(habit);
  const upperCap = habitEnd && habitEnd < todayStr ? habitEnd : todayStr;
  const effectiveStart = startDateStr > habitStart ? startDateStr : habitStart;
  const effectiveEnd = endDateStr < upperCap ? endDateStr : upperCap;

  if (effectiveStart > effectiveEnd) return { scheduled: 0, completed: 0 };

  // Group active days by week key
  const weekMap: Record<string, { completions: number; daysCount: number }> = {};

  let current = new Date(effectiveStart + "T12:00:00");
  const end = new Date(effectiveEnd + "T12:00:00");

  while (current <= end) {
    const dStr = formatDate(current);
    if (dStr > effectiveEnd) break;

    const weekAnchor = getWeekStartLocal(dStr, weeklyResetDay);
    if (!weekMap[weekAnchor]) {
      weekMap[weekAnchor] = { completions: 0, daysCount: 0 };
    }
    weekMap[weekAnchor].daysCount += 1;

    const log = logMap[dStr];
    const entry = log?.habits?.[habit.id];
    if (habit.type === "metric" || habit.type === "limiter") {
      weekMap[weekAnchor].completions += entry?.value ?? 0;
    } else if (isStandardEntryCompleted(entry)) {
      weekMap[weekAnchor].completions += 1;
    }

    current.setDate(current.getDate() + 1);
  }

  let totalScheduledUnits = 0;
  let totalCompletedUnits = 0;

  for (const week of Object.values(weekMap)) {
    if (habit.type === "limiter") {
      const limitCap = habit.metric?.targetValue ?? 0;
      totalScheduledUnits += 1;
      totalCompletedUnits += week.completions <= limitCap ? 1 : 0;
    } else {
      const expected = week.daysCount >= 7 ? target : Math.max(1, Math.round((target * week.daysCount) / 7));
      totalScheduledUnits += expected;
      totalCompletedUnits += Math.min(week.completions, expected);
    }
  }

  return { scheduled: totalScheduledUnits, completed: totalCompletedUnits };
}

function getWeeklyHabitCompletionRate(
  logs: HabitLog[],
  habit: Habit,
  startDateStr: string,
  endDateStr: string,
  weeklyResetDay: number = 1,
  dailyResetTime?: string,
): number {
  const { scheduled, completed } = getWeeklyPeriodUnits(
    logs,
    habit,
    startDateStr,
    endDateStr,
    weeklyResetDay,
    dailyResetTime,
  );
  return scheduled === 0 ? 0 : Math.round((completed / scheduled) * 100);
}

function getMonthlyPeriodUnits(
  logs: HabitLog[],
  habit: Habit,
  startDateStr: string,
  endDateStr: string,
  dailyResetTime?: string,
): { scheduled: number; completed: number } {
  const logMap: Record<string, HabitLog> = {};
  for (const log of logs) {
    if (log.date) logMap[log.date] = log;
  }

  const target = habit.type === "standard" ? (habit.frequency || 1) : (habit.metric?.targetValue ?? 1);
  const todayStr = getToday(undefined, dailyResetTime);
  const habitStart = getHabitStartDate(habit);
  const habitEnd = getHabitEndDate(habit);
  const upperCap = habitEnd && habitEnd < todayStr ? habitEnd : todayStr;
  const effectiveStart = startDateStr > habitStart ? startDateStr : habitStart;
  const effectiveEnd = endDateStr < upperCap ? endDateStr : upperCap;

  if (effectiveStart > effectiveEnd) return { scheduled: 0, completed: 0 };

  const monthMap: Record<string, { completions: number; daysCount: number; daysInMonth: number }> = {};

  let current = new Date(effectiveStart + "T12:00:00");
  const end = new Date(effectiveEnd + "T12:00:00");

  while (current <= end) {
    const dStr = formatDate(current);
    if (dStr > effectiveEnd) break;

    const monthKey = dStr.slice(0, 7);
    if (!monthMap[monthKey]) {
      const daysInMonth = new Date(current.getFullYear(), current.getMonth() + 1, 0).getDate();
      monthMap[monthKey] = { completions: 0, daysCount: 0, daysInMonth };
    }
    monthMap[monthKey].daysCount += 1;

    const entry = logMap[dStr]?.habits?.[habit.id];
    if (habit.type === "metric" || habit.type === "limiter") {
      monthMap[monthKey].completions += entry?.value ?? 0;
    } else if (isStandardEntryCompleted(entry)) {
      monthMap[monthKey].completions += 1;
    }

    current.setDate(current.getDate() + 1);
  }

  let totalScheduledUnits = 0;
  let totalCompletedUnits = 0;

  for (const month of Object.values(monthMap)) {
    if (habit.type === "limiter") {
      const limitCap = habit.metric?.targetValue ?? 0;
      totalScheduledUnits += 1;
      totalCompletedUnits += month.completions <= limitCap ? 1 : 0;
    } else {
      const expected =
        month.daysCount >= month.daysInMonth
          ? target
          : Math.max(1, Math.round((target * month.daysCount) / month.daysInMonth));
      totalScheduledUnits += expected;
      totalCompletedUnits += Math.min(month.completions, expected);
    }
  }

  return { scheduled: totalScheduledUnits, completed: totalCompletedUnits };
}

function getMonthlyHabitCompletionRate(
  logs: HabitLog[],
  habit: Habit,
  startDateStr: string,
  endDateStr: string,
  dailyResetTime?: string,
): number {
  const { scheduled, completed } = getMonthlyPeriodUnits(
    logs,
    habit,
    startDateStr,
    endDateStr,
    dailyResetTime,
  );
  return scheduled === 0 ? 0 : Math.round((completed / scheduled) * 100);
}

export function getIntervalHabitCompletionRate(
  logs: HabitLog[],
  habit: Habit,
  startDateStr: string,
  endDateStr: string,
  dailyResetTime?: string,
): number {
  const logMap: Record<string, HabitLog> = {};
  for (const log of logs) {
    if (log.date) logMap[log.date] = log;
  }

  const habitStart = getHabitStartDate(habit);
  const habitEnd = getHabitEndDate(habit);
  const todayStr = getToday(undefined, dailyResetTime);
  const upperCap = habitEnd && habitEnd < todayStr ? habitEnd : todayStr;

  // Active start is the later of range start and habit activation date
  const effectiveStart = startDateStr > habitStart ? startDateStr : habitStart;
  // Active end is capped at endDate, today, and range end
  const effectiveEnd = endDateStr < upperCap ? endDateStr : upperCap;

  if (effectiveStart > effectiveEnd) return 0;

  const startD = new Date(effectiveStart + "T12:00:00");
  const endD = new Date(effectiveEnd + "T12:00:00");
  const diffTime = endD.getTime() - startD.getTime();
  const elapsedDays = Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1;

  const intervalDays = Math.max(1, habit.intervalDays || 1);
  const expectedCompletions = Math.max(1, Math.round(elapsedDays / intervalDays));

  if (habit.type === "metric") {
    let totalValue = 0;
    const current = new Date(startD);
    while (current <= endD) {
      const dStr = formatDate(current);
      totalValue += logMap[dStr]?.habits?.[habit.id]?.value ?? 0;
      current.setDate(current.getDate() + 1);
    }
    const targetPerInterval = habit.metric?.targetValue ?? 1;
    const expectedTotal = expectedCompletions * targetPerInterval;
    return expectedTotal <= 0 ? 0 : Math.min(100, Math.round((totalValue / expectedTotal) * 100));
  }

  if (habit.type === "limiter") {
    const anchorD = new Date(habitStart + "T12:00:00");
    const limitCap = habit.metric?.targetValue ?? 0;
    const segments: Record<number, number> = {};
    const current = new Date(startD);
    while (current <= endD) {
      const dStr = formatDate(current);
      const dayIdx = Math.round((current.getTime() - anchorD.getTime()) / (1000 * 60 * 60 * 24));
      const segIdx = Math.floor(dayIdx / intervalDays);
      segments[segIdx] = (segments[segIdx] ?? 0) + (logMap[dStr]?.habits?.[habit.id]?.value ?? 0);
      current.setDate(current.getDate() + 1);
    }
    const segValues = Object.values(segments);
    const respected = segValues.filter((v) => v <= limitCap).length;
    return segValues.length === 0 ? 0 : Math.round((respected / segValues.length) * 100);
  }

  let actualCompletions = 0;
  const current = new Date(startD);
  while (current <= endD) {
    const dStr = formatDate(current);
    const log = logMap[dStr];
    const entry = log?.habits?.[habit.id];
    if (isStandardEntryCompleted(entry)) {
      actualCompletions += 1;
    }
    current.setDate(current.getDate() + 1);
  }

  return Math.min(100, Math.round((actualCompletions / expectedCompletions) * 100));
}

export function getCompletionRate(
  logs: HabitLog[],
  habits: Habit[],
  startDateStr: string,
  endDateStr: string,
  habitId?: string,
  weeklyResetDay?: number,
  dailyResetTime?: string,
): number {
  if (habitId) {
    const targetHabit = habits.find((h) => h.id === habitId);
    if (targetHabit?.period === "weekly") {
      return getWeeklyHabitCompletionRate(
        logs,
        targetHabit,
        startDateStr,
        endDateStr,
        weeklyResetDay,
        dailyResetTime,
      );
    }
    if (targetHabit?.period === "monthly") {
      return getMonthlyHabitCompletionRate(
        logs,
        targetHabit,
        startDateStr,
        endDateStr,
        dailyResetTime,
      );
    }
    if (targetHabit?.period === "interval") {
      return getIntervalHabitCompletionRate(
        logs,
        targetHabit,
        startDateStr,
        endDateStr,
        dailyResetTime,
      );
    }
  }

  const logMap: Record<string, HabitLog> = {};
  for (const log of logs) {
    if (log.date) logMap[log.date] = log;
  }

  let scheduled = 0;
  let completed = 0;

  const start = new Date(startDateStr + "T12:00:00");
  const end = new Date(endDateStr + "T12:00:00");
  const todayStr = getToday(undefined, dailyResetTime);

  const nonLimiterHabits = habitId
    ? habits.filter((h) => h.id === habitId)
    : habits.filter((h) => h.type !== "limiter");

  // Evaluate weekly/monthly habits by period buckets in overall rate so they aren't
  // penalized on every uncompleted day prior to meeting their period target.
  const candidateHabits = habitId
    ? nonLimiterHabits
    : nonLimiterHabits.filter((h) => h.period !== "weekly" && h.period !== "monthly");

  if (!habitId) {
    for (const h of nonLimiterHabits) {
      if (h.period === "weekly") {
        const units = getWeeklyPeriodUnits(logs, h, startDateStr, endDateStr, weeklyResetDay, dailyResetTime);
        scheduled += units.scheduled;
        completed += units.completed;
      } else if (h.period === "monthly") {
        const units = getMonthlyPeriodUnits(logs, h, startDateStr, endDateStr, dailyResetTime);
        scheduled += units.scheduled;
        completed += units.completed;
      }
    }
  }

  let current = new Date(start);
  while (current <= end) {
    const dStr = formatDate(current);

    // Stop counting if we pass today
    if (dStr > todayStr) break;

    const scheduledHabits = candidateHabits.filter((h) =>
      isHabitScheduledOnDate(h, dStr, weeklyResetDay, logMap),
    );

    let dayScheduled = scheduledHabits.length;
    let dayCompleted = 0;

    const log = logMap[dStr];
    dayCompleted = scheduledHabits.filter((h) => {
      const entry = log?.habits?.[h.id];
      if (h.type === "limiter") {
        return !isLimiterViolated(h, entry);
      }
      return isEntryCountedInPeriod(h, entry);
    }).length;

    if (dayCompleted > dayScheduled) {
      dayScheduled = dayCompleted;
    }

    scheduled += dayScheduled;
    completed += dayCompleted;

    current.setDate(current.getDate() + 1);
  }

  return scheduled === 0 ? 0 : Math.round((completed / scheduled) * 100);
}

// Helpers
const getDayOfWeek = (dateString: string) => {
  // Use T12:00:00 to avoid timezone shifting the day of week.
  return new Date(dateString + "T12:00:00").getDay();
};

export function getBestWorstDays(
  logs: HabitLog[],
  habits: Habit[],
  weeklyResetDay?: number,
  dailyResetTime?: string,
): {
  best: number | null;
  worst: number | null;
  averages: Record<number, number>;
} {
  const dayStats: Record<number, { scheduled: number; completed: number }> = {};
  for (let i = 0; i < 7; i++) dayStats[i] = { scheduled: 0, completed: 0 };

  const logMap: Record<string, HabitLog> = {};
  let minDate: string | null = null;
  let maxLogDate: string | null = null;
  for (const log of logs) {
    if (!log.date) continue;
    logMap[log.date] = log;
    if (!minDate || log.date < minDate) minDate = log.date;
    if (!maxLogDate || log.date > maxLogDate) maxLogDate = log.date;
  }

  const effectiveHabits =
    habits.length === 1 && habits[0].type === "limiter"
      ? habits
      : habits.filter((h) => h.type !== "limiter");

  if (effectiveHabits.length > 0 && minDate) {
    const todayStr = getToday(undefined, dailyResetTime);
    let maxDate = maxLogDate && maxLogDate > todayStr ? maxLogDate : todayStr;

    const allEnded = effectiveHabits.every((h) => Boolean(getHabitEndDate(h)));
    if (allEnded) {
      const latestEnd = effectiveHabits
        .map((h) => getHabitEndDate(h)!)
        .reduce((a, b) => (a > b ? a : b));
      if (latestEnd < maxDate) {
        maxDate = latestEnd;
      }
    }
    if (maxLogDate && maxLogDate > maxDate) {
      maxDate = maxLogDate;
    }

    const current = new Date(minDate + "T12:00:00");
    const end = new Date(maxDate + "T12:00:00");
    let maxIterations = 3650;

    while (current <= end && maxIterations > 0) {
      const dStr = formatDate(current);
      const day = getDayOfWeek(dStr);
      const scheduledHabits = effectiveHabits.filter((h) =>
        isHabitScheduledOnDate(h, dStr, weeklyResetDay, logMap),
      );
      dayStats[day].scheduled += scheduledHabits.length;

      const log = logMap[dStr];
      for (const h of scheduledHabits) {
        const entry = log?.habits?.[h.id];
        if (h.type === "limiter") {
          if (!isLimiterViolated(h, entry)) {
            dayStats[day].completed += 1;
          }
        } else if (isEntryCountedInPeriod(h, entry)) {
          dayStats[day].completed += 1;
        }
      }

      current.setDate(current.getDate() + 1);
      maxIterations--;
    }
  }

  const averages: Record<number, number> = {};
  let best = -1;
  let worst = -1;
  let highest = -1;
  let lowest = 101;

  for (let i = 0; i < 7; i++) {
    const stats = dayStats[i];
    const rate =
      stats.scheduled === 0 ? 0 : (stats.completed / stats.scheduled) * 100;
    averages[i] = Math.round(rate);

    if (stats.scheduled > 0) {
      if (rate > highest) {
        highest = rate;
        best = i;
      }
      if (rate < lowest) {
        lowest = rate;
        worst = i;
      }
    }
  }

  return {
    best: best !== -1 ? best : null,
    worst: worst !== -1 ? worst : null,
    averages,
  };
}

export function getStreakProximity(habit: Habit): number {
  return Math.max(0, habit.longestStreak - habit.currentStreak);
}

export function getMostConsistent(
  habits: Habit[],
  logs: HabitLog[],
  startDateStr: string,
  endDateStr: string,
  weeklyResetDay?: number,
  dailyResetTime?: string,
): Habit | null {
  let highestRate = -1;
  let mostConsistent: Habit | null = null;

  for (const habit of habits) {
    const rate = getCompletionRate(
      logs,
      habits,
      startDateStr,
      endDateStr,
      habit.id,
      weeklyResetDay,
      dailyResetTime,
    );
    if (rate > highestRate && rate > 0) {
      highestRate = rate;
      mostConsistent = habit;
    }
  }

  return mostConsistent;
}

export function getMostImproved(
  habits: Habit[],
  logs: HabitLog[],
  startDateStr: string,
  endDateStr: string,
  weeklyResetDay?: number,
  dailyResetTime?: string,
): Habit | null {
  const start = new Date(startDateStr + "T12:00:00");
  const end = new Date(endDateStr + "T12:00:00");
  const midMs = start.getTime() + (end.getTime() - start.getTime()) / 2;
  const midDateStr = formatDate(new Date(midMs));

  let highestImprovement = 0;
  let mostImproved: Habit | null = null;

  for (const habit of habits) {
    const rate1 = getCompletionRate(
      logs,
      habits,
      startDateStr,
      midDateStr,
      habit.id,
      weeklyResetDay,
      dailyResetTime,
    );
    const nextOfMidDateStr = addDays(midDateStr, 1);
    const rate2 = getCompletionRate(
      logs,
      habits,
      nextOfMidDateStr,
      endDateStr,
      habit.id,
      weeklyResetDay,
      dailyResetTime,
    );
    const improvement = rate2 - rate1;

    if (improvement > highestImprovement && rate2 > 0) {
      highestImprovement = improvement;
      mostImproved = habit;
    }
  }

  return mostImproved;
}

function processDayActivities(
  logs: HabitLog[],
  habits: Habit[],
  startDate: string,
  endDate: string,
  weeklyResetDay?: number,
  dailyResetTime?: string,
): DayActivity[] {
  const logMap: Record<string, HabitLog> = {};
  for (const log of logs) logMap[log.date] = log;

  const result: DayActivity[] = [];
  const endD = new Date(endDate + "T12:00:00");
  const startD = new Date(startDate + "T12:00:00");
  const todayStr = getToday(undefined, dailyResetTime);

  let maxIterations = 365;

  while (startD <= endD && maxIterations > 0) {
    const dStr = formatDate(startD);

    if (dStr > todayStr) {
      result.push({
        date: dStr,
        totalScheduled: 0,
        totalCompleted: 0,
        completionRate: 0,
      });
      startD.setDate(startD.getDate() + 1);
      maxIterations--;
      continue;
    }

    const scheduledHabits = habits.filter(
      (h) => h.type !== "limiter" && isHabitScheduledOnDate(h, dStr, weeklyResetDay, logMap),
    );
    let scheduled = scheduledHabits.length;
    let completed = 0;

    const log = logMap[dStr];
    if (log) {
      completed = scheduledHabits.filter((h) => isEntryCountedInPeriod(h, log.habits?.[h.id])).length;
    }

    if (completed > scheduled) {
      scheduled = completed;
    }

    result.push({
      date: dStr,
      totalScheduled: scheduled,
      totalCompleted: completed,
      completionRate:
        scheduled === 0 ? 0 : Math.round((completed / scheduled) * 100),
    });

    startD.setDate(startD.getDate() + 1);
    maxIterations--;
  }

  return result;
}

export async function generateWeeklySummary(
  startDate: string,
  endDate: string,
  previousStartDate: string,
  previousEndDate: string,
  habits: Habit[],
  weeklyResetDay?: number,
  dailyResetTime?: string,
): Promise<WeeklySummary> {
  const currentLogs = await getLogRange(startDate, endDate);
  const prevLogs = await getLogRange(previousStartDate, previousEndDate);

  const days = processDayActivities(currentLogs, habits, startDate, endDate, weeklyResetDay, dailyResetTime);
  let bestDay: DayActivity | null = null;
  let worstDay: DayActivity | null = null;

  if (days.length > 0) {
    let max = -1;
    let min = 101;
    for (const day of days) {
      if (day.totalScheduled > 0) {
        if (day.completionRate > max) {
          max = day.completionRate;
          bestDay = day;
        }
        if (day.completionRate < min) {
          min = day.completionRate;
          worstDay = day;
        }
      }
    }
  }

  return {
    startDate,
    endDate,
    completionRate: getCompletionRate(
      currentLogs,
      habits,
      startDate,
      endDate,
      undefined,
      weeklyResetDay,
      dailyResetTime,
    ),
    previousWeekCompletionRate: getCompletionRate(
      prevLogs,
      habits,
      previousStartDate,
      previousEndDate,
      undefined,
      weeklyResetDay,
      dailyResetTime,
    ),
    days,
    bestDay,
    worstDay,
  };
}

export async function generateMonthlySummary(
  startDate: string,
  endDate: string,
  previousStartDate: string,
  previousEndDate: string,
  habits: Habit[],
  weeklyResetDay?: number,
  dailyResetTime?: string,
): Promise<MonthlySummary> {
  const currentLogs = await getLogRange(startDate, endDate);
  const prevLogs = await getLogRange(previousStartDate, previousEndDate);

  return {
    month: startDate.substring(0, 7), // YYYY-MM
    completionRate: getCompletionRate(
      currentLogs,
      habits,
      startDate,
      endDate,
      undefined,
      weeklyResetDay,
      dailyResetTime,
    ),
    previousMonthCompletionRate: getCompletionRate(
      prevLogs,
      habits,
      previousStartDate,
      previousEndDate,
      undefined,
      weeklyResetDay,
      dailyResetTime,
    ),
    days: processDayActivities(currentLogs, habits, startDate, endDate, weeklyResetDay, dailyResetTime),
    mostConsistent: getMostConsistent(habits, currentLogs, startDate, endDate, weeklyResetDay, dailyResetTime),
    mostImproved: getMostImproved(habits, currentLogs, startDate, endDate, weeklyResetDay, dailyResetTime),
  };
}

export function generateHabitAnalytics(
  habit: Habit,
  logs: HabitLog[],
  weeklyResetDay?: number,
  dailyResetTime?: string,
): HabitAnalytics {
  const timeOfDayDistribution = new Array(24).fill(0);

  for (const log of logs) {
    const entry = log.habits?.[habit.id];
    const hasActivity = Boolean(
      entry && (entry.completed || (entry.value ?? 0) > 0 || (entry.completions?.length ?? 0) > 0)
    );
    if (hasActivity) {
      for (const comp of (entry?.completions ?? [])) {
        const d = new Date(comp.timestamp);
        if (Number.isNaN(d.getTime())) continue;
        const hour = d.getHours();
        if (hour >= 0 && hour < 24) {
          timeOfDayDistribution[hour] += 1;
        }
      }
    }
  }

  // Define date ranges for All Time, Current Month, Prev Month
  let habitStartStr = getHabitStartDate(habit);
  for (const log of logs) {
    const entry = log.habits?.[habit.id];
    if (entry && (entry.completed || (entry.value ?? 0) > 0 || (entry.completions?.length ?? 0) > 0)) {
      if (log.date && log.date < habitStartStr) habitStartStr = log.date;
    }
  }
  const todayStr = getToday(undefined, dailyResetTime);
  const habitEndStr = getHabitEndDate(habit);
  const effectiveAllTimeEnd = habitEndStr && habitEndStr < todayStr ? habitEndStr : todayStr;

  const todayDate = new Date(todayStr + "T12:00:00");

  const monthStart = new Date(todayDate);
  monthStart.setDate(monthStart.getDate() - 29);
  const monthStartStr = formatDate(monthStart);

  const prevMonthStart = new Date(monthStart);
  prevMonthStart.setDate(prevMonthStart.getDate() - 30);
  const prevMonthStartStr = formatDate(prevMonthStart);

  const prevMonthEnd = new Date(monthStart);
  prevMonthEnd.setDate(prevMonthEnd.getDate() - 1);
  const prevMonthEndStr = formatDate(prevMonthEnd);

  return {
    habitId: habit.id,
    completionRateAllTime: getCompletionRate(
      logs,
      [habit],
      habitStartStr,
      effectiveAllTimeEnd,
      habit.id,
      weeklyResetDay,
      dailyResetTime,
    ),
    completionRateCurrentMonth: getCompletionRate(
      logs,
      [habit],
      monthStartStr,
      todayStr,
      habit.id,
      weeklyResetDay,
      dailyResetTime,
    ),
    completionRatePreviousMonth: getCompletionRate(
      logs,
      [habit],
      prevMonthStartStr,
      prevMonthEndStr,
      habit.id,
      weeklyResetDay,
      dailyResetTime,
    ),
    streakProximity: getStreakProximity(habit),
    bestDayOfWeek: getBestWorstDays(logs, [habit], weeklyResetDay, dailyResetTime).best ?? 0,
    timeOfDayDistribution,
  };
}
