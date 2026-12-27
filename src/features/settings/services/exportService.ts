import { db, auth, collection, getDocs } from "../../../shared/config/firebase";
import { getEncryptionPolicy } from "../../../shared/utils/encryptionPolicy";
import { computePayloadSha256 } from "../../../shared/utils/integrity";
import { sealBackupPayloadIfEnabled } from "./backupService";
import { getUserDoc } from "../../auth/services/userService";
import { getLocalNoteHistory } from "../../logs/services/localLogService";
import { isTauri } from "../../../shared/utils/tauri";

// ─── Helpers ────────────────────────────────────────────────────

function uid(): string {
  const u = auth.currentUser;
  if (!u) throw new Error("Not authenticated");
  return u.uid;
}

async function getAllCollectionData(collectionName: string): Promise<Record<string, unknown>[]> {
  const ref = collection(db, "users", uid(), collectionName);
  const snap = await getDocs(ref);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// ─── Export JSON ────────────────────────────────────────────────

export async function exportJSON(): Promise<boolean> {
  const userId = uid();
  const rawUserDoc = await getUserDoc(userId);
  const userDoc = rawUserDoc ? { ...rawUserDoc } : rawUserDoc;
  if (userDoc?.settings && typeof userDoc.settings === "object") {
    const { groqApiKey: _stripped, ...safeSettings } = userDoc.settings;
    userDoc.settings = safeSettings as typeof userDoc.settings;
  }
  const habits = await getAllCollectionData("habits");
  const todos = await getAllCollectionData("todos");
  const logs = await getAllCollectionData("logs");
  const groups = await getAllCollectionData("groups");
  const stickyNotes = await getAllCollectionData("sticky-notes");
  const timetable = await getAllCollectionData("timetable");
  const dailyNotes = await getLocalNoteHistory();

  const exportedAt = new Date().toISOString();
  const unsigned = {
    exportedAt,
    user: userDoc,
    habits,
    todos,
    logs,
    groups,
    "sticky-notes": stickyNotes,
    timetable,
    dailyNotes,
  };
  const data = getEncryptionPolicy(userId).backupEncrypted
    ? await sealBackupPayloadIfEnabled(userId, unsigned, exportedAt)
    : { ...unsigned, integritySha256: await computePayloadSha256(unsigned) };

  const json = JSON.stringify(data, null, 2);
  const now = new Date();
  const datePart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const filename = `w_export_${datePart}.json`;
  return await saveFileAs(json, filename, "application/json", "json");
}

// ─── Export CSV ──────────────────────────────────────────────────

export async function exportCSV(): Promise<boolean> {
  const habits = await getAllCollectionData("habits");
  const todos = await getAllCollectionData("todos");
  const logs = await getAllCollectionData("logs");
  const timetable = await getAllCollectionData("timetable");

  const sections: string[] = [];

  // ── Habits CSV ─────────────────────────────────────────────────
  if (habits.length > 0) {
    const habitHeaders = ["id", "title", "description", "type", "period", "level", "currentStreak", "longestStreak", "totalCompletions", "isActive", "color", "group"];
    const habitRows = habits.map((h) =>
      habitHeaders.map((key) => escapeCSV(String(h[key] ?? ""))).join(",")
    );
    sections.push("=== HABITS ===");
    sections.push(habitHeaders.join(","));
    sections.push(...habitRows);
    sections.push("");
  }

  // ── Todos CSV ──────────────────────────────────────────────────
  if (todos.length > 0) {
    const todoHeaders = ["id", "title", "type", "status", "color", "deadline", "completedAt", "createdAt"];
    const todoRows = todos.map((t) =>
      todoHeaders.map((key) => escapeCSV(String(t[key] ?? ""))).join(",")
    );
    sections.push("=== TODOS ===");
    sections.push(todoHeaders.join(","));
    sections.push(...todoRows);
    sections.push("");
  }

  // ── Logs CSV ───────────────────────────────────────────────────
  const dailyNotes = await getLocalNoteHistory();
  const dateToNotes: Record<string, string> = {};
  dailyNotes.forEach(n => {
    if (n.date && n.notes) {
      dateToNotes[n.date] = n.notes;
    }
  });

  if (logs.length > 0 || dailyNotes.length > 0) {
    const logHeaders = ["date", "notes", "habitId", "habitTitle", "value", "target", "completed"];
    const logRows: string[] = [];

    const habitIdToTitle: Record<string, string> = {};
    habits.forEach((h) => {
      if (h.id && h.title) {
        habitIdToTitle[String(h.id)] = String(h.title);
      }
    });

    const logByDate = new Map<string, Record<string, any>>();
    const allDates = new Set<string>();
    logs.forEach(l => {
      if (l.date) {
        const d = String(l.date);
        allDates.add(d);
        logByDate.set(d, l);
      }
    });
    Object.keys(dateToNotes).forEach(d => allDates.add(d));

    const sortedDates = Array.from(allDates).sort((a, b) => b.localeCompare(a));

    sortedDates.forEach((date) => {
      const notes = dateToNotes[date] || "";
      const matchedLog = logByDate.get(date);
      const habitsMap = (matchedLog?.habits as Record<string, any>) ?? {};
      const habitKeys = Object.keys(habitsMap);

      if (habitKeys.length === 0) {
        logRows.push([
          escapeCSV(date),
          escapeCSV(notes),
          "",
          "",
          "",
          "",
          ""
        ].join(","));
      } else {
        habitKeys.forEach((habitId) => {
          const entry = habitsMap[habitId] ?? {};
          const title = habitIdToTitle[habitId] ?? "Unknown Habit";
          const val = entry.value !== undefined ? String(entry.value) : "";
          const target = entry.target !== undefined ? String(entry.target) : "";
          const completed = entry.completed !== undefined ? String(entry.completed) : "false";

          logRows.push([
            escapeCSV(date),
            escapeCSV(notes),
            escapeCSV(habitId),
            escapeCSV(title),
            escapeCSV(val),
            escapeCSV(target),
            escapeCSV(completed),
          ].join(","));
        });
      }
    });

    sections.push("=== DAILY LOGS ===");
    sections.push(logHeaders.join(","));
    sections.push(...logRows);
    sections.push("");
  }

  // ── Timetable CSV ──────────────────────────────────────────────
  if (timetable.length > 0) {
    const ttHeaders = ["id", "dayOfWeek", "blockId", "title", "startMin", "endMin", "note", "color", "notificationsEnabled"];
    const ttRows: string[] = [];

    for (const entry of timetable) {
      if (Array.isArray(entry.blocks) && entry.blocks.length > 0) {
        for (const blk of entry.blocks as Array<Record<string, unknown>>) {
          ttRows.push([
            escapeCSV(String(entry.id ?? "")),
            escapeCSV(String(entry.dayOfWeek ?? "")),
            escapeCSV(String(blk.id ?? "")),
            escapeCSV(String(blk.title ?? "")),
            escapeCSV(String(blk.startMin ?? "")),
            escapeCSV(String(blk.endMin ?? "")),
            escapeCSV(String(blk.note ?? "")),
            escapeCSV(String(blk.color ?? "")),
            "",
          ].join(","));
        }
      } else if (entry.id === "settings" || entry.notificationsEnabled !== undefined) {
        ttRows.push([
          escapeCSV(String(entry.id ?? "")),
          "",
          "",
          "",
          "",
          "",
          "",
          "",
          escapeCSV(String(entry.notificationsEnabled ?? "")),
        ].join(","));
      }
    }

    if (ttRows.length > 0) {
      sections.push("=== TIMETABLE ===");
      sections.push(ttHeaders.join(","));
      sections.push(...ttRows);
    }
  }

  const csv = sections.join("\n");
  const now = new Date();
  const datePart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const filename = `w_export_${datePart}.csv`;
  return await saveFileAs(csv, filename, "text/csv", "csv");
}

// ─── Utilities ──────────────────────────────────────────────────

const CSV_FORMULA_PREFIX_REGEX = /^[\s\u0000]*[=+\-@\t\r]/;

export function escapeCSV(value: string): string {
  const withoutNulls = value.replace(/\0/g, "");
  const safe = CSV_FORMULA_PREFIX_REGEX.test(withoutNulls)
    ? `'${withoutNulls}`
    : withoutNulls;
  if (safe.includes(",") || safe.includes('"') || safe.includes("\n") || safe.includes("\r")) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

async function saveFileAs(content: string, filename: string, mimeType: string, ext: string): Promise<boolean> {
  if (!isTauri()) {
    triggerDownload(content, filename, mimeType);
    return true;
  }

  const { save } = await import("@tauri-apps/plugin-dialog");
  const { writeTextFile } = await import("@tauri-apps/plugin-fs");

  const filePath = await save({
    defaultPath: filename,
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });

  if (filePath) {
    await writeTextFile(filePath, content);
    return true;
  }
  return false;
}

function triggerDownload(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
