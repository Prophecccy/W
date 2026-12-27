import { db, auth, collection, doc, getDocs, getDoc, addDoc, updateDoc, deleteDoc, query, where, orderBy, writeBatch } from "../../../shared/config/firebase";
import { sanitizeText } from "../../../shared/utils/security";
import { Habit } from "../types";
import { isHabitEnded } from "../utils/scheduleEngine";
import { isTauri } from "../../../shared/utils/tauri";

async function notifyHabitUpdated(habitId?: string, action: string = "create") {
  if (isTauri()) {
    try {
      const { emit } = await import("@tauri-apps/api/event");
      await emit("widget-habit-updated", { habitId, action });
    } catch (e) {
      console.warn("Failed to emit widget-habit-updated:", e);
    }
  }
}

function uid(): string {
  const u = auth.currentUser;
  if (!u) throw new Error("Not authenticated");
  return u.uid;
}

function habitsRef(userId: string) {
  return collection(db, "users", userId, "habits");
}

// ─── Create ─────────────────────────────────────────────────────

export async function createHabit(
  habitData: Omit<Habit, "id" | "uid">
): Promise<Habit> {
  const userId = uid();
  const createdAt = Date.now();
  const sanitizedData = {
    ...habitData,
    title: sanitizeText(habitData.title, 100),
    description: habitData.description ? sanitizeText(habitData.description, 500) : "",
  };
  const ref = await addDoc(habitsRef(userId), {
    ...sanitizedData,
    uid: userId,
    createdAt,
  });
  await notifyHabitUpdated(ref.id, "create");
  return { ...sanitizedData, id: ref.id, uid: userId, createdAt } as Habit;
}

// ─── Read ────────────────────────────────────────────────────────

/**
 * Fetches all active habits.
 * NOTE: Requires Firestore composite index: isActive ASC, order ASC
 */
export async function getHabits(): Promise<Habit[]> {
  const userId = uid();
  const q = query(
    habitsRef(userId),
    where("isActive", "==", true),
    orderBy("order", "asc")
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() } as Habit))
    .filter((h) => !h.isArchived);
}

export async function getHabitById(habitId: string): Promise<Habit | null> {
  const userId = uid();
  const docRef = doc(db, "users", userId, "habits", habitId);
  const snap = await getDoc(docRef);
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() } as Habit;
}

// ─── Update ──────────────────────────────────────────────────────

/** Editable fields: title, description, icon, color only. Period/type/metric locked. */
export type EditableHabitFields = Pick<Habit, "title" | "description" | "icon" | "color">;

export async function updateHabit(
  habitId: string,
  updates: Partial<Habit>
): Promise<void> {
  const userId = uid();
  const docRef = doc(db, "users", userId, "habits", habitId);
  const sanitizedUpdates: Partial<Habit> = { ...updates };
  delete sanitizedUpdates.id;
  delete sanitizedUpdates.uid;
  delete sanitizedUpdates.createdAt;
  delete sanitizedUpdates.period;
  delete sanitizedUpdates.type;
  if (typeof sanitizedUpdates.title === "string") {
    sanitizedUpdates.title = sanitizeText(sanitizedUpdates.title, 100);
  }
  if (typeof sanitizedUpdates.description === "string") {
    sanitizedUpdates.description = sanitizeText(sanitizedUpdates.description, 500);
  }
  await updateDoc(docRef, sanitizedUpdates as { [x: string]: any });
  await notifyHabitUpdated(habitId, "update");
}

// ─── Archive ─────────────────────────────────────────────────────

const archivingExpiredIds = new Set<string>();

export async function archiveHabit(habitId: string): Promise<void> {
  const userId = uid();
  const docRef = doc(db, "users", userId, "habits", habitId);
  await updateDoc(docRef, {
    isActive: false,
    isArchived: true,
    archivedAt: Date.now(),
  });
  await notifyHabitUpdated(habitId, "archive");
}

/**
 * Automatically archives active habits whose fixed endpoint endDate has passed (`todayStr > endDate`).
 * Uses an in-flight guard so concurrent UI listeners do not issue duplicate writes.
 */
export async function archiveExpiredEndpointHabits(
  habits: Habit[],
  todayStr: string
): Promise<string[]> {
  const expired = habits.filter(
    (h) =>
      h.isActive &&
      !h.isArchived &&
      isHabitEnded(h, todayStr) &&
      !archivingExpiredIds.has(h.id)
  );
  if (expired.length === 0) return [];

  expired.forEach((h) => archivingExpiredIds.add(h.id));
  try {
    const userId = uid();
    const now = Date.now();
    const batch = writeBatch(db);
    for (const h of expired) {
      batch.update(doc(db, "users", userId, "habits", h.id), {
        isActive: false,
        isArchived: true,
        archivedAt: now,
      });
    }
    await batch.commit();
    await Promise.allSettled(expired.map((h) => notifyHabitUpdated(h.id, "archive")));
    return expired.map((h) => h.id);
  } catch (err) {
    console.warn("[habitService] Failed to auto-archive expired endpoint habits:", err);
    return [];
  } finally {
    expired.forEach((h) => archivingExpiredIds.delete(h.id));
  }
}

// ─── Delete ──────────────────────────────────────────────────────

export async function deleteHabit(habitId: string): Promise<void> {
  const userId = uid();
  const docRef = doc(db, "users", userId, "habits", habitId);
  await deleteDoc(docRef);
  await notifyHabitUpdated(habitId, "delete");
}

// ─── Reorder ─────────────────────────────────────────────────────

/** Batch-updates the `order` field for a list of habit IDs in the given array order. */
export async function reorderHabits(habitIds: string[]): Promise<void> {
  const userId = uid();
  const batch = writeBatch(db);
  habitIds.forEach((habitId, index) => {
    const docRef = doc(db, "users", userId, "habits", habitId);
    batch.update(docRef, { order: index });
  });
  await batch.commit();
}
