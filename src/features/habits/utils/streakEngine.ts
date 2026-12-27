import { Habit, HabitLog } from "../types";
import { addDays, formatDate, getToday, getWeekStart } from "../../../shared/utils/dateUtils";
import { isHabitScheduledToday, getHabitEndDate, getHabitStartDate } from "./scheduleEngine";

/**
 * Parses a YYYY-MM-DD date string using the local timezone to avoid
 * UTC translation shifts that occur with standard new Date(dateStr) calls.
 */
function parseLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// ─── Per-habit streak ─────────────────────────────────────────────

/**
 * Calculates the current streak for a single habit based on its log history.
 * Handles daily, weekly, monthly, and interval period types.
 */
export function calculateStreak(
  habit: Habit,
  logs: HabitLog[],
  userResetTime?: string,
  weeklyResetDay: number = 1
): number {
  const rawToday = getToday(undefined, userResetTime);
  const habitEndDate = getHabitEndDate(habit);
  const today = habitEndDate && rawToday > habitEndDate ? habitEndDate : rawToday;
  const scopedLogs = logs.filter((l) => l.date <= today);
  const startLimitDate = getHabitStartDate(habit);
  const sorted = [...scopedLogs].sort((a, b) => (a.date > b.date ? -1 : 1));

  if (habit.type === "limiter") {
    let streak = 0;

    if (habit.period === "daily") {
      let expectedDate = today;
      while (expectedDate >= startLimitDate) {
        const log = sorted.find((l) => l.date === expectedDate);
        const entry = log?.habits?.[habit.id];
        if (entry && entry.value > entry.target) {
          break;
        }
        streak++;
        const d = parseLocalDate(expectedDate);
        d.setDate(d.getDate() - 1);
        expectedDate = formatDate(d);
      }
      return streak;
    }

    if (habit.period === "specific_days") {
      let expectedDate = today;
      while (expectedDate >= startLimitDate) {
        const d = parseLocalDate(expectedDate);
        if (habit.daysOfWeek && habit.daysOfWeek.includes(d.getDay())) {
          const log = sorted.find((l) => l.date === expectedDate);
          const entry = log?.habits?.[habit.id];
          if (entry && entry.value > entry.target) {
            break;
          }
          streak++;
        }
        d.setDate(d.getDate() - 1);
        expectedDate = formatDate(d);
      }
      return streak;
    }

    if (habit.period === "weekly") {
      const byWeek = groupLogsByWeek(sorted, weeklyResetDay);
      const weeks = getRecentWeekStarts(today, byWeek.size + 2, weeklyResetDay);
      const startWeek = getWeekStart(startLimitDate, weeklyResetDay);
      for (const week of weeks) {
        if (week < startWeek) break;
        const weekLogs = byWeek.get(week) ?? [];
        const cumulativeValue = weekLogs.reduce((sum, l) => sum + (l.habits?.[habit.id]?.value ?? 0), 0);
        const fallbackTarget = weekLogs.find((l) => l.habits?.[habit.id]?.target !== undefined)?.habits?.[habit.id]?.target;
        const target = habit.metric?.targetValue ?? fallbackTarget;
        if (target !== undefined && cumulativeValue > target) break;
        streak++;
      }
      return streak;
    }

    if (habit.period === "monthly") {
      const byMonth = groupLogsByMonth(sorted);
      const months = getRecentMonths(today, byMonth.size + 2);
      const startMonth = startLimitDate.slice(0, 7);
      for (const month of months) {
        if (month < startMonth) break;
        const monthLogs = byMonth.get(month) ?? [];
        const cumulativeValue = monthLogs.reduce((sum, l) => sum + (l.habits?.[habit.id]?.value ?? 0), 0);
        const fallbackTarget = monthLogs.find((l) => l.habits?.[habit.id]?.target !== undefined)?.habits?.[habit.id]?.target;
        const target = habit.metric?.targetValue ?? fallbackTarget;
        if (target !== undefined && cumulativeValue > target) break;
        streak++;
      }
      return streak;
    }

    if (habit.period === "interval") {
      if (habit.intervalDays <= 0) return 0;
      const dueDates = buildDueDates(habit, startLimitDate, today);
      const nextDayAfterToday = addDays(today, 1);
      for (let i = 0; i < dueDates.length; i++) {
        const segmentStart = dueDates[i];
        const segmentEndExclusive = i === 0 ? nextDayAfterToday : dueDates[i - 1];
        const segmentLogs = sorted.filter(
          (l) => l.date >= segmentStart && l.date < segmentEndExclusive
        );
        const cumulativeValue = segmentLogs.reduce(
          (sum, l) => sum + (l.habits?.[habit.id]?.value ?? 0),
          0
        );
        const fallbackTarget = segmentLogs.find(
          (l) => l.habits?.[habit.id]?.target !== undefined
        )?.habits?.[habit.id]?.target;
        const target = habit.metric?.targetValue ?? fallbackTarget;
        if (target !== undefined && cumulativeValue > target) break;
        streak++;
      }
      return streak;
    }
  }

  if (scopedLogs.length === 0) return 0;

  let streak = 0;

  switch (habit.period) {
    case "daily": {
      // Each calendar day must have a completion
      let expectedDate = today;
      let isFirst = true;
      for (const log of sorted) {
        if (log.date !== expectedDate) {
          if (isFirst && expectedDate === today) {
            // Move expectedDate to yesterday and check again
            const d = parseLocalDate(today);
            d.setDate(d.getDate() - 1);
            expectedDate = formatDate(d);
            isFirst = false;
            if (log.date !== expectedDate) break;
          } else {
            break;
          }
        }
        const entry = log.habits[habit.id];
        if (!entry?.completed) {
          if (isFirst && expectedDate === today) {
            const d = parseLocalDate(today);
            d.setDate(d.getDate() - 1);
            expectedDate = formatDate(d);
            isFirst = false;
            continue;
          }
          break;
        }
        streak++;
        isFirst = false;
        // Move to previous day
        const d = parseLocalDate(expectedDate);
        d.setDate(d.getDate() - 1);
        expectedDate = formatDate(d);
      }
      break;
    }

    case "specific_days": {
      if (!habit.daysOfWeek || habit.daysOfWeek.length === 0) return 0;
      const startDate = habit.startDate || formatDate(new Date(habit.createdAt));
      let checkDate = parseLocalDate(today);
      let isFirstScheduled = true;

      while (formatDate(checkDate) >= startDate) {
        const dayOfWeek = checkDate.getDay();
        if (habit.daysOfWeek.includes(dayOfWeek)) {
          const dateStr = formatDate(checkDate);
          const log = sorted.find((l) => l.date === dateStr);
          const entry = log?.habits?.[habit.id];

          if (!entry?.completed) {
            // Grace period: if today is scheduled but not yet completed, don't break streak yet
            if (isFirstScheduled && dateStr === today) {
              isFirstScheduled = false;
              checkDate.setDate(checkDate.getDate() - 1);
              continue;
            }
            break;
          }

          streak++;
          isFirstScheduled = false;
        }
        checkDate.setDate(checkDate.getDate() - 1);
      }
      break;
    }

    case "weekly": {
      // Count consecutive user-configured weeks where the habit was completed >= frequency times
      const byWeek = groupLogsByWeek(sorted, weeklyResetDay);
      const weeks = getRecentWeekStarts(today, byWeek.size + 2, weeklyResetDay);
      let isFirst = true;
      for (const week of weeks) {
        const weekLogs = byWeek.get(week) ?? [];
        const completions = weekLogs.filter(
          (l) => l.habits[habit.id]?.completed
        ).length;
        if (completions < habit.frequency) {
          if (isFirst) {
            isFirst = false;
            continue;
          }
          break;
        }
        streak++;
        isFirst = false;
      }
      break;
    }

    case "monthly": {
      // Count consecutive calendar months with ≥ frequency completions
      const byMonth = groupLogsByMonth(sorted);
      const months = getRecentMonths(today, byMonth.size + 2);
      let isFirst = true;
      for (const month of months) {
        const monthLogs = byMonth.get(month) ?? [];
        const completions = monthLogs.filter(
          (l) => l.habits[habit.id]?.completed
        ).length;
        if (completions < habit.frequency) {
          if (isFirst) {
            isFirst = false;
            continue;
          }
          break;
        }
        streak++;
        isFirst = false;
      }
      break;
    }

    case "interval": {
      // Filter and map logs to completed dates (sorted newest-first) even if lastCompletedDate wasn't synced
      const completedDates = sorted
        .filter((l) => l.habits[habit.id]?.completed)
        .map((l) => l.date);

      if (completedDates.length === 0) return 0;

      const lastDate = parseLocalDate(completedDates[0]);
      const todayDate = parseLocalDate(today);
      const diffDays = Math.round((todayDate.getTime() - lastDate.getTime()) / 86400000);

      if (diffDays > habit.intervalDays) {
        return 0;
      }

      let streak = 1;
      for (let i = 0; i < completedDates.length - 1; i++) {
        const d1 = parseLocalDate(completedDates[i]);
        const d2 = parseLocalDate(completedDates[i + 1]);
        const gap = Math.round((d1.getTime() - d2.getTime()) / 86400000);
        if (gap <= habit.intervalDays) {
          streak++;
        } else {
          break;
        }
      }
      return streak;
    }
  }

  return streak;
}

