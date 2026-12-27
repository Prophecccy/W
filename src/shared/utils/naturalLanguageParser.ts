import type { Habit } from "../../features/habits/types";
import type { Todo } from "../../features/todos/types";
import { getToday } from "./dateUtils";

export type ParsedActionType =
  | "CREATE_TODO"
  | "DELETE_TODO"
  | "CREATE_HABIT"
  | "DELETE_HABIT";

export interface ParsedCommand {
  type: ParsedActionType;
  title: string;
  badgeText: string;
  detailsHint?: string;
  dueDate?: string; // YYYY-MM-DD
  dueDateLabel?: string;
  period?: "daily" | "weekly";
  targetHabit?: Habit;
  targetTodo?: Todo;
  summary: string;
  details: string[];
}

// ─── Date Parsing Helpers ─────────────────────────────────────────

function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const DAYS_OF_WEEK = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MAX_RELATIVE_DAYS = 36500; // ~100 years

function resolveBaseDate(todayStr?: string): Date {
  const candidate = todayStr && /^\d{4}-\d{2}-\d{2}$/.test(todayStr) ? todayStr : getToday();
  const [y, m, d] = candidate.split("-").map(Number);
  const parsed = new Date(y, m - 1, d, 12, 0, 0, 0);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function parseRelativeDate(text: string, todayStr?: string): { cleanedText: string; dueDate?: string; label?: string } {
  const lower = text.toLowerCase();
  const now = resolveBaseDate(todayStr);

  // 1. "today" or "tonight"
  if (/\b(today|tonight)\b/i.test(lower)) {
    const cleaned = text.replace(/\b(today|tonight)\b/gi, "").trim();
    return { cleanedText: cleaned, dueDate: formatDate(now), label: "Today" };
  }

  // 2. "tomorrow"
  if (/\btomorrow\b/i.test(lower)) {
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const cleaned = text.replace(/\b(?:for|by|on|at|due)?\s*tomorrow\b/gi, "").trim();
    return { cleanedText: cleaned, dueDate: formatDate(tomorrow), label: "Tomorrow" };
  }

  // 3. "in X days"
  const inDaysMatch = lower.match(/\bin\s+(\d+)\s+days?\b/i);
  if (inDaysMatch) {
    const rawDays = inDaysMatch[1];
    const daysToAdd = Number(rawDays);
    if (Number.isSafeInteger(daysToAdd) && daysToAdd >= 0 && daysToAdd <= MAX_RELATIVE_DAYS) {
      const target = new Date(now);
      target.setDate(target.getDate() + daysToAdd);
      if (Number.isFinite(target.getTime())) {
        const cleaned = text.replace(new RegExp(`\\bin\\s+${rawDays}\\s+days?\\b`, "gi"), "").trim();
        return {
          cleanedText: cleaned,
          dueDate: formatDate(target),
          label: `In ${daysToAdd} days (${formatDate(target)})`,
        };
      }
    }
  }

  // 4. "by/on/this/next [day of week]"
  for (let i = 0; i < DAYS_OF_WEEK.length; i++) {
    const dayName = DAYS_OF_WEEK[i];
    const dayRegex = new RegExp(`\\b(?:by|on|this|next)?\\s*(${dayName})\\b`, "i");
    const match = lower.match(dayRegex);
    if (match) {
      const currentDay = now.getDay();
      let diff = i - currentDay;
      if (diff <= 0) diff += 7; // Next occurrence
      const target = new Date(now);
      target.setDate(target.getDate() + diff);

      const cleaned = text.replace(dayRegex, "").trim();
      const capDay = dayName.charAt(0).toUpperCase() + dayName.slice(1);
      return {
        cleanedText: cleaned,
        dueDate: formatDate(target),
        label: `${capDay} (${formatDate(target)})`,
      };
    }
  }

  return { cleanedText: text };
}

// ─── Recurrence Parsing Helpers (Habits) ──────────────────────────

function parseRecurrence(text: string): { cleanedText: string; period: "daily" | "weekly" } {
  let cleaned = text;
  if (/\b(weekly|every week|each week|once a week)\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\b(weekly|every week|each week|once a week)\b/gi, "").trim();
    return { cleanedText: cleaned, period: "weekly" };
  }

  if (/\b(daily|every day|everyday|each day)\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\b(daily|every day|everyday|each day)\b/gi, "").trim();
    return { cleanedText: cleaned, period: "daily" };
  }

  return { cleanedText: cleaned, period: "daily" };
}

// ─── Fuzzy / Substring Entity Matcher ──────────────────────────────

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scoreEntityMatch(title: string, normQuery: string): number {
  const lowerTitle = title.toLowerCase();
  if (lowerTitle === normQuery) return 3;
  if (lowerTitle.startsWith(normQuery)) return 2;
  if (normQuery.length < 3) return 0;
  const wordBoundaryRe = new RegExp(`\\b${escapeRegex(normQuery)}\\b`, "i");
  if (wordBoundaryRe.test(lowerTitle)) return 1.5;
  if (lowerTitle.includes(normQuery)) return 1;
  return 0;
}

function findBestScored<T extends { title: string }>(
  targetName: string,
  items: T[]
): { item: T; score: number } | undefined {
  const norm = targetName.toLowerCase().trim();
  if (!norm) return undefined;

  let best: { item: T; score: number } | undefined;
  for (const item of items) {
    const score = scoreEntityMatch(item.title, norm);
    if (score <= 0) continue;
    if (
      !best ||
      score > best.score ||
      (score === best.score && item.title.length < best.item.title.length)
    ) {
      best = { item, score };
    }
  }
  return best;
}

function findBestHabit(targetName: string, habits: Habit[]): Habit | undefined {
  return findBestScored(targetName, habits)?.item;
}

