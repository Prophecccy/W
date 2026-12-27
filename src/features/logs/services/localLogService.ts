import { get, set, del, keys, getMany } from "idb-keyval";
import { auth } from "../../../shared/config/firebase";
import { HabitLog } from "../../habits/types";
import {
  initEncryptionKey,
  encryptNote,
  encryptDualNote,
  decryptAnyNote,
  isAnyEncryptedRecord,
  getActiveVaultDek,
  hasActiveVaultDek,
  type AnyEncryptedPayload,
} from "../../../shared/utils/noteCrypto";
import { getEncryptionPolicy, getStoredVaultEnvelope } from "../../../shared/utils/encryptionPolicy";
import { isDualEncryptedPayload } from "../../../shared/utils/vaultCrypto";
import { sanitizeText, validateIsoDate } from "../../../shared/utils/security";
import { isTauri, withTimeout } from "../../../shared/utils/tauri";

const LEGACY_NOTE_KEY_PREFIX = "note_record_";
const LEGACY_NOTE_KEY_REGEX = /^note_record_(\d{4}-\d{2}-\d{2})$/;
const NOTES_DIR = "notes";

function getSafeUid(): string {
  const raw = auth.currentUser?.uid || "local_user";
  return raw.replace(/[^A-Za-z0-9_-]/g, "_");
}

