export interface Settings {
  theme: "light" | "dark" | "system";
  timezone: string; // e.g. "Asia/Kolkata"
  weekStartsOn: number; // 0-6 (0=Sunday)
  dailyResetTime: string; // e.g. "04:00"
  weeklyResetDay: number; // 0-6
  notifications: boolean;
  eveningNudge: boolean;
  strikeWarnings: boolean;
  lockoutAlert: boolean;
  weeklySummary: boolean;
  completionSound: boolean;
  predictiveWarnings: boolean;
  lowGraphicsMode: boolean;
  wakeUpTime: string; // e.g. "07:00"
  bedTime: string; // e.g. "23:00"
  emptyTubeText: string;
  strikeSystemEnabled?: boolean;
  voiceTranscriptionMode?: "local" | "groq";
  localWhisperModel?: LocalWhisperModelTier;
  groqApiKey?: string;
  googleTasksInboxEnabled?: boolean;
  updatedAt?: number;
}

export type LocalWhisperModelTier = "tiny" | "base" | "distil-small" | "small" | "turbo";

export interface Aesthetics {
  widget: { dimIntensity: number; blurIntensity?: number; accentColor: string; cropX?: number; cropY?: number };
  mobile: { dimIntensity: number; blurIntensity?: number; accentColor: string };
  desktop: { dimIntensity: number; blurIntensity?: number; accentColor: string };
}

export interface Wallpapers {
  widget: string | null;
  mobile: string | null;
  desktop: string | null;
}

export interface User {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  createdAt: number;
  lastActiveDate: string; // "YYYY-MM-DD"
  hasOnboarded: boolean;
  settings: Settings;
  aesthetics: Aesthetics;
  wallpapers: Wallpapers;
  strikes: {
    current: number; // 0-5 (5 = locked)
    total: number;
    lastStrikeDate: string | null;
    history: any[];
  };
  freeze?: {
    active: boolean;
    startDate: string | null;
    endDate: string | null;
    reason: string | null;
    lastInteractionDate: string;
    history: any[];
  };
  lockdown?: {
    active: boolean;
    startedAt: number | null;
    duration: number | null;
    blocklist: string[];
    violations: any[];
    totalSessions: number;
    totalViolations: number;
  };
}
