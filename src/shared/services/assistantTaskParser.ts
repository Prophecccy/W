import { sanitizeText } from "../utils/security";
import {
  DEFAULT_SUBTODO_CONFIG,
  type SubTodo,
  type SubTodoMode,
  type Todo,
  type TodoType,
} from "../../features/todos/types";
import { MAX_SUBTODOS } from "../../features/todos/utils/subtodoUtils";
import type { Habit, HabitDuration, HabitMetric, HabitPeriod, HabitType } from "../../features/habits/types";

export interface AssistantTaskInput {
  title?: string | null;
  notes?: string | null;
  /** RFC 3339 date string from Google Tasks (e.g. "2026-12-30T00:00:00.000Z") or "YYYY-MM-DD" */
  due?: string | null;
}

export interface ParsedTodoCommand {
  kind: "todo";
  todoData: Omit<Todo, "id" | "uid" | "createdAt" | "status" | "completedAt">;
}

export interface ParsedHabitCommand {
  kind: "habit";
  habitData: Omit<Habit, "id" | "uid">;
}

export interface ParsedUpdateTodoCommand {
  kind: "update_todo";
  matchTitle: string;
  updates: Partial<Todo>;
}

export interface ParsedUpdateHabitCommand {
  kind: "update_habit";
  matchTitle: string;
  updates: Partial<Habit>;
}

export interface ParsedDeleteTodoCommand {
  kind: "delete_todo";
  matchTitle: string;
}

export interface ParsedDeleteHabitCommand {
  kind: "delete_habit";
  matchTitle: string;
}

export type AssistantCommand =
  | ParsedTodoCommand
  | ParsedHabitCommand
  | ParsedUpdateTodoCommand
  | ParsedUpdateHabitCommand
  | ParsedDeleteTodoCommand
  | ParsedDeleteHabitCommand;

export type AssistantParseResult =
  | { status: "ignored" }
  | { status: "ok"; command: AssistantCommand }
  | { status: "error"; reason: string };

const PREFIX_UPDATE_TODO = /^\[W:UPDATE:TODO\]\s*(.*)$/i;
const PREFIX_UPDATE_HABIT = /^\[W:UPDATE:HABIT\]\s*(.*)$/i;
const PREFIX_DELETE_TODO = /^\[W:DELETE:TODO\]\s*(.*)$/i;
const PREFIX_DELETE_HABIT = /^\[W:DELETE:HABIT\]\s*(.*)$/i;
const PREFIX_HABIT = /^\[W:HABIT\]\s*(.*)$/i;
const PREFIX_TODO = /^\[W:TODO\]\s*(.*)$/i;
const PREFIX_GENERIC = /^\[W\]\s*(.*)$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SHORT_HEX_COLOR_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;
const DEFAULT_ACCENT_COLOR = "#5B8DEF";
const SAFE_ICON_RE = /^[A-Za-z0-9]{2,40}$/;