function getScopedNotePrefix(): string {
  return `note_record_${getSafeUid()}_`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getScopedNoteKeyRegex(): RegExp {
  return new RegExp(`^${escapeRegExp(getScopedNotePrefix())}(\\d{4}-\\d{2}-\\d{2})$`);
}

function getScopedNoteKey(date: string): string {
  return `${getScopedNotePrefix()}${date}`;
}

function getScopedDiskDir(): string {
  return `${NOTES_DIR}/${getSafeUid()}`;
}

function getNoteAadContext(date: string): string {
  return `note:${getSafeUid()}:${date}`;
}

// ─── Native Disk Helpers (Tauri $APPDATA/notes/<uid>/) ────────────

async function saveNoteToDisk(date: string, record: LocalNoteRecord): Promise<boolean> {
  if (!isTauri() || !validateIsoDate(date)) return false;
  try {
    const { writeTextFile, mkdir, exists, BaseDirectory } = await import("@tauri-apps/plugin-fs");
    const scopedDir = getScopedDiskDir();
    if (!(await exists(scopedDir, { baseDir: BaseDirectory.AppData }))) {
      await mkdir(scopedDir, { baseDir: BaseDirectory.AppData, recursive: true });
    }
    const filePath = `${scopedDir}/${date}.json`;
    await writeTextFile(filePath, JSON.stringify(record), { baseDir: BaseDirectory.AppData });
    return true;
  } catch (err) {
    console.warn(`[localLogService] Failed to mirror note ${date} to disk:`, err);
    return false;
  }
}

async function readNoteFromDisk(date: string): Promise<LocalNoteRecord | null> {
  if (!isTauri() || !validateIsoDate(date)) return null;
  try {
    const { readTextFile, exists, remove, BaseDirectory } = await import("@tauri-apps/plugin-fs");
    const scopedPath = `${getScopedDiskDir()}/${date}.json`;
    if (await exists(scopedPath, { baseDir: BaseDirectory.AppData })) {
      const content = await readTextFile(scopedPath, { baseDir: BaseDirectory.AppData });
      return JSON.parse(content) as LocalNoteRecord;
    }
    // One-time migration fallback from legacy unscoped disk path
    const legacyPath = `${NOTES_DIR}/${date}.json`;
    if (await exists(legacyPath, { baseDir: BaseDirectory.AppData })) {
      const content = await readTextFile(legacyPath, { baseDir: BaseDirectory.AppData });
      const parsed = JSON.parse(content) as LocalNoteRecord;
      const saved = await saveNoteToDisk(date, parsed);
      if (saved) {
        await remove(legacyPath, { baseDir: BaseDirectory.AppData }).catch((err) => {
          console.warn(`[localLogService] Failed to delete migrated legacy disk note ${legacyPath}:`, err);
        });
      }
      return parsed;
    }
  } catch (err) {
    console.warn(`[localLogService] Failed to read note ${date} from disk:`, err);
  }
  return null;
}

async function readAllNotesFromDisk(): Promise<LocalNoteRecord[]> {
  if (!isTauri()) return [];
  try {
    const { readDir, readTextFile, exists, remove, BaseDirectory } = await import("@tauri-apps/plugin-fs");
    const records: LocalNoteRecord[] = [];
    const seenDates = new Set<string>();

    const scopedDir = getScopedDiskDir();
    if (await exists(scopedDir, { baseDir: BaseDirectory.AppData })) {
      const entries = await readDir(scopedDir, { baseDir: BaseDirectory.AppData });
      for (const entry of entries) {
        const match = entry.name?.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
        if (!match || !validateIsoDate(match[1])) continue;
        try {
          const content = await readTextFile(`${scopedDir}/${entry.name}`, { baseDir: BaseDirectory.AppData });
          const parsed = JSON.parse(content) as LocalNoteRecord;
          if (parsed && parsed.date && validateIsoDate(parsed.date)) {
            records.push(parsed);
            seenDates.add(parsed.date);
          }
        } catch (e) {
          console.warn(`[localLogService] Corrupted disk note file ${entry.name}:`, e);
        }
      }
    }

    // Migrate any legacy unscoped disk notes in $APPDATA/notes/YYYY-MM-DD.json
    if (await exists(NOTES_DIR, { baseDir: BaseDirectory.AppData })) {
      const legacyEntries = await readDir(NOTES_DIR, { baseDir: BaseDirectory.AppData });
      for (const entry of legacyEntries) {
        const match = entry.name?.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
        if (!match || !validateIsoDate(match[1])) continue;
        const legacyPath = `${NOTES_DIR}/${entry.name}`;
        if (seenDates.has(match[1])) {
          await remove(legacyPath, { baseDir: BaseDirectory.AppData }).catch(() => {});
          continue;
        }
        try {
          const content = await readTextFile(legacyPath, { baseDir: BaseDirectory.AppData });
          const parsed = JSON.parse(content) as LocalNoteRecord;
          if (parsed && parsed.date && validateIsoDate(parsed.date)) {
            const saved = await saveNoteToDisk(parsed.date, parsed);
            records.push(parsed);
            seenDates.add(parsed.date);
            if (saved) {
              await remove(legacyPath, { baseDir: BaseDirectory.AppData }).catch((err) => {
                console.warn(`[localLogService] Failed to delete migrated legacy disk note ${legacyPath}:`, err);
              });
            }
          }
        } catch {
          /* ignore */
        }
      }
    }

    return records;
  } catch (err) {
    console.warn("[localLogService] Failed to scan disk notes directory:", err);
    return [];
  }
}

export interface LocalNoteRecord {
  date: string;          // YYYY-MM-DD
  notes: string;         // plaintext (empty string when encrypted)
  sync_pending: boolean; // Flag to indicate backup to GDrive is pending
  updatedAt: number;     // Millisecond timestamp
  /** Layer 6: AES-256-GCM (v2) or dual-layer AES-256-GCM + XChaCha20-Poly1305 (v3) encrypted payload */
  encrypted?: AnyEncryptedPayload;
}

// ─── Internal Helpers ───────────────────────────────────────────

let noteWriteChain: Promise<unknown> = Promise.resolve();

function withNoteWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = noteWriteChain.then(fn, fn);
  noteWriteChain = next.catch(() => {});
  return next;
}

function emitNoteEncryptionIssue(
  type: "w:vault-unlock-required" | "w:vault-decrypt-failed",
  date: string
): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    const uid = auth.currentUser?.uid || "local_user";
    window.dispatchEvent(
      new CustomEvent(type, {
        detail: {
          uid,
          source: "notes",
          date,
          vaultEnvelope: getStoredVaultEnvelope(uid),
        },
      })
    );
  } catch {
    // ignore minimal test window stubs
  }
}

