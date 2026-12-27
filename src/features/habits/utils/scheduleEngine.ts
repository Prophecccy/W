import { Habit } from "../types";
import { getToday, formatDate, addDays, diffDays } from "../../../shared/utils/dateUtils";

// ─── Habit Date Window & Duration Helpers ─────────────────────────

/**
 * Returns the effective start date ("YYYY-MM-DD") for a habit,
 * falling back to its creation date when startDate is omitted.
 */
export function getHabitStartDate(
  habit: Pick<Habit, "startDate" | "createdAt">
): string {
  return habit.startDate || formatDate(new Date(habit.createdAt));
}

/**
 * Returns the explicit end date ("YYYY-MM-DD") if the habit has a fixed
 * endpoint duration, or null for continuing (permanent) habits.
 */
export function getHabitEndDate(
  habit: Pick<Habit, "duration">
): string | null {
  if (habit.duration?.type === "endpoint" && habit.duration.endDate) {
    return habit.duration.endDate;
  }
  return null;
}

/**
 * Returns true once `dateStr` has passed the habit's configured endDate.
 */
export function isHabitEnded(
  habit: Pick<Habit, "duration">,
  dateStr: string = getToday()
): boolean {
  const endDate = getHabitEndDate(habit);
  return Boolean(endDate && dateStr > endDate);
}

/**
 * Returns true if the habit is active, unarchived, started, and not past endDate.
 */
export function isHabitWithinActiveWindow(
  habit: Pick<Habit, "startDate" | "createdAt" | "duration" | "isActive" | "isArchived">,
  dateStr: string = getToday()
): boolean {
  if (!habit.isActive || habit.isArchived) return false;
  if (dateStr < getHabitStartDate(habit)) return false;
  return !isHabitEnded(habit, dateStr);
}

/**
 * Computes an inclusive endDate from `startDate` and `durationDays`
 * (e.g., 7 days starting 2026-12-03 ends 2026-12-09).
 */
export function calculateEndDateFromDays(
  startDate: string,
  durationDays: number
): string {
  const clampedDays = Math.max(1, Math.floor(durationDays));
  return addDays(startDate, clampedDays - 1);
}

/**
 * Computes the inclusive total days spanned between `startDate` and `endDate`.
 */
export function calculateDurationDays(
  startDate: string,
  endDate: string
): number {
  return Math.max(1, diffDays(startDate, endDate) + 1);
}

/**
 * Returns inclusive days remaining from `todayStr` through `endDate` (1 on final day,
 * 0 once ended), or null if the habit is permanent.
 */
export function getRemainingDays(
  habit: Pick<Habit, "startDate" | "createdAt" | "duration">,
  todayStr: string = getToday()
): number | null {
  const endDate = getHabitEndDate(habit);
  if (!endDate) return null;
  if (todayStr > endDate) return 0;
  const startDate = getHabitStartDate(habit);
  if (todayStr < startDate) {
    return calculateDurationDays(startDate, endDate);
  }
  return Math.max(1, diffDays(todayStr, endDate) + 1);
}

// ─── isHabitResting ───────────────────────────────────────────────

/**
 * Checks if an interval habit is currently in a resting state (fully completed for
 * the current cycle and in its cooldown/recovery period).
 */
export function isHabitResting(
  habit: Habit,
  userResetTime?: string
): boolean {
  if (habit.period !== "interval" || !habit.lastCompletedDate) return false;
  if (habit.intervalDays <= 0) return false;

  const nextActiveDate = addDays(habit.lastCompletedDate, habit.intervalDays);
  const today = getToday(undefined, userResetTime);
  return today < nextActiveDate;
}

// Helper functions for period calculations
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

// ─── isHabitScheduledToday ────────────────────────────────────────

/**
 * Determines if a habit is due on the given date (defaults to today).
 * Handles daily, weekly (daysOfWeek), monthly (same day-of-month), and interval.
 */
