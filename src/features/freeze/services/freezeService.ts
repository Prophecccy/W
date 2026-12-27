import { db, auth, doc, getDoc, updateDoc, writeBatch } from "../../../shared/config/firebase";
import { FreezeState, FreezeHistoryEntry, FreezeReason, AUTO_FREEZE_THRESHOLD_DAYS } from "../types";
import { getToday, formatDate } from "../../../shared/utils/dateUtils";

function uid(): string {
  const u = auth.currentUser;
  if (!u) throw new Error("Not authenticated");
  return u.uid;
}

function userRef(userId: string) {
  return doc(db, "users", userId);
}

// ─── Default state ───────────────────────────────────────────────

const MAX_AUTO_FREEZE_GAP_DAYS = 365;

const DEFAULT_FREEZE: FreezeState = {
  active: false,
  startDate: null,
  endDate: null,
  reason: null,
  lastInteractionDate: "",
  history: [],
};

// ─── Read ────────────────────────────────────────────────────────

export async function getFreezeState(): Promise<FreezeState> {
  const userId = uid();
  const snap = await getDoc(userRef(userId));
  if (!snap.exists()) throw new Error("User doc not found");
  const data = snap.data();
  const fallbackToday = getToday(undefined, data?.settings?.dailyResetTime);
  const raw = (data.freeze ?? { ...DEFAULT_FREEZE, lastInteractionDate: data.lastActiveDate ?? fallbackToday }) as FreezeState;
  // Ensure history is always an array (Firestore may omit it on first activation)
  if (!Array.isArray(raw.history)) {
    raw.history = [];
  }
  return raw;
}

export async function isCurrentlyFrozen(): Promise<boolean> {
  const freeze = await getFreezeState();
  return freeze.active;
}

// ─── Activate ────────────────────────────────────────────────────

export async function activateFreeze(
  reason: FreezeReason,
  startDate?: string,
  resetTimeOverride?: string
): Promise<void> {
  const userId = uid();
  let resolvedResetTime = resetTimeOverride;
  if (!startDate && resolvedResetTime === undefined) {
    try {
      const snap = await getDoc(userRef(userId));
      if (snap.exists()) {
        resolvedResetTime = snap.data()?.settings?.dailyResetTime;
      }
    } catch {
      // Fall back to default reset time when doc read fails
    }
  }
  const effectiveStart = startDate ?? getToday(undefined, resolvedResetTime);

  await updateDoc(userRef(userId), {
    "freeze.active": true,
    "freeze.startDate": effectiveStart,
    "freeze.endDate": null,
    "freeze.reason": reason,
  });
}

// ─── Deactivate ──────────────────────────────────────────────────

export async function deactivateFreeze(resetTimeOverride?: string): Promise<void> {
  const userId = uid();
  const ref = userRef(userId);
  const { runTransaction } = await import("../../../shared/config/firebase");

  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) return;

    const data = snap.data();
    const today = getToday(undefined, resetTimeOverride ?? data?.settings?.dailyResetTime);
    const freeze = (data.freeze ?? null) as FreezeState | null;
    if (!freeze || !freeze.active || !freeze.startDate) return;

    // Calculate days frozen
    const start = new Date(freeze.startDate + "T12:00:00");
    const end = new Date(today + "T12:00:00");
    const daysCount = Math.max(0, Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)));

    const historyEntry: FreezeHistoryEntry = {
      startDate: freeze.startDate,
      endDate: today,
      reason: freeze.reason ?? "manual",
      daysCount,
    };

    const existingHistory = Array.isArray(freeze.history) ? freeze.history : [];
    const seen = new Set<string>();
    const dedupedHistory: FreezeHistoryEntry[] = [];
    for (const entry of existingHistory) {
      if (!entry) continue;
      const key = `${entry.startDate}|${entry.endDate}|${entry.reason}`;
      if (!seen.has(key)) {
        seen.add(key);
        dedupedHistory.push(entry);
      }
    }
    const newKey = `${historyEntry.startDate}|${historyEntry.endDate}|${historyEntry.reason}`;
    if (!seen.has(newKey)) {
      dedupedHistory.push(historyEntry);
    }

    transaction.update(ref, {
      "freeze.active": false,
      "freeze.startDate": null,
      "freeze.endDate": null,
      "freeze.reason": null,
      "freeze.lastInteractionDate": today,
      "freeze.history": dedupedHistory,
    });
  });
}

