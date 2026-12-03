import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { LockdownSchedule } from "../types";

const mockInvoke = vi.fn((_cmd: string, ..._rest: [Record<string, unknown>?]) => Promise.resolve());
const mockDocData = new Map<string, any>();

function applyPatch(target: Record<string, any>, patch: Record<string, any>) {
  const next = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    const parts = key.split(".");
    if (parts.length === 1) {
      next[key] = value;
    } else {
      let cursor = next;
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        cursor[part] = cursor[part] && typeof cursor[part] === "object" ? { ...cursor[part] } : {};
        cursor = cursor[part];
      }
      cursor[parts[parts.length - 1]] = value;
    }
  }
  return next;
}

vi.mock("../../../shared/utils/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/utils/tauri")>();
  return {
    ...actual,
    isTauri: () => true,
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, ...rest: [Record<string, unknown>?]) => mockInvoke(cmd, ...rest),
}));

vi.mock("../../../shared/config/firebase", () => ({
  auth: { currentUser: { uid: "test_user" } },
  db: {},
  doc: (_db: any, ...segments: string[]) => ({ path: segments.join("/") }),
  getDoc: vi.fn((ref: { path: string }) =>
    Promise.resolve({
      exists: () => mockDocData.has(ref.path),
      data: () => mockDocData.get(ref.path),
    })
  ),
  updateDoc: vi.fn((ref: { path: string }, patch: Record<string, any>) => {
    const existing = mockDocData.get(ref.path) ?? {};
    mockDocData.set(ref.path, applyPatch(existing, patch));
    return Promise.resolve();
  }),
}));

vi.mock("../../../shared/services/notifications", () => ({
  sendNativeNotification: vi.fn(() => Promise.resolve()),
}));

import {
  isScheduleCurrentlyActive,
  getActiveSchedules,
  updateSchedules,
  activateLockdown,
  deactivateLockdown,
} from "./lockdownService";

describe("lockdownService - schedules & serialized IPC", () => {
  beforeEach(() => {
    mockInvoke.mockClear();
    mockDocData.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("evaluates daytime and overnight schedules accurately", () => {
    const detox: LockdownSchedule = {
      id: "detox",
      name: "DETOX",
      enabled: true,
      startTime: "01:00",
      endTime: "21:00",
      days: [0, 1, 2, 3, 4, 5, 6],
      blocklist: ["Instagram"],
    };

    const disabledDetox: LockdownSchedule = { ...detox, enabled: false };

    const overnight: LockdownSchedule = {
      id: "night",
      name: "NIGHT_WATCH",
      enabled: true,
      startTime: "22:00",
      endTime: "06:00",
      days: [1], // Monday night into Tuesday morning
      blocklist: ["Discord"],
    };

    // Inside daytime window
    expect(isScheduleCurrentlyActive(detox, new Date(2026, 11, 3, 15, 22))).toBe(true);
    // Disabled schedule is inactive
    expect(isScheduleCurrentlyActive(disabledDetox, new Date(2026, 11, 3, 15, 22))).toBe(false);
    // Outside daytime window (21:00 is exclusive end)
    expect(isScheduleCurrentlyActive(detox, new Date(2026, 11, 3, 21, 0))).toBe(false);

    // Overnight: Monday 23:00 (2026-11-30 is Monday) -> active
    expect(isScheduleCurrentlyActive(overnight, new Date(2026, 10, 30, 23, 0))).toBe(true);
    // Overnight carryover: Tuesday 02:30 (prevDay is Monday=1) -> active
    expect(isScheduleCurrentlyActive(overnight, new Date(2026, 11, 1, 2, 30))).toBe(true);
    // Overnight expired: Tuesday 06:30 -> inactive
    expect(isScheduleCurrentlyActive(overnight, new Date(2026, 11, 1, 6, 30))).toBe(false);

    const active = getActiveSchedules([detox, disabledDetox], new Date(2026, 11, 3, 15, 22));
    expect(active.map((s) => s.id)).toEqual(["detox"]);
  });

  it("serializes schedule toggle, manual activation, and deactivation cleanly", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 3, 12, 0, 0, 0));

    const alwaysActive: LockdownSchedule = {
      id: "detox",
      name: "DETOX",
      enabled: true,
      startTime: "00:00",
      endTime: "23:59",
      days: [0, 1, 2, 3, 4, 5, 6],
      blocklist: ["Instagram"],
    };

    await updateSchedules([alwaysActive]);
    expect(mockInvoke).toHaveBeenCalledWith("start_lockdown_monitor", {
      blocklist: ["Instagram"],
      remainingSecs: null,
    });

    mockInvoke.mockClear();
    await updateSchedules([{ ...alwaysActive, enabled: false }]);
    expect(mockInvoke).toHaveBeenCalledWith("stop_lockdown_monitor");

    mockInvoke.mockClear();
    await activateLockdown(["Steam"], 30);
    expect(mockInvoke).toHaveBeenCalledWith("start_lockdown_monitor", {
      blocklist: ["Steam"],
      remainingSecs: 1800,
    });

    mockInvoke.mockClear();
    await deactivateLockdown();
    expect(mockInvoke).toHaveBeenCalledWith("stop_lockdown_monitor");
  });
});