// ─── Global streak ────────────────────────────────────────────────

/**
 * Calculates the global streak: consecutive calendar days where ALL
 * scheduled habits were completed.
 */
export function calculateGlobalStreak(
  habits: Habit[],
  logs: HabitLog[],
  weeklyResetDay: number = 1,
  userResetTime?: string
): number {
  if (habits.length === 0 || logs.length === 0) return 0;

  const today = getToday(undefined, userResetTime);
  const scopedLogs = logs.filter((l) => l.date <= today);
  if (scopedLogs.length === 0) return 0;

  const sorted = [...scopedLogs].sort((a, b) => (a.date > b.date ? -1 : 1));
  const earliestDate = sorted[sorted.length - 1].date;
  const logByDate = new Map<string, HabitLog>();
  for (const l of scopedLogs) {
    logByDate.set(l.date, l);
  }

  const byWeek = groupLogsByWeek(scopedLogs, weeklyResetDay);
  const byMonth = groupLogsByMonth(scopedLogs);

  // Precompute sorted-descending completed dates per interval habit so historical
  // resting cooldowns are evaluated relative to each day instead of mutable habit.lastCompletedDate.
  const intervalCompletedByHabit = new Map<string, string[]>();
  for (const h of habits) {
    if (h.period === "interval") {
      const dates = sorted
        .filter((l) => l.habits?.[h.id]?.completed)
        .map((l) => l.date);
      intervalCompletedByHabit.set(h.id, dates);
    }
  }

  const todayWeek = getWeekStart(today, weeklyResetDay);
  const todayMonth = today.slice(0, 7);

  let streak = 0;
  let expectedDate = today;
  let isFirst = true;

  while (expectedDate >= earliestDate) {
    const log = logByDate.get(expectedDate);
    const scheduledHabits = habits.filter((h) => {
      if (h.period === "interval") {
        const completedDates = intervalCompletedByHabit.get(h.id) ?? [];
        const prevCompleted = completedDates.find((d) => d < expectedDate) ?? null;
        return isHabitScheduledToday({ ...h, lastCompletedDate: prevCompleted }, expectedDate, weeklyResetDay);
      }
      if (h.period === "weekly" || h.period === "monthly") {
        // Avoid mutable habit.lastCompletedDate hiding historical scheduled periods
        return isHabitScheduledToday({ ...h, lastCompletedDate: null }, expectedDate, weeklyResetDay);
      }
      return isHabitScheduledToday(h, expectedDate, weeklyResetDay);
    });

    if (scheduledHabits.length === 0) {
      // Skip unscheduled gap days without breaking the streak
      isFirst = false;
      const d = parseLocalDate(expectedDate);
      d.setDate(d.getDate() - 1);
      expectedDate = formatDate(d);
      continue;
    }

    const allCompleted = scheduledHabits.every((h) => {
      if (h.type === "limiter") {
        if (h.period === "weekly") {
          const weekKey = getWeekStart(expectedDate, weeklyResetDay);
          const weekLogs = byWeek.get(weekKey) ?? [];
          const total = weekLogs.reduce((sum, l) => sum + (l.habits?.[h.id]?.value ?? 0), 0);
          const fallbackTarget = weekLogs.find((l) => l.habits?.[h.id]?.target !== undefined)?.habits?.[h.id]?.target;
          const target = h.metric?.targetValue ?? fallbackTarget;
          return target === undefined || total <= target;
        }
        if (h.period === "monthly") {
          const monthKey = expectedDate.slice(0, 7);
          const monthLogs = byMonth.get(monthKey) ?? [];
          const total = monthLogs.reduce((sum, l) => sum + (l.habits?.[h.id]?.value ?? 0), 0);
          const fallbackTarget = monthLogs.find((l) => l.habits?.[h.id]?.target !== undefined)?.habits?.[h.id]?.target;
          const target = h.metric?.targetValue ?? fallbackTarget;
          return target === undefined || total <= target;
        }
        if (h.period === "interval") {
          const startStr = getHabitStartDate(h);
          const intervalDays = Math.max(1, h.intervalDays || 1);
          const dayIdx = Math.round(
            (parseLocalDate(expectedDate).getTime() - parseLocalDate(startStr).getTime()) / 86400000
          );
          if (dayIdx < 0) return true;
          const segIdx = Math.floor(dayIdx / intervalDays);
          const segStart = addDays(startStr, segIdx * intervalDays);
          const segEndExclusive = addDays(segStart, intervalDays);
          const segLogs = scopedLogs.filter(
            (l) => l.date >= segStart && l.date < segEndExclusive
          );
          const total = segLogs.reduce((sum, l) => sum + (l.habits?.[h.id]?.value ?? 0), 0);
          const fallbackTarget = segLogs.find(
            (l) => l.habits?.[h.id]?.target !== undefined
          )?.habits?.[h.id]?.target;
          const target = h.metric?.targetValue ?? fallbackTarget;
          return target === undefined || total <= target;
        }
        const entry = log?.habits?.[h.id];
        return !entry || entry.value <= entry.target;
      }

      if (h.period === "weekly") {
        const weekKey = getWeekStart(expectedDate, weeklyResetDay);
        if (weekKey === todayWeek) {
          return true; // Exempt current week in progress
        }
        const weekLogs = byWeek.get(weekKey) ?? [];
        if (h.type === "metric") {
          const target = h.metric?.targetValue ?? 1;
          const total = weekLogs.reduce((sum, l) => sum + (l.habits?.[h.id]?.value ?? 0), 0);
          return total >= target;
        } else {
          const completions = weekLogs.filter((l) => l.habits?.[h.id]?.completed).length;
          return completions >= (h.frequency || 1);
        }
      }

      if (h.period === "monthly") {
        const monthKey = expectedDate.slice(0, 7);
        if (monthKey === todayMonth) {
          return true; // Exempt current month in progress
        }
        const monthLogs = byMonth.get(monthKey) ?? [];
        if (h.type === "metric") {
          const target = h.metric?.targetValue ?? 1;
          const total = monthLogs.reduce((sum, l) => sum + (l.habits?.[h.id]?.value ?? 0), 0);
          return total >= target;
        } else {
          const completions = monthLogs.filter((l) => l.habits?.[h.id]?.completed).length;
          return completions >= (h.frequency || 1);
        }
      }

      // daily, specific_days, or interval
      return !!log?.habits?.[h.id]?.completed;
    });

    if (!allCompleted) {
      if (isFirst && expectedDate === today) {
        const d = parseLocalDate(expectedDate);
        d.setDate(d.getDate() - 1);
        expectedDate = formatDate(d);
        isFirst = false;
        continue;
      }
      break;
    }

    streak++;
    isFirst = false;
    const d = parseLocalDate(expectedDate);
    d.setDate(d.getDate() - 1);
    expectedDate = formatDate(d);
  }

  return streak;
}

