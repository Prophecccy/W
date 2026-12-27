import { auth, collection, db, doc, getDoc, getDocs, setDoc } from "../../../shared/config/firebase";
import { sanitizeText } from "../../../shared/utils/security";
import { DayOfWeek, DaySchedule, TimeBlock, TimetableSettingsDoc } from "../types";
import {
  findOverlappingBlock,
  getBlockDurationMinutes,
  getSortedBlocks,
  mergeFloorIntoDayBlocks,
} from "../utils/timetableUtils";

function uid(): string {
  const u = auth.currentUser;
  if (!u) throw new Error("Not authenticated");
  return u.uid;
}

function timetableRef() {
  return collection(db, "users", uid(), "timetable");
}

function dayDocRef(dayOfWeek: DayOfWeek) {
  return doc(db, "users", uid(), "timetable", `day_${dayOfWeek}`);
}

function settingsDocRef() {
  return doc(db, "users", uid(), "timetable", "settings");
}

function sanitizeBlocks(blocks: TimeBlock[]): TimeBlock[] {
  return getSortedBlocks(
    blocks
      .map((b, idx) => {
        const rawStart = Number.isFinite(b.startMin) ? Math.round(b.startMin) : 0;
        const rawEnd = Number.isFinite(b.endMin) ? Math.round(b.endMin) : 0;
        const startMin = ((rawStart % 1440) + 1440) % 1440;
        // Preserve explicit midnight 24:00 (1440) and post-midnight wraps (e.g. 00:30 = 30, 01:00 = 60)
        const endMin =
          rawEnd === 1440
            ? 1440
            : rawEnd === 0
              ? startMin > 0
                ? 1440
                : 0
              : rawEnd > 1440
                ? rawEnd % 1440 || 1440
                : Math.max(0, Math.min(1440, rawEnd));

        return {
          id: typeof b.id === "string" && b.id.trim() ? b.id : `blk_${Date.now()}_${idx}`,
          title: sanitizeText(b.title || "", 120),
          startMin,
          endMin,
          note: b.note ? sanitizeText(b.note, 400) : "",
          color: typeof b.color === "string" && /^#[0-9a-fA-F]{6}$/.test(b.color) ? b.color : "#5B8DEF",
        };
      })
      .filter((b) => b.title.length > 0 && getBlockDurationMinutes(b) > 0)
  );
}

function emitTimetableUpdated() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("w:timetable-updated"));
  }
}

export async function getAllDaySchedules(): Promise<Record<DayOfWeek, TimeBlock[]>> {
  const empty: Record<DayOfWeek, TimeBlock[]> = {
    0: [],
    1: [],
    2: [],
    3: [],
    4: [],
    5: [],
    6: [],
  };
  if (!auth.currentUser) return empty;

  const snap = await getDocs(timetableRef());
  snap.docs.forEach((d) => {
    const data = d.data() as Partial<DaySchedule>;
    if (typeof data.dayOfWeek === "number" && data.dayOfWeek >= 0 && data.dayOfWeek <= 6 && Array.isArray(data.blocks)) {
      empty[data.dayOfWeek as DayOfWeek] = getSortedBlocks(data.blocks);
    }
  });
  return empty;
}

export async function getDaySchedule(dayOfWeek: DayOfWeek): Promise<TimeBlock[]> {
  if (!auth.currentUser) return [];
  const snap = await getDoc(dayDocRef(dayOfWeek));
  if (!snap.exists()) return [];
  const data = snap.data() as Partial<DaySchedule>;
  return Array.isArray(data.blocks) ? getSortedBlocks(data.blocks) : [];
}

export async function saveDaySchedule(
  dayOfWeek: DayOfWeek,
  blocks: TimeBlock[],
  shouldEmit = true
): Promise<TimeBlock[]> {
  const cleaned = sanitizeBlocks(blocks);
  const payload: DaySchedule = {
    id: `day_${dayOfWeek}`,
    dayOfWeek,
    blocks: cleaned,
    updatedAt: Date.now(),
  };
  await setDoc(dayDocRef(dayOfWeek), payload);
  if (shouldEmit) emitTimetableUpdated();
  return cleaned;
}

export async function copyDayScheduleToDays(
  sourceBlocks: TimeBlock[],
  targetDays: DayOfWeek[]
): Promise<void> {
  const cleaned = sanitizeBlocks(sourceBlocks);
  const stamp = Date.now();
  for (let dIdx = 0; dIdx < targetDays.length; dIdx++) {
    const day = targetDays[dIdx];
    const cloned = cleaned.map((b, bIdx) => ({
      ...b,
      id: `blk_${day}_${dIdx}_${bIdx}_${stamp}`,
    }));
    await saveDaySchedule(day, cloned, false);
  }
  emitTimetableUpdated();
}

export async function applyFloorToDays(
  floor: Omit<TimeBlock, "id">,
  targetDays: DayOfWeek[],
  currentSchedules: Record<DayOfWeek, TimeBlock[]>
): Promise<Record<DayOfWeek, TimeBlock[]>> {
  const nextSchedules = { ...currentSchedules };
  const stamp = Date.now();
  for (let dIdx = 0; dIdx < targetDays.length; dIdx++) {
    const day = targetDays[dIdx];
    const existing = currentSchedules[day] || [];
    if (findOverlappingBlock(existing, floor.startMin, floor.endMin)) {
      continue;
    }
    const merged = mergeFloorIntoDayBlocks(
      existing,
      floor,
      `blk_${day}_${dIdx}_${stamp}`
    );
    nextSchedules[day] = await saveDaySchedule(day, merged, false);
  }
  emitTimetableUpdated();
  return nextSchedules;
}

export async function getTimetableSettings(): Promise<TimetableSettingsDoc> {
  if (!auth.currentUser) {
    return { id: "settings", notificationsEnabled: true, updatedAt: 0 };
  }
  const snap = await getDoc(settingsDocRef());
  if (!snap.exists()) {
    return { id: "settings", notificationsEnabled: true, updatedAt: 0 };
  }
  const data = snap.data() as Partial<TimetableSettingsDoc>;
  return {
    id: "settings",
    notificationsEnabled: data.notificationsEnabled ?? true,
    updatedAt: data.updatedAt ?? 0,
  };
}

export async function setTimetableNotificationsEnabled(enabled: boolean): Promise<void> {
  const payload: TimetableSettingsDoc = {
    id: "settings",
    notificationsEnabled: enabled,
    updatedAt: Date.now(),
  };
  await setDoc(settingsDocRef(), payload);
  emitTimetableUpdated();
}