/** Standard CSS color names + common natural-language aliases so any requested color works. */
const NAMED_COLORS: Record<string, string> = {
  aliceblue: "#F0F8FF", antiquewhite: "#FAEBD7", aqua: "#00FFFF", aquamarine: "#7FFFD4",
  azure: "#F0FFFF", beige: "#F5F5DC", bisque: "#FFE4C4", black: "#000000",
  blanchedalmond: "#FFEBCD", blue: "#0000FF", blueviolet: "#8A2BE2", brown: "#A52A2A",
  burlywood: "#DEB887", cadetblue: "#5F9EA0", chartreuse: "#7FFF00", chocolate: "#D2691E",
  coral: "#FF7F50", cornflowerblue: "#6495ED", cornsilk: "#FFF8DC", crimson: "#DC143C",
  cyan: "#00FFFF", darkblue: "#00008B", darkcyan: "#008B8B", darkgoldenrod: "#B8860B",
  darkgray: "#A9A9A9", darkgreen: "#006400", darkgrey: "#A9A9A9", darkkhaki: "#BDB76B",
  darkmagenta: "#8B008B", darkolivegreen: "#556B2F", darkorange: "#FF8C00", darkorchid: "#9932CC",
  darkred: "#8B0000", darksalmon: "#E9967A", darkseagreen: "#8FBC8F", darkslateblue: "#483D8B",
  darkslategray: "#2F4F4F", darkslategrey: "#2F4F4F", darkturquoise: "#00CED1", darkviolet: "#9400D3",
  deeppink: "#FF1493", deepskyblue: "#00BFFF", dimgray: "#696969", dimgrey: "#696969",
  dodgerblue: "#1E90FF", firebrick: "#B22222", floralwhite: "#FFFAF0", forestgreen: "#228B22",
  fuchsia: "#FF00FF", gainsboro: "#DCDCDC", ghostwhite: "#F8F8FF", gold: "#FFD700",
  goldenrod: "#DAA520", gray: "#808080", green: "#008000", greenyellow: "#ADFF2F",
  grey: "#808080", honeydew: "#F0FFF0", hotpink: "#FF69B4", indianred: "#CD5C5C",
  indigo: "#4B0082", ivory: "#FFFFF0", khaki: "#F0E68C", lavender: "#E6E6FA",
  lavenderblush: "#FFF0F5", lawngreen: "#7CFC00", lemonchiffon: "#FFFACD", lightblue: "#ADD8E6",
  lightcoral: "#F08080", lightcyan: "#E0FFFF", lightgoldenrodyellow: "#FAFAD2", lightgray: "#D3D3D3",
  lightgreen: "#90EE90", lightgrey: "#D3D3D3", lightpink: "#FFB6C1", lightsalmon: "#FFA07A",
  lightseagreen: "#20B2AA", lightskyblue: "#87CEFA", lightslategray: "#778899", lightslategrey: "#778899",
  lightsteelblue: "#B0C4DE", lightyellow: "#FFFFE0", lime: "#00FF00", limegreen: "#32CD32",
  linen: "#FAF0E6", magenta: "#FF00FF", maroon: "#800000", mediumaquamarine: "#66CDAA",
  mediumblue: "#0000CD", mediumorchid: "#BA55D3", mediumpurple: "#9370DB", mediumseagreen: "#3CB371",
  mediumslateblue: "#7B68EE", mediumspringgreen: "#00FA9A", mediumturquoise: "#48D1CC", mediumvioletred: "#C71585",
  midnightblue: "#191970", mintcream: "#F5FFFA", mistyrose: "#FFE4E1", moccasin: "#FFE4B5",
  navajowhite: "#FFDEAD", navy: "#000080", oldlace: "#FDF5E6", olive: "#808000",
  olivedrab: "#6B8E23", orange: "#FFA500", orangered: "#FF4500", orchid: "#DA70D6",
  palegoldenrod: "#EEE8AA", palegreen: "#98FB98", paleturquoise: "#AFEEEE", palevioletred: "#DB7093",
  papayawhip: "#FFEFD5", peachpuff: "#FFDAB9", peru: "#CD853F", pink: "#FFC0CB",
  plum: "#DDA0DD", powderblue: "#B0E0E6", purple: "#800080", rebeccapurple: "#663399",
  red: "#FF0000", rosybrown: "#BC8F8F", royalblue: "#4169E1", saddlebrown: "#8B4513",
  salmon: "#FA8072", sandybrown: "#F4A460", seagreen: "#2E8B57", seashell: "#FFF5EE",
  sienna: "#A0522D", silver: "#C0C0C0", skyblue: "#87CEEB", slateblue: "#6A5ACD",
  slategray: "#708090", slategrey: "#708090", snow: "#FFFAFA", springgreen: "#00FF7F",
  steelblue: "#4682B4", tan: "#D2B48C", teal: "#008080", thistle: "#D8BFD8",
  tomato: "#FF6347", turquoise: "#40E0D0", violet: "#EE82EE", wheat: "#F5DEB3",
  white: "#FFFFFF", whitesmoke: "#F5F5F5", yellow: "#FFFF00", yellowgreen: "#9ACD32",
  // Common UI color aliases not in CSS Level 4 names
  amber: "#F59E0B", burgundy: "#800020", charcoal: "#36454F", cobalt: "#0047AB",
  cream: "#FFFDD0", emerald: "#10B981", jade: "#00A86B", mint: "#34D399",
  mustard: "#FFDB58", peach: "#FFCBA4", rose: "#F43F5E", ruby: "#E0115F",
  sage: "#9CAF88", sapphire: "#0F52BA", sky: "#38BDF8", slate: "#64748B",
  scarlet: "#FF2400", wine: "#722F37",
};

function parseStrictAccentColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toUpperCase();
  const shortMatch = trimmed.match(SHORT_HEX_COLOR_RE);
  if (shortMatch) {
    const [, r, g, b] = shortMatch;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const normalizedName = trimmed.toLowerCase().replace(/[\s_-]+/g, "");
  if (normalizedName in NAMED_COLORS) {
    return NAMED_COLORS[normalizedName];
  }
  return null;
}

function parsePostDeadlineAction(raw: unknown): "keep" | "disappear" | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "keep") return "keep";
  if (v === "disappear" || v === "vanish") return "disappear";
  return null;
}

