import { describe, it, expect } from "vitest";
import {
  isHabitScheduledToday,
  getScheduledDaysInRange,
  getNextSpecificDueDate,
  calculateEndDateFromDays,
  calculateDurationDays,
  getRemainingDays,
  isHabitEnded,
  isHabitWithinActiveWindow,
} from "./scheduleEngine";
import { Habit } from "../types";

// ─── Helper to build a minimal habit mock ─────────────────────
function makeHabit(overrides: Partial<Habit> = {}): Habit {
  return {
    id: "test-habit",
    uid: "u1",
    title: "Test",
    description: "",
    icon: "star",
    color: "#fff",
    type: "standard",
    period: "daily",
    frequency: 1,
    daysOfWeek: [],
    intervalDays: 0,
    duration: { type: "continuing" },
    metric: null,
    isActive: true,
    group: null,
    order: 0,
    level: 0,
    totalCompletions: 0,
    levelProgress: 0,
    currentStreak: 0,
    longestStreak: 0,
    lastCompletedDate: null,
    archivedAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z").getTime(),
    ...overrides,
  };
}

describe("isHabitScheduledToday", () => {
  it("daily habit is always scheduled", () => {
    const habit = makeHabit({ period: "daily" });
    expect(isHabitScheduledToday(habit, "2026-04-05")).toBe(true);
    expect(isHabitScheduledToday(habit, "2026-12-25")).toBe(true);
  });

  it("inactive habit is never scheduled", () => {
    const habit = makeHabit({ isActive: false });
    expect(isHabitScheduledToday(habit, "2026-04-05")).toBe(false);
  });

  it("endpoint duration past endDate returns false", () => {
    const habit = makeHabit({
      duration: { type: "endpoint", endDate: "2026-03-31" },
    });
    expect(isHabitScheduledToday(habit, "2026-04-01")).toBe(false);
    expect(isHabitScheduledToday(habit, "2026-03-31")).toBe(true);
  });

  it("weekly habit matches correct days", () => {
    // 2026-04-05 is a Sunday (day 0), 2026-04-06 is Monday (day 1)
    const habit = makeHabit({
      period: "weekly",
      daysOfWeek: [0, 3], // Sunday and Wednesday
    });
    expect(isHabitScheduledToday(habit, "2026-04-05")).toBe(true); // Sunday
    expect(isHabitScheduledToday(habit, "2026-04-06")).toBe(false); // Monday
    expect(isHabitScheduledToday(habit, "2026-04-08")).toBe(true); // Wednesday
  });

  it("monthly habit is scheduled on its anniversary date", () => {
    const habit = makeHabit({
      period: "monthly",
      createdAt: new Date("2026-01-15T00:00:00Z").getTime(),
    });
    expect(isHabitScheduledToday(habit, "2026-04-15")).toBe(true);
    expect(isHabitScheduledToday(habit, "2026-04-16")).toBe(false);
  });

  it("monthly habit is scheduled on month-end if creationDay exceeds month length", () => {
    const habit = makeHabit({
      period: "monthly",
      startDate: "2026-01-31",
    });
    expect(isHabitScheduledToday(habit, "2026-02-28")).toBe(true);
    expect(isHabitScheduledToday(habit, "2026-02-27")).toBe(false);
    expect(isHabitScheduledToday(habit, "2026-04-30")).toBe(true);
    expect(isHabitScheduledToday(habit, "2026-04-29")).toBe(false);
  });

  it("interval habit remains scheduled until completed, then enters cooldown", () => {
    const habit = makeHabit({
      period: "interval",
      intervalDays: 3,
      startDate: "2026-04-01",
    });
    
    // Day 0: Never completed, should be scheduled
    expect(isHabitScheduledToday(habit, "2026-04-01")).toBe(true);
    
    // Day 1: Never completed, should still be scheduled
    expect(isHabitScheduledToday(habit, "2026-04-02")).toBe(true);
    
    // Now complete it on Day 1 (April 2nd)
    const completedHabit = {
      ...habit,
      lastCompletedDate: "2026-04-02",
    };
    
    // Days 2 and 3 (April 3rd and 4th): resting cooldown
    expect(isHabitScheduledToday(completedHabit, "2026-04-03")).toBe(false);
    expect(isHabitScheduledToday(completedHabit, "2026-04-04")).toBe(false);
    
    // Day 4 (April 5th): returns to active (Day 1 + 3 days interval)
    expect(isHabitScheduledToday(completedHabit, "2026-04-05")).toBe(true);
  });

  it("interval habit past dates before lastCompletedDate are not blocked by future cooldown", () => {
    const habit = makeHabit({
      period: "interval",
      intervalDays: 3,
      startDate: "2026-07-15",
      lastCompletedDate: "2026-09-07",
    });

    // Dates in July and August prior to lastCompletedDate should not be blocked
    expect(isHabitScheduledToday(habit, "2026-07-25")).toBe(true);
    expect(isHabitScheduledToday(habit, "2026-08-05")).toBe(true);
    expect(isHabitScheduledToday(habit, "2026-09-06")).toBe(true);

    // Day of completion and subsequent cooldown days are resting
    expect(isHabitScheduledToday(habit, "2026-09-07")).toBe(false);
    expect(isHabitScheduledToday(habit, "2026-09-08")).toBe(false);
    expect(isHabitScheduledToday(habit, "2026-09-09")).toBe(false);

    // Next active date is scheduled
    expect(isHabitScheduledToday(habit, "2026-09-10")).toBe(true);
  });

  it("interval habit with 0 intervalDays returns false", () => {
    const habit = makeHabit({
      period: "interval",
      intervalDays: 0,
    });
    expect(isHabitScheduledToday(habit, "2026-04-05")).toBe(false);
  });
});