async function buildEncryptedRecord(
  date: string,
  content: string,
  syncPending: boolean,
  updatedAtMs?: number,
  forceDualLayer?: boolean
): Promise<LocalNoteRecord> {
  const cleanContent = sanitizeText(content);
  const timestamp = updatedAtMs || Date.now();
  const uid = auth.currentUser?.uid || "local_user";
  const policy = getEncryptionPolicy(uid);
  const useDualLayer = forceDualLayer !== undefined ? forceDualLayer : policy.localNotesDualLayer;

  if (useDualLayer) {
    // Fail closed: never silently fall back to plaintext when v3 dual-layer is enabled
    const payload = await encryptDualNote(cleanContent, getNoteAadContext(date), "notes");
    return {
      date,
      notes: "",
      sync_pending: syncPending,
      updatedAt: timestamp,
      encrypted: payload,
    };
  }

  await initEncryptionKey().catch(() => {});
  const payload = await encryptNote(cleanContent, getNoteAadContext(date));

  if (payload) {
    return {
      date,
      notes: "",
      sync_pending: syncPending,
      updatedAt: timestamp,
      encrypted: payload,
    };
  }

  // Fail closed when Vault Protection is active; preserve legacy fallback only in standard mode
  if (policy.vaultEnabled || policy.localDbEncrypted) {
    throw new Error("[localLogService] Encryption key unavailable; refusing plaintext note write while Vault is enabled.");
  }

  return {
    date,
    notes: cleanContent,
    sync_pending: syncPending,
    updatedAt: timestamp,
  };
}

async function readAndDecryptByDate(date: string): Promise<LocalNoteRecord | null> {
  if (!validateIsoDate(date)) return null;
  await initEncryptionKey().catch(() => {});

  const scopedKey = getScopedNoteKey(date);
  let raw: LocalNoteRecord | null | undefined = await get<LocalNoteRecord>(scopedKey);

  // Lazy migration from legacy unscoped note_record_YYYY-MM-DD
  if (!raw) {
    const legacyKey = `${LEGACY_NOTE_KEY_PREFIX}${date}`;
    const legacyRaw = await get<LocalNoteRecord>(legacyKey);
    if (legacyRaw) {
      raw = legacyRaw;
      await set(scopedKey, legacyRaw).catch(() => {});
      await del(legacyKey).catch(() => {});
    }
  }

  // Fallback to native OS disk ($APPDATA/notes/<uid>/)
  if (!raw && isTauri()) {
    raw = await withTimeout(
      readNoteFromDisk(date),
      3000,
      "localLogService.readNoteFromDisk"
    ).catch((err) => {
      console.warn(`[localLogService] Timed out or failed reading note ${date} from disk:`, err);
      return null;
    });
    if (raw) {
      await set(scopedKey, raw).catch(() => {});
    }
  }

  if (!raw) return null;

  if (isAnyEncryptedRecord(raw)) {
    const plaintext = await decryptAnyNote(raw.encrypted!, getNoteAadContext(date), "notes");
    if (plaintext !== null) {
      return { ...raw, notes: plaintext };
    }
    if (raw.notes && raw.notes.trim() !== "") {
      return raw;
    }
    if (isDualEncryptedPayload(raw.encrypted) && !hasActiveVaultDek()) {
      emitNoteEncryptionIssue("w:vault-unlock-required", date);
    } else {
      emitNoteEncryptionIssue("w:vault-decrypt-failed", date);
    }
    console.warn(`[localLogService] Decryption failed for ${scopedKey}. Note is unrecoverable locally.`);
    return { ...raw, notes: "" };
  }

  if (raw.notes && raw.notes.trim() !== "") {
    reEncryptLegacyRecord(scopedKey, raw).catch(() => {});
  }

  return raw;
}

async function reEncryptLegacyRecord(
  key: string,
  record: LocalNoteRecord
): Promise<void> {
  const uid = auth.currentUser?.uid || "local_user";
  const policy = getEncryptionPolicy(uid);
  const payload = policy.localNotesDualLayer
    ? await encryptDualNote(record.notes, getNoteAadContext(record.date), "notes").catch(() => null)
    : await encryptNote(record.notes, getNoteAadContext(record.date));
  if (!payload) return;

  // Ensure the record wasn't modified while encrypting asynchronously
  const latest = await get<LocalNoteRecord>(key);
  if (!latest || latest.updatedAt !== record.updatedAt || isAnyEncryptedRecord(latest)) {
    return;
  }

  const updated: LocalNoteRecord = {
    ...latest,
    notes: "",
    encrypted: payload,
  };
  await set(key, updated);
  saveNoteToDisk(record.date, updated).catch(() => {});
  console.info(`[localLogService] Re-encrypted legacy record: ${key}`);
}

// ─── Public API ──────────────────────────────────────────────────

