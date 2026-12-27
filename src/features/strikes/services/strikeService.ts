import { db, auth, doc, getDoc, updateDoc, runTransaction } from "../../../shared/config/firebase";
import { StrikeState, StrikeHistoryEntry, MAX_STRIKES } from "../types";
import { getToday } from "../../../shared/utils/dateUtils";

function uid(): string {
  const u = auth.currentUser;
  if (!u) throw new Error("Not authenticated");
  return u.uid;
}

function userRef(userId: string) {
  return doc(db, "users", userId);
}

// ─── Read ────────────────────────────────────────────────────────

export async function getStrikes(): Promise<StrikeState> {
  const userId = uid();
  const snap = await getDoc(userRef(userId));
  if (!snap.exists()) throw new Error("User doc not found");

  const data = snap.data();
  return (data.strikes ?? {
    current: 0,
    total: 0,
    lastStrikeDate: null,
    history: [],
  }) as StrikeState;
}

// ─── Add Strike ──────────────────────────────────────────────────

type OfflineStrikeEntry = {
  habitId: string;
  habitTitle: string;
  reason: "missed" | "manual" | "lockdown_violation" | "snoozed_high_stakes" | "limiter_exceeded";
  date: string;
  timestamp?: number;
};

let flushOfflinePromise: Promise<void> | null = null;

function offlineStrikeKey(strike: Partial<OfflineStrikeEntry>): string {
  return `${strike.habitId ?? ""}|${strike.date ?? ""}|${strike.reason ?? ""}|${strike.timestamp ?? ""}`;
}

function historyStrikeKey(strike: { habitId?: string; date?: string; reason?: string }): string {
  return `${strike.habitId ?? ""}|${strike.date ?? ""}|${strike.reason ?? ""}`;
}

function isMalformedOfflineStrike(strike: unknown): boolean {
  if (!strike || typeof strike !== "object") return true;
  const s = strike as Record<string, unknown>;
  return typeof s.habitId !== "string" || !s.habitId || typeof s.reason !== "string" || !s.reason;
}

function queueOfflineStrike(strike: { habitId: string; habitTitle: string; reason: string; date: string }) {
  if (typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem("w_offline_strikes");
    const parsed = raw ? JSON.parse(raw) : [];
    const queue = Array.isArray(parsed) ? parsed : [];
    const exists = queue.some(
      (s: any) => s.habitId === strike.habitId && s.date === strike.date && s.reason === strike.reason
    );
    if (!exists) {
      queue.push({ ...strike, timestamp: Date.now() });
      localStorage.setItem("w_offline_strikes", JSON.stringify(queue));
      console.info("[strikeService] Queued offline strike:", strike);
    }
  } catch (err) {
    console.error("[strikeService] Failed to queue offline strike:", err);
  }
}

export async function flushOfflineStrikes(): Promise<void> {
  if (typeof localStorage === "undefined" || (typeof navigator !== "undefined" && !navigator.onLine)) return;
  if (flushOfflinePromise) return flushOfflinePromise;

  const run = async () => {
    try {
      const raw = localStorage.getItem("w_offline_strikes");
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length === 0) return;

      console.info(`[strikeService] Flushing ${parsed.length} offline strikes...`);

      // Deduplicate against strikes.history before re-applying
      let existingKeys: Set<string>;
      try {
        const currentStrikes = await getStrikes();
        existingKeys = new Set(
          (Array.isArray(currentStrikes.history) ? currentStrikes.history : []).map((h) => historyStrikeKey(h))
        );
      } catch (err) {
        console.warn("[strikeService] Could not fetch strikes history before flush; retaining queue:", err);
        return;
      }

      const toRemove = new Set<string>();

      for (const strike of parsed as OfflineStrikeEntry[]) {
        const entryKey = offlineStrikeKey(strike);
        if (isMalformedOfflineStrike(strike)) {
          console.warn("[strikeService] Discarding malformed offline strike:", strike);
          toRemove.add(entryKey);
          continue;
        }

        const dedupKey = historyStrikeKey(strike);
        if (existingKeys.has(dedupKey)) {
          toRemove.add(entryKey);
          continue;
        }

        try {
          const result = await addStrike(strike.habitId, strike.habitTitle, strike.reason, strike.date);
          existingKeys.add(dedupKey);
          toRemove.add(entryKey);
          if (!result.added) {
            console.info("[strikeService] Offline strike resolved as no-op:", strike);
          }
        } catch (err: any) {
          // Keep failed entries so transient errors are never silently discarded
          console.warn("[strikeService] Retaining offline strike after flush error:", strike, err);
        }
      }

      // Re-read latest queue and diff so newly queued strikes during flush are never wiped
      const latestRaw = localStorage.getItem("w_offline_strikes");
      const latestParsed = latestRaw ? JSON.parse(latestRaw) : [];
      const latestQueue = Array.isArray(latestParsed) ? latestParsed : [];
      const remaining = latestQueue.filter((item: OfflineStrikeEntry) => !toRemove.has(offlineStrikeKey(item)));

      if (remaining.length > 0) {
        localStorage.setItem("w_offline_strikes", JSON.stringify(remaining));
      } else {
        localStorage.removeItem("w_offline_strikes");
        console.info("[strikeService] All offline strikes flushed successfully.");
      }
    } catch (err) {
      console.error("[strikeService] Error flushing offline strikes:", err);
    }
  };

  flushOfflinePromise = run().finally(() => {
    flushOfflinePromise = null;
  });
  return flushOfflinePromise;
}

