export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sun ... 6 = Sat

export interface TimeBlock {
  id: string;
  title: string;
  startMin: number; // 0..1439
  endMin: number;   // 1..1440
  note: string;
  color: string;
}

export interface DaySchedule {
  id: string; // "day_0" .. "day_6"
  dayOfWeek: DayOfWeek;
  blocks: TimeBlock[];
  updatedAt: number;
}

export interface TimetableSettingsDoc {
  id: string; // "settings"
  notificationsEnabled: boolean;
  updatedAt: number;
}

export type TimeOfDayPhase = "morning" | "afternoon" | "evening" | "night";

export interface TimeOfDayTheme {
  phase: TimeOfDayPhase;
  label: string;
  skyGradient: string;
  horizonGlow: string;
  starsOpacity: number;
  ambientOverlay: string;
  streetLampOpacity: number;
}

export type NpcShape =
  | "coat"
  | "backpack"
  | "commuter"
  | "duo"
  | "jogger"
  | "dogwalker"
  | "phone"
  | "coffee"
  | "umbrella"
  | "guitar"
  | "groceries"
  | "hoodie";

export type NpcActionBias = "stroll" | "hurry" | "window_shop" | "lobby_visit" | "lamp_pause";

export interface StreetNpcSpec {
  id: string;
  citizenName: string;
  routineLabel: string;
  shape: NpcShape;
  startX: number;
  speed: number;
  dir: 1 | -1;
  bias: NpcActionBias;
  scale?: number;
}

export const TIMETABLE_DAYS: Array<{ dayOfWeek: DayOfWeek; label: string }> = [
  { dayOfWeek: 1, label: "MON" },
  { dayOfWeek: 2, label: "TUE" },
  { dayOfWeek: 3, label: "WED" },
  { dayOfWeek: 4, label: "THU" },
  { dayOfWeek: 5, label: "FRI" },
  { dayOfWeek: 6, label: "SAT" },
  { dayOfWeek: 0, label: "SUN" },
];

export const TIMETABLE_COLORS = [
  "#5B8DEF", // Endfield Blue
  "#4ADE80", // Emerald Green
  "#F59E0B", // Amber
  "#C084FC", // Violet
  "#2DD4BF", // Cyan
  "#E8736C", // Rose Red
];