// ─── Auto-Freeze Detection ──────────────────────────────────────

/**
 * Checks if the user has been absent for ≥ AUTO_FREEZE_THRESHOLD_DAYS.
 * If so, retroactively activates freeze starting from `lastInteractionDate + 1`.
 *
 * Returns { triggered, frozenSince } so the UI can show WelcomeBack.
 */
let logQueue: string[] = [];
let isFlushing = false;

const MAX_FREEZE_DEBUG_LOG_BYTES = 65_536;

async function flushLogQueue() {
  if (isFlushing || logQueue.length === 0) return;
  if (
    !import.meta.env.DEV ||
    typeof window === "undefined" ||
    !(window as any).__TAURI_INTERNALS__
  ) {
    // Production & browser mode: never write unbounded debug logs to AppData
    logQueue = [];
    return;
  }
  isFlushing = true;
  try {
    const { writeTextFile, readTextFile, exists, BaseDirectory } = await import("@tauri-apps/plugin-fs");
    let windowLabel = "unknown";
    try {
      windowLabel = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label || "unknown";
    } catch {}
    const logFile = `w_freeze_${windowLabel}_debug.log`;
    const toWrite = logQueue.join("\n");
    logQueue = [];
    
    let currentLogs = "";
    try {
      if (await exists(logFile, { baseDir: BaseDirectory.AppData })) {
        currentLogs = await readTextFile(logFile, { baseDir: BaseDirectory.AppData });
      }
    } catch (e) {}
    
    let newLogs = currentLogs ? currentLogs + "\n" + toWrite : toWrite;
    if (newLogs.length > MAX_FREEZE_DEBUG_LOG_BYTES) {
      newLogs = newLogs.slice(-MAX_FREEZE_DEBUG_LOG_BYTES);
    }
    await writeTextFile(logFile, newLogs, { baseDir: BaseDirectory.AppData });
  } catch (e) {
    console.error("Failed to flush log queue:", e);
  } finally {
    isFlushing = false;
    if (logQueue.length > 0) {
      flushLogQueue().catch(() => {});
    }
  }
}

function logDebug(message: string) {
  console.log(message);
  const logLine = new Date().toISOString() + " [FREEZE]: " + message;
  logQueue.push(logLine);
  flushLogQueue().catch(() => {});
}