const DAY_NAME_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const KNOWN_NOTE_KEYS = new Set([
  "kind",
  "entity",
  "action",
  "match",
  "matchtitle",
  "newtitle",
  "rename",
  "title",
  "description",
  "desc",
  "notes",
  "start",
  "startdate",
  "future",
  "deadline",
  "due",
  "duedate",
  "type",
  "postdeadline",
  "postdeadlineaction",
  "afterdeadline",
  "group",
  "color",
  "icon",
  "period",
  "repeat",
  "frequency",
  "freq",
  "interval",
  "intervaldays",
  "every",
  "days",
  "daysofweek",
  "end",
  "enddate",
  "duration",
  "durationtype",
  "completioncount",
  "count",
  "unit",
  "target",
  "targetvalue",
  "numberedtarget",
  "subtodos",
  "steps",
  "mode",
  "subtodomode",
]);

function normalizeIsoDate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const datePart = trimmed.length >= 10 ? trimmed.slice(0, 10) : trimmed;
  if (!ISO_DATE_RE.test(datePart)) return null;

  const [y, m, d] = datePart.split("-").map(Number);
  if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return datePart;
}

function normalizePeriod(raw: unknown): HabitPeriod | null {
  if (typeof raw !== "string") return null;
  const val = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (val === "daily" || val === "day" || val === "everyday") return "daily";
  if (val === "weekly" || val === "week") return "weekly";
  if (val === "monthly" || val === "month") return "monthly";
  if (val === "interval" || val === "every_n_days") return "interval";
  if (val === "specific_days" || val === "specific" || val === "weekdays" || val === "days") {
    return "specific_days";
  }
  return null;
}

function parseDaysOfWeek(raw: unknown): number[] {
  const items: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,\s|/]+/).filter(Boolean)
      : [];

  const result = new Set<number>();
  for (const item of items) {
    if (typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 6) {
      result.add(item);
      continue;
    }
    const token = String(item).trim().toLowerCase();
    if (/^[0-6]$/.test(token)) {
      result.add(Number(token));
    } else if (token in DAY_NAME_MAP) {
      result.add(DAY_NAME_MAP[token]);
    }
  }
  return Array.from(result).sort((a, b) => a - b);
}

function parseSubTodos(
  raw: unknown
): { ok: true; subtodos: SubTodo[] } | { ok: false; reason: string } {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string") {
    list = raw
      .split(/\s*\|\s*|\s*;\s*|\r?\n/)
      .map((s) => s.replace(/^[-*•]\s*/, "").trim())
      .filter(Boolean);
  }

  const now = Date.now();
  const nonce = Math.random().toString(36).slice(2, 7);
  const subtodos = list
    .map((entry, idx): SubTodo | null => {
      const rawTitle =
        typeof entry === "string"
          ? entry
          : entry && typeof entry === "object" && typeof (entry as Record<string, unknown>).title === "string"
            ? String((entry as Record<string, unknown>).title)
            : "";
      const title = sanitizeText(rawTitle, 200);
      if (!title) return null;
      return {
        id: `st_gt_${now}_${nonce}_${idx}`,
        title,
        completed: false,
        completedAt: null,
        order: idx,
      };
    })
    .filter((item): item is SubTodo => item !== null);

  if (subtodos.length > MAX_SUBTODOS) {
    return { ok: false, reason: `Maximum of ${MAX_SUBTODOS} sub-todos allowed (got ${subtodos.length}).` };
  }
  return { ok: true, subtodos };
}

function clampInt(raw: unknown, min: number, max: number): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(num) || Number.isNaN(num)) return null;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

function normalizeKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function parseNotesPayload(
  rawNotes: string | null | undefined
): { ok: true; fields: Record<string, unknown> } | { ok: false; reason: string } {
  const fields: Record<string, unknown> = {};
  if (typeof rawNotes !== "string" || !rawNotes.trim()) {
    return { ok: true, fields };
  }

  const trimmed = rawNotes.trim();

  // Format A: Raw JSON or fenced ```json block
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (trimmed.startsWith("{") || fencedMatch) {
    const jsonText = fencedMatch ? fencedMatch[1].trim() : trimmed;
    try {
      const parsed = JSON.parse(jsonText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, reason: "JSON payload in task notes must be an object." };
      }
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        fields[normalizeKey(k)] = v;
      }
      return { ok: true, fields };
    } catch {
      return { ok: false, reason: "Invalid JSON payload in task notes." };
    }
  }

  // Format B: Key-value lines (unlabeled lines append to description)
  const freeLines: string[] = [];
  const subtodoLines: string[] = [];
  let inSubtodosBlock = false;

  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      inSubtodosBlock = false;
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z][A-Za-z0-9 _-]{0,30})\s*:\s*(.*)$/);
    if (kvMatch) {
      const normalized = normalizeKey(kvMatch[1]);
      if (KNOWN_NOTE_KEYS.has(normalized)) {
        const value = kvMatch[2].trim();
        inSubtodosBlock = normalized === "subtodos" || normalized === "steps";
        if (inSubtodosBlock) {
          if (value) subtodoLines.push(value);
        } else if (value) {
          fields[normalized] = value;
        }
        continue;
      }
    }

    if (inSubtodosBlock && /^[-*•]\s+/.test(line)) {
      subtodoLines.push(line.replace(/^[-*•]\s+/, "").trim());
      continue;
    }

    inSubtodosBlock = false;
    freeLines.push(line);
  }

  if (subtodoLines.length > 0) {
    fields.subtodos = subtodoLines.join(" | ");
  }

  if (freeLines.length > 0) {
    const existingDesc =
      typeof fields.description === "string"
        ? fields.description
        : typeof fields.desc === "string"
          ? fields.desc
          : "";
    const joined = freeLines.join("\n");
    fields.description = existingDesc ? `${existingDesc}\n${joined}` : joined;
  }

  return { ok: true, fields };
}

