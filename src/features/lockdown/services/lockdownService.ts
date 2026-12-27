// ─── Lockdown Service ────────────────────────────────────────────
// Manages lockdown state in Firestore + bridges to Rust via Tauri invoke.
// NOTE: recordViolation and strike logic have been removed.
// Lockdown now uses a physical block overlay instead of punishment.

import { db, auth, doc, getDoc, updateDoc } from "../../../shared/config/firebase";
import { LockdownState, DEFAULT_LOCKDOWN_STATE, LockdownSchedule } from "../types";

function uid(): string {
  const u = auth.currentUser;
  if (!u) throw new Error("Not authenticated");
  return u.uid;
}

// ─── Schedule Evaluation Helpers ─────────────────────────────────

export function isScheduleCurrentlyActive(
  schedule: LockdownSchedule,
  now: Date = new Date()
): boolean {
  if (!schedule.enabled) return false;
  const [startH, startM] = schedule.startTime.split(":").map(Number);
  const [endH, endM] = schedule.endTime.split(":").map(Number);
  if (
    Number.isNaN(startH) || Number.isNaN(startM) || Number.isNaN(endH) || Number.isNaN(endM) ||
    startH < 0 || startH > 23 || endH < 0 || endH > 23 ||
    startM < 0 || startM > 59 || endM < 0 || endM > 59
  ) {
    return false;
  }

  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const currentDay = now.getDay();
  const prevDay = (currentDay + 6) % 7;
  const startMin = startH * 60 + startM;
  const endMin = endH * 60 + endM;

  if (startMin === endMin) {
    return false;
  }

  if (startMin < endMin) {
    return schedule.days.includes(currentDay) && currentMinutes >= startMin && currentMinutes < endMin;
  }
  return (
    (currentMinutes >= startMin && schedule.days.includes(currentDay)) ||
    (currentMinutes < endMin && schedule.days.includes(prevDay))
  );
}

export function getActiveSchedules(
  schedules: LockdownSchedule[] = [],
  now: Date = new Date()
): LockdownSchedule[] {
  return schedules.filter((s) => isScheduleCurrentlyActive(s, now));
}

// ─── Serialized Rust Monitor Coordinator ─────────────────────────
// Prevents concurrent IPC races when activate/deactivate/schedule sync overlap.

let opQueue: Promise<unknown> = Promise.resolve();

function enqueueLockdownOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = opQueue.then(fn, fn);
  opQueue = next.catch(() => {});
  return next;
}

let lastAppliedBlocklistJson = "";
let wasBlocking = false;
let lastRemainingMode: "none" | "timed" | null = null;
let lastManualStartedAt: number | null = null;
let lastSyncedUid: string | null = null;

function hasFiniteDuration(duration: number | null | undefined): duration is number {
  return typeof duration === "number" && Number.isFinite(duration) && duration >= 0;
}

export function resetLockdownMonitorState(): void {
  wasBlocking = false;
  lastAppliedBlocklistJson = "";
  lastRemainingMode = null;
  lastManualStartedAt = null;
}

// ─── Read ────────────────────────────────────────────────────────

export async function getLockdownState(userId?: string): Promise<LockdownState> {
  const activeUid = userId || uid();
  const snap = await getDoc(doc(db, "users", activeUid));
  if (!snap.exists()) throw new Error("User doc not found");
  const data = snap.data();
  return (data.lockdown ?? { ...DEFAULT_LOCKDOWN_STATE }) as LockdownState;
}

async function hideBlockOverlayWindow(): Promise<void> {
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const overlay = await WebviewWindow.getByLabel("block-overlay");
    if (overlay) {
      await overlay.hide();
    }
  } catch {
    // Not in Tauri or window unavailable
  }
}

async function deactivateLockdownInDb(activeUid: string): Promise<void> {
  await updateDoc(doc(db, "users", activeUid), {
    "lockdown.active": false,
    "lockdown.startedAt": null,
    "lockdown.duration": null,
    "lockdown.remainingSeconds": null,
  });
}