export function isHabitScheduledToday(
  habit: Habit,
  today: string = getToday(),
  weeklyResetDay: number = 1
): boolean {
  if (!habit.isActive || habit.isArchived) return false;

  // Use startDate (user-facing activation date) if available, else fall back to createdAt
  const activationDate = getHabitStartDate(habit);
  if (today < activationDate) return false;

  // Check endpoint duration
  if (isHabitEnded(habit, today)) return false;

  switch (habit.period) {
    case "daily":
      return true;

    case "specific_days": {
      if (!habit.daysOfWeek || habit.daysOfWeek.length === 0) return false;
      const d = new Date(today + "T12:00:00");
      return habit.daysOfWeek.includes(d.getDay());
    }

    case "weekly": {
      if (habit.type === "standard" && habit.lastCompletedDate) {
        const currentWeekStart = getWeekStart(today, weeklyResetDay);
        const lastCompletedWeekStart = getWeekStart(habit.lastCompletedDate, weeklyResetDay);
        if (lastCompletedWeekStart === currentWeekStart) {
          return false; // Already completed standard weekly habit this week
        }
      }
      // If daysOfWeek is provided, check if it includes today
      if (habit.daysOfWeek && habit.daysOfWeek.length > 0) {
        const d = new Date(today + "T12:00:00");
        return habit.daysOfWeek.includes(d.getDay());
      }
      return true;
    }

    case "monthly": {
      if (habit.type === "standard" && habit.lastCompletedDate) {
        if (habit.lastCompletedDate.slice(0, 7) === today.slice(0, 7)) {
          return false; // Already completed standard monthly habit this month
        }
      }
      const startStr = habit.startDate ? habit.startDate : formatDate(new Date(habit.createdAt));
      const startDateObj = new Date(startStr + "T12:00:00");
      const creationDay = startDateObj.getDate();
      
      const todayDateObj = new Date(today + "T12:00:00");
      const currentDay = todayDateObj.getDate();
      
      const lastDayOfMonth = new Date(todayDateObj.getFullYear(), todayDateObj.getMonth() + 1, 0).getDate();
      const targetDay = Math.min(creationDay, lastDayOfMonth);
      
      return currentDay === targetDay;
    }

    case "interval": {
      if (habit.intervalDays <= 0) return false;
      if (habit.lastCompletedDate) {
        const nextActiveDate = addDays(habit.lastCompletedDate, habit.intervalDays);
        if (today >= habit.lastCompletedDate && today < nextActiveDate) {
          return false; // resting cooldown
        }
      }
      return true;
    }

    default:
      return false;
  }
}

// ─── getNextDueDate ───────────────────────────────────────────────

/**
 * For interval habits: returns the next date (YYYY-MM-DD) on which the
 * habit is due, starting from today (exclusive).
 */
export function getNextDueDate(habit: Habit, userResetTime?: string): string | null {
  if (habit.period !== "interval" || habit.intervalDays <= 0) return null;

  const today = getToday(undefined, userResetTime);
  const activationDate = habit.startDate
    ? habit.startDate
    : formatDate(new Date(habit.createdAt));

  if (habit.lastCompletedDate) {
    const nextActiveDate = addDays(habit.lastCompletedDate, habit.intervalDays);
    if (today >= nextActiveDate) {
      return today;
    }
    return nextActiveDate;
  }

  if (today >= activationDate) {
    return today;
  }
  return activationDate;
}

// ─── getScheduledDaysInRange ──────────────────────────────────────

/**
 * Returns an array of "YYYY-MM-DD" strings within [startDate, endDate]
 * on which the habit is due. Used by analytics and gap processor.
 */
export function getScheduledDaysInRange(
  habit: Habit,
  startDate: string,
  endDate: string,
  weeklyResetDay: number = 1
): string[] {
  const result: string[] = [];
  const current = new Date(startDate + "T12:00:00");
  const end = new Date(endDate + "T12:00:00");
  const statelessHabit: Habit = { ...habit, lastCompletedDate: null };

  while (current <= end) {
    const dateStr = formatDate(current);
    if (isHabitScheduledToday(statelessHabit, dateStr, weeklyResetDay)) {
      result.push(dateStr);
    }
    current.setDate(current.getDate() + 1);
  }

  return result;
}

// ─── getNextSpecificDueDate ───────────────────────────────────────

const WEEKDAY_SHORT_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/**
 * For specific_days habits: returns the next upcoming scheduled date
 * and weekday label (e.g. "THU"), starting from tomorrow.
 */
export function getNextSpecificDueDate(
  habit: Habit,
  fromDate: string = getToday()
): { date: string; dayLabel: string } | null {
  if (habit.period !== "specific_days" || !habit.daysOfWeek || habit.daysOfWeek.length === 0) {
    return null;
  }
  const current = new Date(fromDate + "T12:00:00");
  for (let offset = 1; offset <= 7; offset++) {
    current.setDate(current.getDate() + 1);
    const dayOfWeek = current.getDay();
    if (habit.daysOfWeek.includes(dayOfWeek)) {
      return {
        date: formatDate(current),
        dayLabel: WEEKDAY_SHORT_NAMES[dayOfWeek],
      };
    }
  }
  return null;
}