function getField(fields: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (key in fields && fields[key] !== undefined && fields[key] !== null && fields[key] !== "") {
      return fields[key];
    }
  }
  return undefined;
}

/**
 * Parses a Google Tasks item into a strict W Todo/Habit create, update, or delete command.
 * Returns `{ status: "ignored" }` for any task without a `[W]` command prefix.
 * Returns `{ status: "error" }` for malformed `[W]` payloads so callers never delete them accidentally.
 */
export function parseAssistantTask(task: AssistantTaskInput): AssistantParseResult {
  const rawTitle = typeof task.title === "string" ? task.title.trim() : "";
  if (!rawTitle) {
    return { status: "ignored" };
  }

  let kind: AssistantCommand["kind"] | null = null;
  let strippedTitle = "";

  const updateTodoMatch = rawTitle.match(PREFIX_UPDATE_TODO);
  const updateHabitMatch = rawTitle.match(PREFIX_UPDATE_HABIT);
  const deleteTodoMatch = rawTitle.match(PREFIX_DELETE_TODO);
  const deleteHabitMatch = rawTitle.match(PREFIX_DELETE_HABIT);
  const habitMatch = rawTitle.match(PREFIX_HABIT);
  const todoMatch = rawTitle.match(PREFIX_TODO);
  const genericMatch = rawTitle.match(PREFIX_GENERIC);

  if (updateTodoMatch) {
    kind = "update_todo";
    strippedTitle = updateTodoMatch[1].trim();
  } else if (updateHabitMatch) {
    kind = "update_habit";
    strippedTitle = updateHabitMatch[1].trim();
  } else if (deleteTodoMatch) {
    kind = "delete_todo";
    strippedTitle = deleteTodoMatch[1].trim();
  } else if (deleteHabitMatch) {
    kind = "delete_habit";
    strippedTitle = deleteHabitMatch[1].trim();
  } else if (habitMatch) {
    kind = "habit";
    strippedTitle = habitMatch[1].trim();
  } else if (todoMatch) {
    kind = "todo";
    strippedTitle = todoMatch[1].trim();
  } else if (genericMatch) {
    kind = "todo";
    strippedTitle = genericMatch[1].trim();
  } else {
    return { status: "ignored" };
  }

  const notesParsed = parseNotesPayload(task.notes);
  if (!notesParsed.ok) {
    return { status: "error", reason: notesParsed.reason };
  }
  const fields = notesParsed.fields;

  // Generic [W] prefix allows explicit kind/entity override in notes
  if (!updateTodoMatch && !updateHabitMatch && !deleteTodoMatch && !deleteHabitMatch && !habitMatch && !todoMatch) {
    const explicitKind = getField(fields, "kind", "entity");
    if (typeof explicitKind === "string" && explicitKind.trim().toLowerCase() === "habit") {
      kind = "habit";
    }
  }

  const noteMatchTitle = getField(fields, "match", "matchtitle");
  const noteTitle = getField(fields, "title");
  const finalRawTitle =
    strippedTitle || (typeof noteTitle === "string" ? noteTitle.trim() : "");
  const finalMatchTitle =
    strippedTitle ||
    (typeof noteMatchTitle === "string" ? noteMatchTitle.trim() : "") ||
    (typeof noteTitle === "string" ? noteTitle.trim() : "");

  switch (kind) {
    case "update_todo":
      return buildUpdateTodoCommand(finalMatchTitle, fields, task.due);
    case "update_habit":
      return buildUpdateHabitCommand(finalMatchTitle, fields, task.due);
    case "delete_todo":
      return buildDeleteCommand("delete_todo", finalMatchTitle);
    case "delete_habit":
      return buildDeleteCommand("delete_habit", finalMatchTitle);
    case "habit":
      return buildHabitCommand(finalRawTitle, fields, task.due);
    case "todo":
    default:
      return buildTodoCommand(finalRawTitle, fields, task.due);
  }
}