export async function saveLocalNote(
  date: string,
  content: string,
  updatedAtMs?: number
): Promise<void> {
  if (!validateIsoDate(date)) {
    throw new Error(`Invalid note date format: "${date}"`);
  }
  return withNoteWriteLock(async () => {
    const key = getScopedNoteKey(date);
    const existingRaw = await get<LocalNoteRecord>(key);
    if (existingRaw && isAnyEncryptedRecord(existingRaw) && (!existingRaw.notes || existingRaw.notes.trim() === "")) {
      const existingPlain = await decryptAnyNote(existingRaw.encrypted!, getNoteAadContext(date), "notes");
      if (existingPlain === null) {
        throw new Error("[localLogService] Existing encrypted note could not be decrypted; refusing overwrite.");
      }
    }
    const record = await buildEncryptedRecord(date, content, true, updatedAtMs);

    await set(key, record);
    saveNoteToDisk(date, record).catch(() => {});

    try {
      const { updateInteractionDate } = await import("../../freeze/services/freezeService");
      updateInteractionDate(date).catch(() => {});
    } catch {}

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("w:note-saved", {
          detail: { date, notes: content, sync_pending: true },
        })
      );
    }
  });
}

export async function saveDownloadedNote(
  date: string,
  content: string,
  remoteModifiedTimeMs?: number
): Promise<void> {
  if (!validateIsoDate(date)) {
    throw new Error(`Invalid note date format: "${date}"`);
  }
  return withNoteWriteLock(async () => {
    const key = getScopedNoteKey(date);
    const record = await buildEncryptedRecord(date, content, false, remoteModifiedTimeMs);

    await set(key, record);
    saveNoteToDisk(date, record).catch(() => {});

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("w:note-saved", {
          detail: { date, notes: content, sync_pending: false },
        })
      );
    }
  });
}

export async function getLocalNote(date: string): Promise<string> {
  const record = await readAndDecryptByDate(date);
  return record ? record.notes : "";
}

export async function getLocalNoteRecord(date: string): Promise<LocalNoteRecord | null> {
  return readAndDecryptByDate(date);
}

async function getScopedAndMigratedRawRecords(): Promise<LocalNoteRecord[]> {
  const allKeys = await keys();
  const scopedRegex = getScopedNoteKeyRegex();
  const scopedKeys = allKeys.filter((k): k is string => typeof k === "string" && scopedRegex.test(k));
  const rawRecords: LocalNoteRecord[] = scopedKeys.length > 0
    ? (await getMany<LocalNoteRecord>(scopedKeys)).filter((r): r is LocalNoteRecord => Boolean(r))
    : [];

  // Migrate any legacy unscoped note_record_YYYY-MM-DD keys once
  const legacyKeys = allKeys.filter(
    (k): k is string => typeof k === "string" && LEGACY_NOTE_KEY_REGEX.test(k)
  );
  if (legacyKeys.length > 0) {
    const legacyRecords = await getMany<LocalNoteRecord>(legacyKeys);
    for (let i = 0; i < legacyKeys.length; i++) {
      const lKey = legacyKeys[i];
      const lRec = legacyRecords[i];
      const match = lKey.match(LEGACY_NOTE_KEY_REGEX);
      if (!lRec || !match) continue;
      const date = match[1];
      if (!rawRecords.some((r) => r.date === date)) {
        await set(getScopedNoteKey(date), lRec).catch(() => {});
        rawRecords.push(lRec);
      }
      await del(lKey).catch(() => {});
    }
  }

  return rawRecords;
}

export async function getPendingSyncNotes(): Promise<LocalNoteRecord[]> {
  const rawRecords = await getScopedAndMigratedRawRecords();
  if (rawRecords.length === 0) return [];

  const pending: LocalNoteRecord[] = [];
  for (const raw of rawRecords) {
    if (!raw || raw.sync_pending !== true) continue;

    if (isAnyEncryptedRecord(raw)) {
      const plaintext = await decryptAnyNote(raw.encrypted!, getNoteAadContext(raw.date), "notes");
      if (plaintext !== null) {
        pending.push({ ...raw, notes: plaintext });
      } else {
        console.warn(`[localLogService] Skipping undecryptable pending note for ${raw.date} (uid: ${getSafeUid()}).`);
      }
    } else {
      pending.push(raw);
    }
  }

  return pending;
}