export async function checkAutoFreeze(
  lastInteractionDate: string,
  today: string
): Promise<{ triggered: boolean; frozenSince: string | null }> {
  logDebug(`checkAutoFreeze entry. lastInteractionDate: ${lastInteractionDate}, today: ${today}`);
  if (!lastInteractionDate || !today || lastInteractionDate === "Invalid Date" || today === "Invalid Date") {
    logDebug("Invalid dates on checkAutoFreeze entry, returning.");
    return { triggered: false, frozenSince: null };
  }

  // BUG 1: Freeze State Overwrite in Auto-Absence Conflict
  logDebug("checkAutoFreeze: Fetching freezeState...");
  const freezeState = await getFreezeState();
  logDebug(`checkAutoFreeze: freezeState fetched: ${JSON.stringify(freezeState)}`);
  if (freezeState.active) {
    logDebug("checkAutoFreeze: Freeze is already active, returning early.");
    return { triggered: false, frozenSince: null };
  }

  const lastDate = new Date(lastInteractionDate + "T12:00:00");
  const todayDate = new Date(today + "T12:00:00");
  if (isNaN(lastDate.getTime()) || isNaN(todayDate.getTime())) {
    logDebug("checkAutoFreeze: Invalid date parsed, returning early.");
    return { triggered: false, frozenSince: null };
  }

  const gapDays = Math.round(
    (todayDate.getTime() - lastDate.getTime()) / (1000 * 60 * 60 * 24)
  );
  logDebug(`checkAutoFreeze: gapDays calculated: ${gapDays} (AUTO_FREEZE_THRESHOLD_DAYS: ${AUTO_FREEZE_THRESHOLD_DAYS})`);

  if (gapDays < AUTO_FREEZE_THRESHOLD_DAYS) {
    return { triggered: false, frozenSince: null };
  }

  const userId = uid();
  const todayD = new Date(todayDate);
  const { collection, query, where, getDocs } = await import("../../../shared/config/firebase");
  const logsRef = collection(db, "users", userId, "logs");
  const yesterdayDate = new Date(todayD);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const gapEndStr = formatDate(yesterdayDate);

  // 1. Inspect actual log activity between lastInteractionDate and yesterday (cross-device activity check)
  logDebug(`checkAutoFreeze: Querying logs between ${lastInteractionDate} and ${gapEndStr}...`);
  const logsQuery = query(
    logsRef,
    where("date", ">=", lastInteractionDate),
    where("date", "<=", gapEndStr)
  );
  const existingLogsSnap = await getDocs(logsQuery);
  logDebug(`checkAutoFreeze: Logs query done. Count: ${existingLogsSnap.size}`);

  const activeDates = new Set<string>();
  const existingLogDates = new Set<string>();
  existingLogsSnap.forEach((doc) => {
    existingLogDates.add(doc.id);
    const data = doc.data();
    const hasActivity = !!(
      data.notes ||
      (data.habits && Object.values(data.habits).some((h: any) => h.completed || (h.value && h.value > 0)))
    );
    if (hasActivity) {
      activeDates.add(doc.id);
    }
  });

  // Also check today's log for activity
  try {
    const todayLogRef = doc(db, "users", userId, "logs", today);
    const todayLogSnap = await getDoc(todayLogRef);
    if (todayLogSnap.exists()) {
      const todayData = todayLogSnap.data();
      if (
        todayData.notes ||
        (todayData.habits && Object.values(todayData.habits).some((h: any) => h.completed || (h.value && h.value > 0)))
      ) {
        activeDates.add(today);
      }
    }
  } catch (e) {}

  // If activity exists on a date newer than lastInteractionDate, recompute actual gap
  let effectiveLastActive = lastInteractionDate;
  if (activeDates.size > 0) {
    const sortedActiveDates = Array.from(activeDates).sort();
    const latestActive = sortedActiveDates[sortedActiveDates.length - 1];
    if (latestActive > effectiveLastActive) {
      effectiveLastActive = latestActive;
    }
  }

  if (effectiveLastActive > lastInteractionDate) {
    logDebug(`checkAutoFreeze: Detected active logs on ${effectiveLastActive} (newer than ${lastInteractionDate}).`);
    const effectiveLastDate = new Date(effectiveLastActive + "T12:00:00");
    const realGapDays = Math.round((todayDate.getTime() - effectiveLastDate.getTime()) / (1000 * 60 * 60 * 24));

    // Self-heal lastActiveDate and freeze.lastInteractionDate on userDoc
    try {
      await updateDoc(userRef(userId), {
        lastActiveDate: effectiveLastActive,
        "freeze.lastInteractionDate": effectiveLastActive,
      });
    } catch (e) {
      logDebug(`checkAutoFreeze: Failed to self-heal lastActiveDate: ${e}`);
    }

    if (realGapDays < AUTO_FREEZE_THRESHOLD_DAYS) {
      logDebug(`checkAutoFreeze: Real gap (${realGapDays} days) is less than threshold (${AUTO_FREEZE_THRESHOLD_DAYS}). Bypassing false auto-freeze.`);
      return { triggered: false, frozenSince: null };
    }

    lastDate.setTime(effectiveLastDate.getTime());
  }

  // Auto-freeze retroactively: freeze started the day after last verified interaction
  const freezeStart = new Date(lastDate);
  freezeStart.setDate(freezeStart.getDate() + 1);
  const frozenSince = formatDate(freezeStart);

  // Write and commit retroactive log documents ONLY for dates that do not already exist
  // BEFORE activating freeze, so a batch failure never leaves freeze half-activated.
  // Cap placeholder-doc backfill at MAX_AUTO_FREEZE_GAP_DAYS to protect against CMOS clock jumps.
  let logDate = new Date(freezeStart);
  const minBackfillDate = new Date(todayD);
  minBackfillDate.setDate(minBackfillDate.getDate() - MAX_AUTO_FREEZE_GAP_DAYS);
  if (logDate < minBackfillDate) {
    logDebug(
      `checkAutoFreeze: Gap exceeds ${MAX_AUTO_FREEZE_GAP_DAYS} days; capping empty log backfill at ${formatDate(minBackfillDate)} (frozenSince preserved as ${frozenSince}).`
    );
    logDate = minBackfillDate;
  }

  logDebug(`checkAutoFreeze: Preparing batch writes for missing gap days...`);
  let batch = writeBatch(db);
  let batchCount = 0;

  while (logDate < todayD) {
    const logDateStr = formatDate(logDate);

    if (!activeDates.has(logDateStr) && !existingLogDates.has(logDateStr)) {
      const logDocRef = doc(db, "users", userId, "logs", logDateStr);

      // SECURITY: notes field is NEVER written to Firestore — local-only
      batch.set(logDocRef, {
        date: logDateStr,
        uid: userId,
        habits: {},
      });

      batchCount++;
      // Firestore writeBatch has a limit of 500 operations.
      if (batchCount >= 450) {
        logDebug(`checkAutoFreeze: Committing intermediate batch of ${batchCount} operations...`);
        await batch.commit();
        logDebug("checkAutoFreeze: Intermediate batch committed.");
        batch = writeBatch(db);
        batchCount = 0;
      }
    }

    logDate.setDate(logDate.getDate() + 1);
  }

  if (batchCount > 0) {
    logDebug(`checkAutoFreeze: Committing final batch of ${batchCount} operations...`);
    await batch.commit();
    logDebug("checkAutoFreeze: Final batch committed.");
  }

  logDebug(`checkAutoFreeze: Activating freeze. frozenSince: ${frozenSince}...`);
  await activateFreeze("auto_absence", frozenSince);

  logDebug("checkAutoFreeze: Finished successfully.");
  return { triggered: true, frozenSince };
}