export async function addStrike(
  habitId: string,
  habitTitle: string,
  reason: "missed" | "manual" | "lockdown_violation" | "snoozed_high_stakes" | "limiter_exceeded" = "missed",
  strikeDate?: string,
  resetTimeOverride?: string
): Promise<StrikeState & { added: boolean }> {
  const userId = uid();
  const ref = userRef(userId);

  try {
    let pendingNotification: { title: string; body: string } | null = null;

    const result = await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(ref);
      if (!snap.exists()) throw new Error("User doc not found");
      
      const userData = snap.data();
      const strikeSystemEnabled = userData.settings?.strikeSystemEnabled ?? true;
      const current = (userData.strikes ?? {
        current: 0,
        total: 0,
        lastStrikeDate: null,
        history: [],
      }) as StrikeState;

      // If user disabled the strike system in settings, never accrue strikes
      if (!strikeSystemEnabled) {
        return { ...current, added: false };
      }

      const resetTime = resetTimeOverride || userData.settings?.dailyResetTime;
      const today = getToday(undefined, resetTime);
      const dateToRecord = strikeDate || today;

      // Don't exceed max — they're already locked
      if (current.current >= MAX_STRIKES) return { ...current, added: false };

      const history = Array.isArray(current.history) ? current.history : [];
      // Deduplicate retries/concurrent triggers for the same habit, day, and reason (except explicit manual strikes).
      if (
        reason !== "manual" &&
        history.some((h) => h && h.habitId === habitId && h.date === dateToRecord && h.reason === reason)
      ) {
        return { ...current, added: false };
      }

      const entry: StrikeHistoryEntry = {
        habitId,
        habitTitle,
        reason,
        date: dateToRecord,
        timestamp: Date.now(),
      };

      const newCurrent = Math.min(current.current + 1, MAX_STRIKES);
      const updatedHistory = [...history, entry];

      transaction.update(ref, {
        "strikes.current": newCurrent,
        "strikes.total": current.total + 1,
        "strikes.lastStrikeDate": today,
        "strikes.history": updatedHistory,
      });

      // Capture notification payload to fire AFTER transaction commits
      const settings = userData.settings;
      if (settings?.notifications) {
        if (newCurrent === MAX_STRIKES && settings.lockoutAlert) {
          pendingNotification = {
            title: "⚠️ APP LOCKED",
            body: "You have reached 5 strikes. A punishment is required to regain access.",
          };
        } else if ((newCurrent === 3 || newCurrent === 4) && settings.strikeWarnings) {
          pendingNotification = {
            title: "🚨 STRIKE WARNING",
            body: `You've accrued ${newCurrent}/${MAX_STRIKES} strikes. Be careful!`,
          };
        }
      }

      return {
        current: newCurrent,
        total: current.total + 1,
        lastStrikeDate: today,
        history: updatedHistory,
        added: true,
      };
    });

    if (pendingNotification) {
      const { title, body } = pendingNotification;
      import("../../../shared/services/notificationService")
        .then(({ sendNotification }) => sendNotification(title, body).catch(() => {}))
        .catch(() => {});
    }

    return result;
  } catch (err: any) {
    console.error("[strikeService] addStrike transaction failed, checking offline status:", err);
    if ((typeof navigator !== "undefined" && !navigator.onLine) || err?.code === "unavailable" || err?.message?.includes("offline")) {
      const today = getToday(undefined, resetTimeOverride);
      queueOfflineStrike({ habitId, habitTitle, reason, date: strikeDate || today });
    }
    throw err;
  }
}

// ─── Reset (after punishment) ────────────────────────────────────

export async function resetStrikes(): Promise<void> {
  const userId = uid();
  const snap = await getDoc(userRef(userId));
  const userData = snap.exists() ? snap.data() : null;
  const resetTime = userData?.settings?.dailyResetTime;
  const today = getToday(undefined, resetTime);

  await updateDoc(userRef(userId), {
    "strikes.current": 0,
    "lastActiveDate": today,
  });
}

// ─── Remove Limiter Strike (undo) ────────────────────────────────
export async function removeLimiterStrike(habitId: string): Promise<void> {
  const userId = uid();
  const ref = userRef(userId);

  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) return;
    
    const userData = snap.data();
    const resetTime = userData.settings?.dailyResetTime;
    const today = getToday(undefined, resetTime);

    const current = (userData.strikes ?? {
      current: 0,
      total: 0,
      lastStrikeDate: null,
      history: [],
    }) as StrikeState;

    if (current.current === 0) return;

    // Find the last strike in history for this habit on this day with reason "limiter_exceeded"
    const history = Array.isArray(current.history) ? current.history : [];
    const idx = [...history].reverse().findIndex(
      (s) => s.habitId === habitId && s.date === today && s.reason === "limiter_exceeded"
    );

    if (idx === -1) return;

    // Real index in the original history array
    const realIdx = history.length - 1 - idx;
    const newHistory = [...history];
    newHistory.splice(realIdx, 1);

    const newCurrent = Math.max(0, current.current - 1);
    const newTotal = Math.max(0, current.total - 1);
    const newLastStrikeDate = newHistory.reduce<string | null>((latest, entry) => {
      if (!entry?.date) return latest;
      if (!latest || entry.date > latest) return entry.date;
      return latest;
    }, null);

    transaction.update(ref, {
      "strikes.current": newCurrent,
      "strikes.total": newTotal,
      "strikes.lastStrikeDate": newLastStrikeDate,
      "strikes.history": newHistory,
    });
  });
}

// ─── Query ───────────────────────────────────────────────────────

export async function isLockedOut(): Promise<boolean> {
  const strikes = await getStrikes();
  return strikes.current >= MAX_STRIKES;
}