export async function clearSyncPending(
  date: string,
  localStartTimestamp: number,
  serverModifiedTimeMs: number
): Promise<void> {
  if (!validateIsoDate(date)) return;
  return withNoteWriteLock(async () => {
    const key = getScopedNoteKey(date);
    const record = await get<LocalNoteRecord>(key);
    if (record) {
      if (record.updatedAt > localStartTimestamp) {
        console.info(`[localLogService] Skipping clearSyncPending for ${date}: record was modified during sync.`);
        return;
      }
      record.sync_pending = false;
      record.updatedAt = serverModifiedTimeMs;
      await set(key, record);
      saveNoteToDisk(date, record).catch(() => {});

      let plaintext: string | null = record.notes;
      if (isAnyEncryptedRecord(record)) {
        plaintext = await decryptAnyNote(record.encrypted!, getNoteAadContext(date), "notes");
        if (plaintext === null) {
          console.warn(`[localLogService] Decryption failed for ${key} during clearSyncPending; skipping w:note-saved dispatch.`);
          return;
        }
      }

      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("w:note-saved", {
            detail: { date, notes: plaintext, sync_pending: false },
          })
        );
      }
    }
  });
}

const SYSTEM_NOTE_PATTERNS = [
  /^\[\s*AUTO-FREEZE\s*\]$/i,
  /^\[\s*FROZEN\s*\]$/i,
  /^\[\s*SYSTEM\s*\]$/i,
];

function isSystemPlaceholder(notes: string): boolean {
  return SYSTEM_NOTE_PATTERNS.some((p) => p.test(notes.trim()));
}

async function resolveNotePlaintext(raw: LocalNoteRecord): Promise<{ readable: boolean; text: string }> {
  if (isAnyEncryptedRecord(raw)) {
    const plaintext = await decryptAnyNote(raw.encrypted!, getNoteAadContext(raw.date), "notes");
    if (plaintext !== null) {
      return { readable: true, text: plaintext };
    }
    if (raw.notes && raw.notes.trim() !== "") {
      return { readable: true, text: raw.notes };
    }
    return { readable: false, text: "" };
  }
  return { readable: true, text: raw.notes ?? "" };
}

export async function getLocalNoteHistory(): Promise<HabitLog[]> {
  await initEncryptionKey().catch(() => {});
  const rawRecords = await getScopedAndMigratedRawRecords();

  const recordsByDate = new Map<string, LocalNoteRecord>();
  for (const r of rawRecords) {
    if (!r || !r.date || !validateIsoDate(r.date)) continue;
    const prev = recordsByDate.get(r.date);
    if (!prev || (r.updatedAt ?? 0) > (prev.updatedAt ?? 0)) {
      recordsByDate.set(r.date, r);
    }
  }

  if (isTauri()) {
    try {
      const diskRecords = await withTimeout(
        readAllNotesFromDisk(),
        4000,
        "localLogService.readAllNotesFromDisk"
      );
      const diskDates = new Set<string>();
      for (const diskRecord of diskRecords) {
        if (!diskRecord || !diskRecord.date || !validateIsoDate(diskRecord.date)) continue;
        diskDates.add(diskRecord.date);
        const idbRecord = recordsByDate.get(diskRecord.date);
        if (!idbRecord) {
          await set(getScopedNoteKey(diskRecord.date), diskRecord).catch(() => {});
          recordsByDate.set(diskRecord.date, diskRecord);
          continue;
        }

        const diskTime = diskRecord.updatedAt ?? 0;
        const idbTime = idbRecord.updatedAt ?? 0;
        const [diskRes, idbRes] = await Promise.all([
          resolveNotePlaintext(diskRecord),
          resolveNotePlaintext(idbRecord),
        ]);
        const diskNonEmpty = diskRes.readable && diskRes.text.trim() !== "";
        const idbNonEmpty = idbRes.readable && idbRes.text.trim() !== "";

        let pickDisk = false;
        if (diskTime > idbTime) {
          pickDisk = diskRes.readable || !idbRes.readable;
        } else if (diskTime === idbTime) {
          pickDisk = diskNonEmpty && !idbNonEmpty;
        } else if (!idbRes.readable && diskRes.readable) {
          pickDisk = true;
        }

        if (pickDisk) {
          await set(getScopedNoteKey(diskRecord.date), diskRecord).catch(() => {});
          recordsByDate.set(diskRecord.date, diskRecord);
        } else if (idbTime > diskTime || (idbNonEmpty && !diskNonEmpty)) {
          saveNoteToDisk(diskRecord.date, idbRecord).catch(() => {});
        }
      }
      for (const [date, r] of recordsByDate.entries()) {
        if (!diskDates.has(date)) {
          saveNoteToDisk(date, r).catch(() => {});
        }
      }
    } catch (err) {
      console.warn("[localLogService] Disk notes reconciliation failed:", err);
    }
  }

  const decrypted: LocalNoteRecord[] = [];
  for (const raw of recordsByDate.values()) {
    if (!raw || !validateIsoDate(raw.date)) continue;

    const resolved = await resolveNotePlaintext(raw);
    if (resolved.readable && resolved.text.trim() !== "" && !isSystemPlaceholder(resolved.text)) {
      decrypted.push({ ...raw, notes: resolved.text });
    }
  }

  const userId = auth.currentUser?.uid || "local_user";

  try {
    const logsMap = await get<Record<string, any>>(`w_col_users/${userId}/logs`);
    // Skip encrypted localDb envelopes cleanly (legacy plaintext note extraction only)
    if (logsMap && !(logsMap as any).__wEncryptedDb) {
      for (const [date, logEntry] of Object.entries(logsMap)) {
        if (
          validateIsoDate(date) &&
          logEntry?.notes &&
          typeof logEntry.notes === "string" &&
          logEntry.notes.trim() !== "" &&
          !isSystemPlaceholder(logEntry.notes)
        ) {
          if (!decrypted.some((d) => d.date === date)) {
            const origUpdatedAt =
              typeof logEntry.updatedAt === "number" && Number.isFinite(logEntry.updatedAt) && logEntry.updatedAt > 0
                ? logEntry.updatedAt
                : Date.now();
            decrypted.push({
              date,
              notes: logEntry.notes,
              sync_pending: true,
              updatedAt: origUpdatedAt,
            });
            saveLocalNote(date, logEntry.notes, origUpdatedAt).catch(() => {});
          }
        }
      }
    }
  } catch (e) {
    console.warn("[localLogService] Could not check legacy logs map:", e);
  }

  const logs: HabitLog[] = decrypted.map((r) => ({
    date: r.date,
    uid: userId,
    notes: r.notes,
    habits: {},
    sync_pending: r.sync_pending,
  }));

  return logs.sort((a, b) => b.date.localeCompare(a.date));
}