// ─── Helpers ────────────────────────────────────────────────────

/**
 * Given a freeze state, check if a specific date falls within the frozen range.
 * Used by the gap processor to skip penalties.
 */
export function isDateFrozen(
  freeze: FreezeState,
  dateStr: string
): boolean {
  if (!freeze || !freeze.active || !freeze.startDate) return false;
  // Active freeze: any date >= startDate is frozen
  return dateStr >= freeze.startDate;
}

/**
 * Check frozen ranges from history + active range for a specific date.
 */
export function isDateInFreezeRange(
  freeze: FreezeState,
  dateStr: string
): boolean {
  if (!freeze) return false;
  // Check active freeze
  if (freeze.active && freeze.startDate && dateStr >= freeze.startDate) {
    return true;
  }

  // Check historical freeze entries
  for (const entry of (freeze.history ?? [])) {
    if (dateStr >= entry.startDate && dateStr <= entry.endDate) {
      return true;
    }
  }

  return false;
}

// ─── Update interaction date ─────────────────────────────────────

export async function updateInteractionDate(
  dateOverride?: string,
  resetTimeOverride?: string
): Promise<void> {
  try {
    const userId = uid();
    const today = dateOverride || getToday(undefined, resetTimeOverride);
    await updateDoc(userRef(userId), {
      lastActiveDate: today,
      "freeze.lastInteractionDate": today,
    });
  } catch {
    // Gracefully ignore if unauthenticated or offline
  }
}