async function syncActiveLockdownStateInner(userId?: string): Promise<void> {
  try {
    const activeUid = userId || uid();
    let state = await getLockdownState(activeUid);

    const activeSchedules = getActiveSchedules(state.schedules ?? []);

    // Determine manual lockdown state & auto-expire timed manual sessions
    let manualActive = false;
    let manualRemainingSecs: number | null = null;
    if (state.active) {
      if (hasFiniteDuration(state.duration) && state.startedAt != null) {
        const elapsedMs = Date.now() - state.startedAt;
        const elapsedMins = elapsedMs / 1000 / 60;
        if (elapsedMins < state.duration) {
          manualActive = true;
          manualRemainingSecs = Math.max(
            0,
            Math.floor(state.duration * 60 - elapsedMs / 1000)
          );
        } else {
          console.log("[lockdown] Manual duration expired — deactivating in DB");
          await deactivateLockdownInDb(activeUid);
          state = await getLockdownState(activeUid);
        }
      } else if (state.duration !== null && state.duration !== undefined && (!Number.isFinite(state.duration) || state.duration < 0)) {
        console.log("[lockdown] Invalid manual duration — deactivating in DB");
        await deactivateLockdownInDb(activeUid);
        state = await getLockdownState(activeUid);
      } else {
        manualActive = true;
      }
    }

    const scheduleBlocklist = activeSchedules.flatMap((s) => s.blocklist);
    const manualBlocklist = manualActive ? (state.blocklist ?? []) : [];
    const combined = Array.from(new Set([...scheduleBlocklist, ...manualBlocklist]));

    const shouldBeBlocking = combined.length > 0;
    const combinedJson = JSON.stringify([...combined].sort());

    // Keep Rust END_TIME active only when a timed manual session is running alone;
    // when a schedule is also active, Rust stays running continuously while JS handles manual expiry.
    const desiredRemainingSecs =
      scheduleBlocklist.length === 0 && manualActive ? manualRemainingSecs : null;
    const desiredMode: "none" | "timed" = desiredRemainingSecs !== null ? "timed" : "none";
    const manualStartStamp = manualActive ? (state.startedAt ?? null) : null;

    const userChanged = lastSyncedUid !== null && lastSyncedUid !== activeUid;
    lastSyncedUid = activeUid;

    const { isTauri } = await import("../../../shared/utils/tauri");
    if (!isTauri()) return;

    const { invoke } = await import("@tauri-apps/api/core");

    if (shouldBeBlocking) {
      if (!wasBlocking || userChanged) {
        console.log("[lockdown] Starting Rust monitor:", combined);
        await invoke("start_lockdown_monitor", {
          blocklist: combined,
          remainingSecs: desiredRemainingSecs,
        });
        wasBlocking = true;
        lastAppliedBlocklistJson = combinedJson;
        lastRemainingMode = desiredMode;
        lastManualStartedAt = manualStartStamp;
      } else {
        if (combinedJson !== lastAppliedBlocklistJson) {
          console.log("[lockdown] Hot-swapping Rust blocklist:", combined);
          await invoke("update_lockdown_blocklist", { blocklist: combined });
          lastAppliedBlocklistJson = combinedJson;
        }
        if (
          desiredMode !== lastRemainingMode ||
          (desiredMode === "timed" && manualStartStamp !== lastManualStartedAt)
        ) {
          await invoke("update_lockdown_remaining", {
            remainingSecs: desiredRemainingSecs,
          });
          lastRemainingMode = desiredMode;
          lastManualStartedAt = manualStartStamp;
        }
      }
    } else if (wasBlocking) {
      console.log("[lockdown] Syncing to inactive — stopping Rust monitor");
      await invoke("stop_lockdown_monitor");
      resetLockdownMonitorState();
      await hideBlockOverlayWindow();
    }
  } catch (err) {
    console.error("[lockdown] syncActiveLockdownState failed:", err);
  }
}

// ─── Activate / Deactivate ───────────────────────────────────────