export async function flushAllNotesToDisk(): Promise<void> {
  if (!isTauri()) return;
  try {
    const records = await getScopedAndMigratedRawRecords();
    for (const r of records) {
      if (r && r.date && validateIsoDate(r.date)) {
        await saveNoteToDisk(r.date, r);
      }
    }
    console.info(`[localLogService] Successfully flushed ${records.length} notes to disk.`);
  } catch (err) {
    console.error("[localLogService] Failed to flush notes to disk:", err);
  }
}

export async function getAllLocalNoteDates(): Promise<string[]> {
  const rawRecords = await getScopedAndMigratedRawRecords();
  const dates = new Set<string>();
  for (const r of rawRecords) {
    if (r && r.date && validateIsoDate(r.date)) {
      dates.add(r.date);
    }
  }
  return Array.from(dates);
}

/**
 * Migrates all local Daily Notes between v3 dual-layer cascade (AES-256-GCM + XChaCha20-Poly1305)
 * and standard v2 AES-256-GCM while preserving timestamps and `sync_pending` flags.
 */
export async function migrateLocalNotesEncryption(
  toDualLayer: boolean
): Promise<{ migratedCount: number; skippedCount: number }> {
  return withNoteWriteLock(async () => {
    if (toDualLayer) {
      const dek = await getActiveVaultDek();
      if (!dek) {
        throw new Error("[localLogService] Unlock or create a Vault before enabling dual-layer note encryption.");
      }
    } else {
      await initEncryptionKey().catch(() => {});
    }

    const rawRecords = await getScopedAndMigratedRawRecords();
    let migratedCount = 0;
    let skippedCount = 0;

    for (const raw of rawRecords) {
      if (!raw || !validateIsoDate(raw.date)) {
        skippedCount++;
        continue;
      }
      const resolved = await resolveNotePlaintext(raw);
      if (!resolved.readable) {
        skippedCount++;
        continue;
      }
      const updated = await buildEncryptedRecord(
        raw.date,
        resolved.text,
        Boolean(raw.sync_pending),
        raw.updatedAt,
        toDualLayer
      );
      await set(getScopedNoteKey(raw.date), updated);
      await saveNoteToDisk(raw.date, updated).catch(() => {});
      migratedCount++;
    }

    return { migratedCount, skippedCount };
  });
}