describe("getScheduledDaysInRange", () => {
  it("returns all days for a daily habit", () => {
    const habit = makeHabit({ period: "daily" });
    const days = getScheduledDaysInRange(habit, "2026-04-01", "2026-04-05");
    expect(days).toHaveLength(5);
    expect(days[0]).toBe("2026-04-01");
    expect(days[4]).toBe("2026-04-05");
  });

  it("returns only matching days for weekly habit", () => {
    const habit = makeHabit({
      period: "weekly",
      daysOfWeek: [1], // Monday only
    });
    // April 2026: Mon 6, Mon 13
    const days = getScheduledDaysInRange(habit, "2026-04-01", "2026-04-14");
    expect(days).toContain("2026-04-06");
    expect(days).toContain("2026-04-13");
    expect(days).not.toContain("2026-04-05");
  });

  it("returns empty array for inactive habit", () => {
    const habit = makeHabit({ isActive: false });
    const days = getScheduledDaysInRange(habit, "2026-04-01", "2026-04-30");
    expect(days).toHaveLength(0);
  });

  it("handles single-day range", () => {
    const habit = makeHabit({ period: "daily" });
    const days = getScheduledDaysInRange(habit, "2026-04-05", "2026-04-05");
    expect(days).toEqual(["2026-04-05"]);
  });

  it("returns only specific days of the week in range for specific_days period", () => {
    // 2026-04-06 is Monday, 2026-04-09 is Thursday
    const habit = makeHabit({
      period: "specific_days",
      daysOfWeek: [1, 4], // Mon and Thu
    });
    const days = getScheduledDaysInRange(habit, "2026-04-06", "2026-04-12");
    expect(days).toEqual(["2026-04-06", "2026-04-09"]);
  });
});