function isClearValue(raw: unknown): boolean {
  if (raw === null) return true;
  if (typeof raw !== "string") return false;
  const v = raw.trim().toLowerCase();
  return v === "none" || v === "clear" || v === "null" || v === "remove";
}

function buildDeleteCommand(
  kind: "delete_todo" | "delete_habit",
  rawMatchTitle: string
): AssistantParseResult {
  const matchTitle = sanitizeText(rawMatchTitle, 200);
  if (!matchTitle) {
    return { status: "error", reason: `Missing title for ${kind} command.` };
  }
  return {
    status: "ok",
    command: { kind, matchTitle },
  };
}

function buildUpdateTodoCommand(
  rawMatchTitle: string,
  fields: Record<string, unknown>,
  taskDue?: string | null
): AssistantParseResult {
  const matchTitle = sanitizeText(rawMatchTitle, 200);
  if (!matchTitle) {
    return { status: "error", reason: "Missing title for update_todo command." };
  }

  const updates: Partial<Todo> = {};
  const rawNewTitle = getField(fields, "newtitle", "rename");
  if (typeof rawNewTitle === "string" && rawNewTitle.trim()) {
    updates.title = sanitizeText(rawNewTitle, 200);
  }

  const rawDesc = getField(fields, "description", "desc", "notes");
  if (rawDesc !== undefined) {
    updates.description = isClearValue(rawDesc) ? "" : sanitizeText(String(rawDesc), 2000);
  }

  const rawColor = getField(fields, "color");
  if (rawColor !== undefined) {
    const parsedColor = parseStrictAccentColor(rawColor);
    if (!parsedColor) {
      return { status: "error", reason: `Unknown color "${String(rawColor)}". Use a hex code (#RRGGBB) or color name.` };
    }
    updates.color = parsedColor;
  }

  const rawStart = getField(fields, "start", "startdate", "future");
  if (rawStart !== undefined) {
    if (isClearValue(rawStart)) {
      updates.future = null;
    } else {
      const parsedStart = normalizeIsoDate(rawStart);
      if (!parsedStart) {
        return { status: "error", reason: `Invalid start date "${String(rawStart)}". Use YYYY-MM-DD.` };
      }
      updates.future = parsedStart;
    }
  }

  const rawDeadline = getField(fields, "deadline", "due", "duedate");
  if (rawDeadline !== undefined) {
    if (isClearValue(rawDeadline)) {
      updates.deadline = null;
    } else {
      const parsedDeadline = normalizeIsoDate(rawDeadline);
      if (!parsedDeadline) {
        return { status: "error", reason: `Invalid deadline "${String(rawDeadline)}". Use YYYY-MM-DD.` };
      }
      updates.deadline = parsedDeadline;
    }
  } else if (taskDue) {
    const parsedDue = normalizeIsoDate(taskDue);
    if (parsedDue) updates.deadline = parsedDue;
  }

  if (updates.future && updates.deadline && updates.future > updates.deadline) {
    return {
      status: "error",
      reason: `Start date (${updates.future}) cannot be after deadline (${updates.deadline}).`,
    };
  }

  const rawPostDeadline = getField(fields, "postdeadlineaction", "postdeadline", "afterdeadline");
  if (rawPostDeadline !== undefined) {
    const parsedAction = parsePostDeadlineAction(rawPostDeadline);
    if (!parsedAction) {
      return { status: "error", reason: `Invalid postDeadline "${String(rawPostDeadline)}". Use keep or disappear.` };
    }
    updates.postDeadlineAction = parsedAction;
  }

  const rawGroup = getField(fields, "group");
  if (rawGroup !== undefined) {
    updates.group = isClearValue(rawGroup) ? null : sanitizeText(String(rawGroup), 60);
  }

  const rawSubTodos = getField(fields, "subtodos", "steps");
  if (rawSubTodos !== undefined) {
    if (isClearValue(rawSubTodos)) {
      updates.subtodos = [];
    } else {
      const parsedSubTodos = parseSubTodos(rawSubTodos);
      if (!parsedSubTodos.ok) {
        return { status: "error", reason: parsedSubTodos.reason };
      }
      if (parsedSubTodos.subtodos.length === 0) {
        return { status: "error", reason: "subtodos field contains no valid steps. Use none to clear." };
      }
      updates.subtodos = parsedSubTodos.subtodos;
      // Note: todoService.updateTodo strips `type`; UI detects goal-style items via subtodos.length > 0.
    }
  }

  const rawMode = getField(fields, "subtodomode", "mode");
  if (rawMode !== undefined) {
    const mode: SubTodoMode = String(rawMode).trim().toLowerCase() === "random" ? "random" : "sequential";
    updates.subtodoConfig = { ...DEFAULT_SUBTODO_CONFIG, mode };
  }

  if (Object.keys(updates).length === 0) {
    return { status: "error", reason: "update_todo command has no fields to update." };
  }

  return {
    status: "ok",
    command: { kind: "update_todo", matchTitle, updates },
  };
}