function findBestTodo(targetName: string, todos: Todo[]): Todo | undefined {
  return findBestScored(targetName, todos)?.item;
}

// ─── Main Natural Language Parser ──────────────────────────────────

export function parseNaturalCommand(
  rawQuery: string,
  habits: Habit[] = [],
  todos: Todo[] = [],
  todayStr?: string
): ParsedCommand | null {
  const input = rawQuery.trim();
  if (input.length < 3) return null;

  const lower = input.toLowerCase();

  // ─── 1. DELETE / REMOVE INTENT ─────────────────────────────────
  const deletePrefixes = [
    "delete ",
    "del ",
    "remove ",
    "rm ",
    "cancel ",
    "drop ",
  ];

  for (const prefix of deletePrefixes) {
    if (lower.startsWith(prefix)) {
      let rest = input.slice(prefix.length).trim();
      let explicitType: "habit" | "todo" | null = null;

      if (rest.toLowerCase().startsWith("habit ")) {
        explicitType = "habit";
        rest = rest.slice(6).trim();
      } else if (rest.toLowerCase().startsWith("todo ") || rest.toLowerCase().startsWith("task ")) {
        explicitType = "todo";
        rest = rest.slice(5).trim();
      }

      if (!rest) continue;

      if (explicitType === "habit") {
        const h = findBestHabit(rest, habits);
        if (h) {
          return {
            type: "DELETE_HABIT",
            title: h.title,
            badgeText: "DELETE HABIT",
            detailsHint: "Warning: Permanently delete habit",
            targetHabit: h,
            summary: `Delete Habit: "${h.title}"`,
            details: [`Warning: Permanently removes habit "${h.title}"`, "Logged to Undo history"],
          };
        }
      } else if (explicitType === "todo") {
        const t = findBestTodo(rest, todos);
        if (t) {
          return {
            type: "DELETE_TODO",
            title: t.title,
            badgeText: "DELETE TASK",
            detailsHint: "Warning: Permanently delete task",
            targetTodo: t,
            summary: `Delete Todo: "${t.title}"`,
            details: [`Warning: Permanently removes task "${t.title}"`, "Logged to Undo history"],
          };
        }
      } else {
        const bestH = findBestScored(rest, habits);
        const bestT = findBestScored(rest, todos);

        if (
          bestT &&
          (!bestH ||
            bestT.score > bestH.score ||
            (bestT.score === bestH.score && bestT.item.title.length <= bestH.item.title.length))
        ) {
          const t = bestT.item;
          return {
            type: "DELETE_TODO",
            title: t.title,
            badgeText: "DELETE TASK",
            detailsHint: "Warning: Permanently delete task",
            targetTodo: t,
            summary: `Delete Todo: "${t.title}"`,
            details: [`Warning: Removes task "${t.title}"`, "Logged to Undo history"],
          };
        } else if (bestH) {
          const h = bestH.item;
          return {
            type: "DELETE_HABIT",
            title: h.title,
            badgeText: "DELETE HABIT",
            detailsHint: "Warning: Permanently delete habit",
            targetHabit: h,
            summary: `Delete Habit: "${h.title}"`,
            details: [`Warning: Removes habit "${h.title}"`, "Logged to Undo history"],
          };
        }
      }
    }
  }

  // ─── 2. CREATE HABIT INTENT ────────────────────────────────────
  const habitPrefixes = [
    "new habit ",
    "add habit ",
    "create habit ",
    "make habit ",
    "habit ",
    "new routine ",
    "add routine ",
  ];

  for (const prefix of habitPrefixes) {
    if (lower.startsWith(prefix)) {
      const rest = input.slice(prefix.length).trim();
      if (!rest) continue;

      const { cleanedText: textNoRecurrence, period } = parseRecurrence(rest);
      const cleanTitle = textNoRecurrence.trim();
      if (!cleanTitle) continue;

      return {
        type: "CREATE_HABIT",
        title: cleanTitle,
        badgeText: "CREATE HABIT",
        detailsHint: `Recurrence: ${(period || "daily").toUpperCase()} · Target: 1/day`,
        period,
        summary: `Create Habit: "${cleanTitle}"`,
        details: [
          `Recurrence: ${period.toUpperCase()}`,
          "Target: 1 completion per period",
          "Color: Default Endfield Blue (#5B8DEF)",
        ],
      };
    }
  }

  // ─── 3. CREATE TODO INTENT ─────────────────────────────────────
  const todoPrefixes = [
    "new todo ",
    "add todo ",
    "create todo ",
    "todo ",
    "new task ",
    "add task ",
    "create task ",
    "task ",
    "remind me to ",
    "add ",
    "new ",
  ];

  for (const prefix of todoPrefixes) {
    if (lower.startsWith(prefix)) {
      let rest = input.slice(prefix.length).trim();
      if (rest.toLowerCase().startsWith("todo ") || rest.toLowerCase().startsWith("task ")) {
        rest = rest.slice(5).trim();
      }
      if (!rest) continue;

      // Extract Relative Date
      const { cleanedText: textNoDate, dueDate, label: dateLabel } = parseRelativeDate(rest, todayStr);

      // Clean remaining text for the title
      const cleanTitle = textNoDate.replace(/\s+/g, " ").trim();
      if (!cleanTitle) continue;

      const details: string[] = [];
      if (dueDate && dateLabel) {
        details.push(`Due: ${dateLabel}`);
      } else {
        details.push("Due: No due date");
      }

      return {
        type: "CREATE_TODO",
        title: cleanTitle,
        badgeText: "CREATE TASK",
        detailsHint: details.join(" · "),
        dueDate,
        dueDateLabel: dateLabel,
        summary: `Create Todo: "${cleanTitle}"`,
        details,
      };
    }
  }

  return null;
}