describe("isHabitScheduledToday - specific_days", () => {
  it("returns true only on specified days of week", () => {
    // 2026-04-06 = Mon (1), 2026-04-07 = Tue (2), 2026-04-08 = Wed (3), 2026-04-09 = Thu (4)
    const habit = makeHabit({
      period: "specific_days",
      daysOfWeek: [1, 4], // Monday & Thursday
    });

    expect(isHabitScheduledToday(habit, "2026-04-06")).toBe(true);  // Monday
    expect(isHabitScheduledToday(habit, "2026-04-07")).toBe(false); // Tuesday
    expect(isHabitScheduledToday(habit, "2026-04-08")).toBe(false); // Wednesday
    expect(isHabitScheduledToday(habit, "2026-04-09")).toBe(true);  // Thursday
    expect(isHabitScheduledToday(habit, "2026-04-10")).toBe(false); // Friday
  });

  it("returns false if daysOfWeek is empty or missing", () => {
    const habit = makeHabit({
      period: "specific_days",
      daysOfWeek: [],
    });
    expect(isHabitScheduledToday(habit, "2026-04-06")).toBe(false);
  });

  it("returns false if date is before startDate", () => {
    const habit = makeHabit({
      period: "specific_days",
      daysOfWeek: [1, 4],
      startDate: "2026-04-10",
    });
    expect(isHabitScheduledToday(habit, "2026-04-06")).toBe(false);
  });
});

describe("getNextSpecificDueDate", () => {
  it("finds next due day within the same week", () => {
    // Mon (1) and Thu (4). Today = Mon 2026-04-06
    const habit = makeHabit({
      period: "specific_days",
      daysOfWeek: [1, 4],
    });
    const next = getNextSpecificDueDate(habit, "2026-04-06");
    expect(next).not.toBeNull();
    expect(next?.date).toBe("2026-04-09");
    expect(next?.dayLabel).toBe("THU");
  });

  it("wraps around to next week if today is the last scheduled day of week", () => {
    // Mon (1) and Thu (4). Today = Thu 2026-04-09
    const habit = makeHabit({
      period: "specific_days",
      daysOfWeek: [1, 4],
    });
    const next = getNextSpecificDueDate(habit, "2026-04-09");
    expect(next).not.toBeNull();
    expect(next?.date).toBe("2026-04-13"); // Next Monday
    expect(next?.dayLabel).toBe("MON");
  });

  it("returns null if daysOfWeek is empty", () => {
    const habit = makeHabit({
      period: "specific_days",
      daysOfWeek: [],
    });
    expect(getNextSpecificDueDate(habit, "2026-04-06")).toBeNull();
  });
});

describe("endpoint duration and active window helpers", () => {
  it("computes inclusive endDate from day count (Dec 3 + 7 days = Dec 9)", () => {
    expect(calculateEndDateFromDays("2026-12-03", 7)).toBe("2026-12-09");
    expect(calculateEndDateFromDays("2026-12-03", 1)).toBe("2026-12-03");
    expect(calculateDurationDays("2026-12-03", "2026-12-09")).toBe(7);
  });

  it("tracks active window, remaining days, and expiry cleanly", () => {
    const habit = makeHabit({
      startDate: "2026-12-03",
      duration: { type: "endpoint", endDate: "2026-12-09" },
    });

    expect(isHabitWithinActiveWindow(habit, "2026-12-02")).toBe(false);
    expect(isHabitWithinActiveWindow(habit, "2026-12-03")).toBe(true);
    expect(isHabitWithinActiveWindow(habit, "2026-12-09")).toBe(true);
    expect(isHabitWithinActiveWindow(habit, "2026-12-10")).toBe(false);

    expect(isHabitEnded(habit, "2026-12-09")).toBe(false);
    expect(isHabitEnded(habit, "2026-12-10")).toBe(true);

    expect(getRemainingDays(habit, "2026-12-01")).toBe(7);
    expect(getRemainingDays(habit, "2026-12-03")).toBe(7);
    expect(getRemainingDays(habit, "2026-12-09")).toBe(1);
    expect(getRemainingDays(habit, "2026-12-10")).toBe(0);
  });
});