function buildUpdateHabitCommand(
  rawMatchTitle: string,
  fields: Record<string, unknown>,
  taskDue?: string | null
): AssistantParseResult {
  const matchTitle = sanitizeText(rawMatchTitle, 100);
  if (!matchTitle) {
    return { status: "error", reason: "Missing title for update_habit command." };
  }

  const updates: Partial<Habit> = {};
  const rawNewTitle = getField(fields, "newtitle", "rename");
  if (typeof rawNewTitle === "string" && rawNewTitle.trim()) {
    updates.title = sanitizeText(rawNewTitle, 100);
  }

  const rawDesc = getField(fields, "description", "desc", "notes");
  if (rawDesc !== undefined) {
    updates.description = isClearValue(rawDesc) ? "" : sanitizeText(String(rawDesc), 500);
  }

  const rawColor = getField(fields, "color");
  if (rawColor !== undefined) {
    const parsedColor = parseStrictAccentColor(rawColor);
    if (!parsedColor) {
      return { status: "error", reason: `Unknown color "${String(rawColor)}". Use a hex code (#RRGGBB) or color name.` };
    }
    updates.color = parsedColor;
  }

  const rawIcon = getField(fields, "icon");
  if (typeof rawIcon === "string" && SAFE_ICON_RE.test(rawIcon.trim())) {
    updates.icon = rawIcon.trim();
  }

  const rawStart = getField(fields, "start", "startdate");
  if (rawStart !== undefined) {
    const parsedStart = normalizeIsoDate(rawStart);
    if (!parsedStart) {
      return { status: "error", reason: `Invalid habit startDate "${String(rawStart)}". Use YYYY-MM-DD.` };
    }
    updates.startDate = parsedStart;
  }

  const rawEnd = getField(fields, "end", "enddate", "deadline", "due");
  const rawDurationType = getField(fields, "durationtype", "duration");
  if (rawEnd !== undefined) {
    if (isClearValue(rawEnd)) {
      updates.duration = { type: "continuing", endDate: null, completionCount: null };
    } else {
      const parsedEnd = normalizeIsoDate(rawEnd);
      if (!parsedEnd) {
        return { status: "error", reason: `Invalid habit endDate "${String(rawEnd)}". Use YYYY-MM-DD.` };
      }
      updates.duration = { type: "endpoint", endDate: parsedEnd, completionCount: null };
    }
  } else if (typeof rawDurationType === "string" && rawDurationType.trim().toLowerCase() === "continuing") {
    updates.duration = { type: "continuing", endDate: null, completionCount: null };
  } else if (taskDue && typeof rawDurationType === "string" && rawDurationType.trim().toLowerCase() === "endpoint") {
    const parsedEnd = normalizeIsoDate(taskDue);
    if (parsedEnd) {
      updates.duration = { type: "endpoint", endDate: parsedEnd, completionCount: null };
    }
  }

  if (
    updates.startDate &&
    updates.duration?.type === "endpoint" &&
    updates.duration.endDate &&
    updates.startDate > updates.duration.endDate
  ) {
    return {
      status: "error",
      reason: `Habit startDate (${updates.startDate}) cannot be after endDate (${updates.duration.endDate}).`,
    };
  }

  if (Object.keys(updates).length === 0) {
    return { status: "error", reason: "update_habit command has no fields to update." };
  }

  return {
    status: "ok",
    command: { kind: "update_habit", matchTitle, updates },
  };
}