function getRecentWeekStarts(today: string, count: number, weeklyResetDay: number): string[] {
  const weeks: string[] = [];
  const d = parseLocalDate(getWeekStart(today, weeklyResetDay));
  for (let i = 0; i < count; i++) {
    weeks.push(formatDate(d));
    d.setDate(d.getDate() - 7);
  }
  return weeks;
}

function groupLogsByWeek(logs: HabitLog[], weeklyResetDay: number): Map<string, HabitLog[]> {
  const map = new Map<string, HabitLog[]>();
  for (const log of logs) {
    const week = getWeekStart(log.date, weeklyResetDay);
    if (!map.has(week)) map.set(week, []);
    map.get(week)!.push(log);
  }
  return map;
}

function groupLogsByMonth(logs: HabitLog[]): Map<string, HabitLog[]> {
  const map = new Map<string, HabitLog[]>();
  for (const log of logs) {
    const month = log.date.slice(0, 7); // "YYYY-MM"
    if (!map.has(month)) map.set(month, []);
    map.get(month)!.push(log);
  }
  return map;
}

function getRecentMonths(today: string, count: number): string[] {
  const months: string[] = [];
  const d = parseLocalDate(today);
  d.setDate(1);
  for (let i = 0; i < count; i++) {
    months.push(formatDate(d).slice(0, 7));
    d.setMonth(d.getMonth() - 1);
  }
  return months;
}

function buildDueDates(
  habit: Habit,
  earliestLog: string,
  today: string
): string[] {
  if (habit.intervalDays <= 0) return [];
  const due: string[] = [];
  const startStr = habit.startDate || formatDate(new Date(habit.createdAt));
  const d = parseLocalDate(startStr);
  const end = parseLocalDate(today);
  while (d <= end) {
    const s = formatDate(d);
    if (s >= earliestLog) due.unshift(s);
    d.setDate(d.getDate() + habit.intervalDays);
  }
  return due;
}