export function activateLockdown(
  blocklist: string[],
  duration: number | null
): Promise<void> {
  return enqueueLockdownOp(async () => {
    console.log("[lockdown] activateLockdown called", { blocklist, duration });
    const activeUid = uid();
    const state = await getLockdownState(activeUid);

    const normalizedDuration =
      duration !== null && duration !== undefined
        ? (Number.isFinite(duration) && duration >= 0 ? duration : 0)
        : null;

    await updateDoc(doc(db, "users", activeUid), {
      "lockdown.active": true,
      "lockdown.startedAt": Date.now(),
      "lockdown.duration": normalizedDuration,
      "lockdown.blocklist": blocklist,
      "lockdown.totalSessions": (state.totalSessions || 0) + 1,
      "lockdown.remainingSeconds": normalizedDuration !== null ? normalizedDuration * 60 : null,
    });
    console.log("[lockdown] DB updated — active: true");

    await syncActiveLockdownStateInner(activeUid);
  });
}

export function deactivateLockdown(userId?: string): Promise<void> {
  return enqueueLockdownOp(async () => {
    console.log("[lockdown] deactivateLockdown called");
    const activeUid = userId || uid();
    await deactivateLockdownInDb(activeUid);
    await syncActiveLockdownStateInner(activeUid);
  });
}

// ─── Blocklist Management ────────────────────────────────────────

export function updateBlocklist(blocklist: string[]): Promise<void> {
  return enqueueLockdownOp(async () => {
    const activeUid = uid();
    await updateDoc(doc(db, "users", activeUid), {
      "lockdown.blocklist": blocklist,
    });
    await syncActiveLockdownStateInner(activeUid);
  });
}

// ─── Resume Lockdown on App Start ────────────────────────────────

export function resumeLockdownIfActive(userId?: string): Promise<boolean> {
  return enqueueLockdownOp(async () => {
    try {
      const activeUid = userId || uid();
      const state = await getLockdownState(activeUid);
      const hasSchedules = getActiveSchedules(state.schedules ?? []).length > 0;
      let hasManual = Boolean(state.active && state.blocklist && state.blocklist.length > 0);
      console.log(
        "[lockdown] resumeLockdownIfActive — manual:",
        hasManual,
        "activeSchedules:",
        hasSchedules
      );

      if (hasManual && hasFiniteDuration(state.duration) && state.startedAt != null) {
        const elapsedMs = Date.now() - state.startedAt;
        const elapsed = elapsedMs / 1000 / 60;

        if (elapsedMs < 0) {
          console.warn("[lockdown] Clock tampering detected on resume! Locking down.");
        } else if (elapsed >= state.duration) {
          console.log("[lockdown] Duration expired — deactivating");
          await deactivateLockdownInDb(activeUid);
          hasManual = false;
        }
      } else if (hasManual && state.duration !== null && state.duration !== undefined && (!Number.isFinite(state.duration) || state.duration < 0)) {
        await deactivateLockdownInDb(activeUid);
        hasManual = false;
      }

      await syncActiveLockdownStateInner(activeUid);
      return hasManual || hasSchedules;
    } catch (err) {
      console.error("[lockdown] resumeLockdownIfActive FAILED:", err);
      return false;
    }
  });
}

/**
 * Handles Rust's `lockdown-expired` event cleanly:
 * resets cached monitor flags (Rust already stopped the polling thread) and
 * re-syncs so >24h manual sessions re-arm for their next chunk instead of
 * deactivating prematurely, while truly expired sessions deactivate cleanly.
 */
export function handleLockdownExpired(userId?: string): Promise<void> {
  return enqueueLockdownOp(async () => {
    resetLockdownMonitorState();
    await syncActiveLockdownStateInner(userId);
  });
}

// ─── Scheduled Lockdown Management ───────────────────────────────

export function updateSchedules(schedules: LockdownSchedule[]): Promise<void> {
  return enqueueLockdownOp(async () => {
    const activeUid = uid();
    await updateDoc(doc(db, "users", activeUid), {
      "lockdown.schedules": schedules,
    });
    await syncActiveLockdownStateInner(activeUid);
  });
}

export function syncActiveLockdownState(userId?: string): Promise<void> {
  return enqueueLockdownOp(() => syncActiveLockdownStateInner(userId));
}