function buildTodoCommand(
  rawTitle: string,
  fields: Record<string, unknown>,
  taskDue?: string | null
): AssistantParseResult {
  const title = sanitizeText(rawTitle, 200);
  if (!title) {
    return { status: "error", reason: "Todo title is empty." };
  }

  const rawDesc = getField(fields, "description", "desc", "notes");
  const description = typeof rawDesc === "string" ? sanitizeText(rawDesc, 2000) : "";

  const rawColor = getField(fields, "color");
  let color = DEFAULT_ACCENT_COLOR;
  if (rawColor !== undefined) {
    const parsedColor = parseStrictAccentColor(rawColor);
    if (!parsedColor) {
      return { status: "error", reason: `Unknown color "${String(rawColor)}". Use a hex code (#RRGGBB) or color name.` };
    }
    color = parsedColor;
  }

  const rawStart = getField(fields, "start", "startdate", "future");
  let future: string | null = null;
  if (rawStart !== undefined) {
    future = normalizeIsoDate(rawStart);
    if (!future) {
      return { status: "error", reason: `Invalid start date "${String(rawStart)}". Use YYYY-MM-DD.` };
    }
  }

  const rawDeadline = getField(fields, "deadline", "due", "duedate");
  let deadline: string | null = null;
  if (rawDeadline !== undefined) {
    deadline = normalizeIsoDate(rawDeadline);
    if (!deadline) {
      return { status: "error", reason: `Invalid deadline "${String(rawDeadline)}". Use YYYY-MM-DD.` };
    }
  } else if (taskDue) {
    deadline = normalizeIsoDate(taskDue);
  }

  if (future && deadline && future > deadline) {
    return { status: "error", reason: `Start date (${future}) cannot be after deadline (${deadline}).` };
  }

  const rawSubTodos = getField(fields, "subtodos", "steps");
  let subtodos: SubTodo[] = [];
  if (rawSubTodos !== undefined) {
    const parsedSubTodos = parseSubTodos(rawSubTodos);
    if (!parsedSubTodos.ok) {
      return { status: "error", reason: parsedSubTodos.reason };
    }
    subtodos = parsedSubTodos.subtodos;
  }

  const rawType = String(getField(fields, "type") ?? "").trim().toLowerCase();
  const rawNumberedTarget = getField(fields, "numberedtarget", "target", "targetvalue");
  const numberedTarget = clampInt(rawNumberedTarget, 2, 999);

  let todoType: TodoType = "standard";
  if (rawType === "goal" || subtodos.length > 0) {
    todoType = "goal";
  } else if (rawType === "numbered" || (rawNumberedTarget !== undefined && !rawType)) {
    const exactTarget =
      typeof rawNumberedTarget === "number"
        ? Math.trunc(rawNumberedTarget)
        : Number.parseInt(String(rawNumberedTarget ?? "").trim(), 10);
    if (!Number.isFinite(exactTarget) || exactTarget < 2 || exactTarget > 999 || numberedTarget === null) {
      return { status: "error", reason: "Numbered todo requires a target between 2 and 999." };
    }
    todoType = "numbered";
  }

  const rawMode = String(getField(fields, "subtodomode", "mode") ?? "").trim().toLowerCase();
  const subtodoMode: SubTodoMode = rawMode === "random" ? "random" : "sequential";

  const rawPostDeadline = getField(fields, "postdeadlineaction", "postdeadline", "afterdeadline");
  let postDeadlineAction: "keep" | "disappear" = "keep";
  if (rawPostDeadline !== undefined) {
    const parsedAction = parsePostDeadlineAction(rawPostDeadline);
    if (!parsedAction) {
      return { status: "error", reason: `Invalid postDeadline "${String(rawPostDeadline)}". Use keep or disappear.` };
    }
    postDeadlineAction = parsedAction;
  }

  const rawGroup = getField(fields, "group");
  const group = typeof rawGroup === "string" && rawGroup.trim() ? sanitizeText(rawGroup, 60) : null;
  const stagger = Math.floor(Math.random() * 8) * 20;

  const todoData: Omit<Todo, "id" | "uid" | "createdAt" | "status" | "completedAt"> = {
    title,
    description,
    type: todoType,
    color,
    group,
    deadline,
    future,
    stickyPosition: { x: 100 + stagger, y: 100 + stagger },
    order: Date.now(),
    postDeadlineAction,
    ...(todoType === "numbered" && numberedTarget !== null
      ? { numbered: { current: 0, target: numberedTarget } }
      : {}),
    ...(todoType === "goal"
      ? {
          subtodos,
          subtodoConfig: {
            ...DEFAULT_SUBTODO_CONFIG,
            mode: subtodoMode,
          },
        }
      : {}),
  };

  return {
    status: "ok",
    command: {
      kind: "todo",
      todoData,
    },
  };
}

function buildHabitCommand(
  rawTitle: string,
  fields: Record<string, unknown>,
  taskDue?: string | null
): AssistantParseResult {
  const title = sanitizeText(rawTitle, 100);
  if (!title) {
    return { status: "error", reason: "Habit title is empty." };
  }

  const rawDesc = getField(fields, "description", "desc", "notes");
  const description = typeof rawDesc === "string" ? sanitizeText(rawDesc, 500) : "";

  const rawPeriod = getField(fields, "period", "repeat");
  let period: HabitPeriod = "daily";
  if (rawPeriod !== undefined) {
    const parsedPeriod = normalizePeriod(rawPeriod);
    if (!parsedPeriod) {
      return {
        status: "error",
        reason: `Invalid habit period "${String(rawPeriod)}". Use daily, weekly, monthly, interval, or specific_days.`,
      };
    }
    period = parsedPeriod;
  } else if (getField(fields, "intervaldays", "interval", "every") !== undefined) {
    period = "interval";
  } else if (getField(fields, "daysofweek", "days") !== undefined) {
    period = "specific_days";
  }

  const rawDays = getField(fields, "daysofweek", "days");
  const daysOfWeek = rawDays !== undefined ? parseDaysOfWeek(rawDays) : [];

  const rawInterval = getField(fields, "intervaldays", "interval", "every");
  let intervalDays = 1;
  if (period === "interval") {
    const parsedInterval = clampInt(rawInterval, 1, 365);
    if (parsedInterval === null) {
      return { status: "error", reason: "Interval habit requires intervalDays/every between 1 and 365." };
    }
    intervalDays = parsedInterval;
  } else if (rawInterval !== undefined) {
    intervalDays = clampInt(rawInterval, 1, 365) ?? 1;
  }

  if (period === "specific_days" && daysOfWeek.length === 0) {
    return { status: "error", reason: "specific_days habit requires days (e.g. mon,wed,fri)." };
  }

  const frequency =
    period === "weekly" || period === "monthly"
      ? clampInt(getField(fields, "frequency", "freq"), 1, 100) ?? 1
      : period === "specific_days"
        ? daysOfWeek.length
        : 1;

  const rawType = String(getField(fields, "type") ?? "standard").trim().toLowerCase();
  let habitType: HabitType = "standard";
  if (rawType === "metric") habitType = "metric";
  else if (rawType === "limiter") habitType = "limiter";
  else if (rawType && rawType !== "standard") {
    return { status: "error", reason: `Invalid habit type "${rawType}". Use standard, metric, or limiter.` };
  }

  let metric: HabitMetric | null = null;
  if (habitType === "metric" || habitType === "limiter") {
    const targetVal = clampInt(getField(fields, "targetvalue", "target"), 1, 1000000) ?? 1;
    const rawUnit = getField(fields, "unit");
    const unit =
      typeof rawUnit === "string" && rawUnit.trim() ? sanitizeText(rawUnit, 40) : "reps";
    metric = {
      unit,
      targetValue: targetVal,
      originalTarget: targetVal,
    };
  }

  const rawStart = getField(fields, "start", "startdate");
  let startDate: string | undefined;
  if (rawStart !== undefined) {
    const parsed = normalizeIsoDate(rawStart);
    if (!parsed) {
      return { status: "error", reason: `Invalid habit startDate "${String(rawStart)}". Use YYYY-MM-DD.` };
    }
    startDate = parsed;
  }

  const rawEnd = getField(fields, "end", "enddate", "deadline", "due");
  const rawCount = clampInt(getField(fields, "completioncount", "count"), 1, 100000);
  const rawDurationType = String(getField(fields, "durationtype", "duration") ?? "")
    .trim()
    .toLowerCase();

  let endDate: string | null = null;
  if (rawEnd !== undefined) {
    endDate = normalizeIsoDate(rawEnd);
    if (!endDate) {
      return { status: "error", reason: `Invalid habit endDate "${String(rawEnd)}". Use YYYY-MM-DD.` };
    }
  } else if (taskDue && rawDurationType === "endpoint") {
    endDate = normalizeIsoDate(taskDue);
  }

  if (startDate && endDate && startDate > endDate) {
    return {
      status: "error",
      reason: `Habit startDate (${startDate}) cannot be after endDate (${endDate}).`,
    };
  }

  const duration: HabitDuration =
    rawDurationType === "endpoint" || endDate !== null || rawCount !== null
      ? {
          type: "endpoint",
          endDate,
          completionCount: rawCount,
        }
      : {
          type: "continuing",
          endDate: null,
          completionCount: null,
        };

  const rawColor = getField(fields, "color");
  let color = DEFAULT_ACCENT_COLOR;
  if (rawColor !== undefined) {
    const parsedColor = parseStrictAccentColor(rawColor);
    if (!parsedColor) {
      return { status: "error", reason: `Unknown color "${String(rawColor)}". Use a hex code (#RRGGBB) or color name.` };
    }
    color = parsedColor;
  }

  const rawIcon = getField(fields, "icon");
  const icon =
    typeof rawIcon === "string" && SAFE_ICON_RE.test(rawIcon.trim())
      ? rawIcon.trim()
      : "Target";

  const rawGroup = getField(fields, "group");
  const group = typeof rawGroup === "string" && rawGroup.trim() ? sanitizeText(rawGroup, 60) : null;

  const habitData: Omit<Habit, "id" | "uid"> = {
    title,
    description,
    icon,
    color,
    period,
    type: habitType,
    frequency,
    daysOfWeek,
    intervalDays,
    lastCompletedDate: null,
    ...(startDate ? { startDate } : {}),
    metric,
    duration,
    level: 0,
    totalCompletions: 0,
    levelProgress: 0,
    currentStreak: 0,
    longestStreak: 0,
    order: Date.now(),
    group,
    isActive: true,
    archivedAt: null,
    createdAt: Date.now(),
  };

  return {
    status: "ok",
    command: {
      kind: "habit",
      habitData,
    },
  };
}
