import { db, auth, collection, getDocs, doc, setDoc, writeBatch } from "../../../shared/config/firebase";
import { validateDocumentPayload } from "../../../shared/services/localDb";
import { getEncryptionPolicy, getStoredVaultEnvelope } from "../../../shared/utils/encryptionPolicy";
import { getActiveVaultDek } from "../../../shared/utils/noteCrypto";
import {
  decryptDualString,
  deriveIntegrityHmacKey,
  encryptDualString,
  isDualEncryptedPayload,
  unlockVaultWithPassphrase,
  unlockVaultWithRecoveryKey,
  validateVaultEnvelope,
  verifyDekMatchesVault,
  zeroBytes,
  type DualEncryptedPayload,
  type VaultEnvelopeV1,
  type VaultKeyMaterial,
} from "../../../shared/utils/vaultCrypto";
import {
  computePayloadHmacSha256,
  computePayloadSha256,
  sanitizeStrikesShape,
  verifyPayloadHmacSha256,
  verifyPayloadSha256,
} from "../../../shared/utils/integrity";
import { validateIsoDate } from "../../../shared/utils/security";
import { getUserDoc } from "../../auth/services/userService";
import { getLocalNoteHistory, getLocalNoteRecord, saveLocalNote } from "../../logs/services/localLogService";
import { isTauri } from "../../../shared/utils/tauri";

const SAFE_DOC_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;
export const ENCRYPTED_BACKUP_FORMAT = "w-encrypted-backup-v3" as const;

export interface EncryptedBackupEnvelope {
  format: typeof ENCRYPTED_BACKUP_FORMAT;
  version: 3;
  exportedAt: string;
  vaultEnvelope: VaultEnvelopeV1;
  encrypted: DualEncryptedPayload;
  hmacSha256: string;
}

export interface BackupUnlockOptions {
  passphrase?: string;
  recoveryKey?: string;
  dek?: Uint8Array;
}

export class BackupUnlockRequiredError extends Error {
  readonly vaultEnvelope: VaultEnvelopeV1;
  constructor(vaultEnvelope: VaultEnvelopeV1, message = "Enter your 5-word passphrase or Recovery Key to restore this encrypted backup.") {
    super(message);
    this.name = "BackupUnlockRequiredError";
    this.vaultEnvelope = vaultEnvelope;
  }
}

export function isEncryptedBackupEnvelope(data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const rec = data as Record<string, unknown>;
  return rec.format === ENCRYPTED_BACKUP_FORMAT && rec.version === 3 && isDualEncryptedPayload(rec.encrypted);
}

/**
 * Wraps a backup/export payload into a portable dual-layer encrypted envelope
 * containing the public VaultEnvelopeV1 and keyed HMAC-SHA256 tag.
 * Fails closed if the Vault is locked or missing its envelope.
 */
export async function sealBackupPayloadIfEnabled(
  userId: string,
  unsignedPayload: Record<string, unknown>,
  exportedAt: string
): Promise<Record<string, unknown>> {
  const policy = getEncryptionPolicy(userId);
  if (!policy.backupEncrypted) {
    const integritySha256 = await computePayloadSha256(unsignedPayload);
    return { ...unsignedPayload, integritySha256 };
  }

  const vaultEnvelope = getStoredVaultEnvelope(userId);
  const dek = await getActiveVaultDek();
  if (!vaultEnvelope || !dek) {
    throw new Error("[backupService] Vault is locked; unlock your Vault before creating an encrypted backup.");
  }

  const encrypted = await encryptDualString(
    JSON.stringify(unsignedPayload),
    dek,
    "backups",
    `backup:${vaultEnvelope.vaultId}`
  );
  const unsignedEnvelope = {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: 3 as const,
    exportedAt,
    vaultEnvelope,
    encrypted,
  };
  const hmacKey = await deriveIntegrityHmacKey(dek, ["sign"]);
  const hmacSha256 = await computePayloadHmacSha256(unsignedEnvelope, hmacKey);
  return { ...unsignedEnvelope, hmacSha256 };
}

function sanitizeExportedUser(userDoc: any): any {
  if (!userDoc || typeof userDoc !== "object") return userDoc;
  const clone = { ...userDoc };
  if (clone.settings && typeof clone.settings === "object") {
    const { groqApiKey: _stripped, ...safeSettings } = clone.settings;
    clone.settings = safeSettings;
  }
  return clone;
}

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

// ─── Gather all user data ──────────────────────────────────────

async function gatherAllData(): Promise<Record<string, unknown>> {
  const userId = uid();
  const userDoc = sanitizeExportedUser(await getUserDoc(userId));
  const habits = await getAllCollectionData("habits");
  const todos = await getAllCollectionData("todos");
  const logs = await getAllCollectionData("logs");
  const groups = await getAllCollectionData("groups");
  const stickyNotes = await getAllCollectionData("sticky-notes");
  const timetable = await getAllCollectionData("timetable");
  const rawDailyNotes = await getLocalNoteHistory();
  const dailyNotes = await Promise.all(
    rawDailyNotes.map(async (note) => {
      const rec = await getLocalNoteRecord(note.date);
      return rec?.updatedAt ? { ...note, updatedAt: rec.updatedAt } : note;
    })
  );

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
  return sealBackupPayloadIfEnabled(userId, unsigned, exportedAt);
}

// ─── Create Backup (Tauri FS) ────────────────────────────────────

export async function createBackup(): Promise<string> {
  const data = await gatherAllData();
  const json = JSON.stringify(data, null, 2);

  const now = new Date();
  const datePart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
  const filename = `backup_${datePart}.json`;

  if (!isTauri()) {
    triggerDownload(json, filename, "application/json");
    return filename;
  }

  const { appDataDir, join } = await import("@tauri-apps/api/path");
  const { mkdir, writeTextFile, readDir, remove } = await import("@tauri-apps/plugin-fs");

  const baseDir = await appDataDir();
  const backupsDir = await join(baseDir, "backups");

  // Ensure backups directory exists
  try {
    await mkdir(backupsDir, { recursive: true });
  } catch {
    // Directory may already exist
  }

  const filePath = await join(backupsDir, filename);
  await writeTextFile(filePath, json);

  // Enforce rolling limit of 4 backups
  await enforceRollingLimit(backupsDir, readDir, remove, join);

  return filePath;
}

// ─── Rolling limit ──────────────────────────────────────────────

async function enforceRollingLimit(
  dirPath: string,
  readDir: (path: string) => Promise<any[]>,
  remove: (path: string) => Promise<void>,
  join: (...paths: string[]) => Promise<string>
): Promise<void> {
  try {
    const entries = await readDir(dirPath);
    const backupFiles = entries
      .filter((e: any) => e.name?.startsWith("backup_") && e.name?.endsWith(".json"))
      .sort((a: any, b: any) => (a.name > b.name ? 1 : -1));

    while (backupFiles.length > 4) {
      const oldest = backupFiles.shift();
      if (oldest?.name) {
        const fileToRemove = await join(dirPath, oldest.name);
        await remove(fileToRemove);
      }
    }
  } catch (err) {
    console.warn("Failed to enforce rolling backup limit:", err);
  }
}

// ─── Get last backup date ──────────────────────────────────────

export async function getLastBackupDate(): Promise<string | null> {
  try {
    const { appDataDir, join } = await import("@tauri-apps/api/path");
    const { readDir } = await import("@tauri-apps/plugin-fs");

    const baseDir = await appDataDir();
    const backupsDir = await join(baseDir, "backups");

    const entries = await readDir(backupsDir);
    const backupFiles = entries
      .filter((e: any) => e.name?.startsWith("backup_") && e.name?.endsWith(".json"))
      .sort((a: any, b: any) => (a.name > b.name ? -1 : 1));

    if (backupFiles.length === 0) return null;

    // Parse date from filename: backup_YYYY-MM-DD_HHmm.json
    const match = backupFiles[0].name?.match(/backup_(\d{4}-\d{2}-\d{2})_(\d{4})\.json/);
    if (match) {
      return match[1]; // YYYY-MM-DD
    }
    return null;
  } catch {
    return null;
  }
}

// ─── Check if auto-backup needed (>7 days since last) ────────

export async function checkAutoBackup(): Promise<void> {
  try {
    if (!isTauri()) return;

    const lastDate = await getLastBackupDate();
    if (!lastDate) {
      // No backups ever — create one
      await createBackup();
      return;
    }
    const last = new Date(lastDate + "T12:00:00");
    const now = new Date();
    const daysSince = Math.floor((now.getTime() - last.getTime()) / (1000 * 60 * 60 * 24));
    if (daysSince >= 7) {
      await createBackup();
    }
  } catch (err) {
    console.warn("Auto-backup check failed:", err);
  }
}

// ─── Browser download fallback ──────────────────────────────────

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

// ─── Restore Backup ──────────────────────────────────────────────

export async function restoreBackup(
  rawInput: any,
  unlockOptions?: BackupUnlockOptions
): Promise<void> {
  const userId = uid();
  const MAX_ITEMS_PER_COLLECTION = 10_000;

  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    throw new Error("Invalid backup data format");
  }

  let data = rawInput;

  // Decrypt portable v3 dual-layer encrypted backup envelopes when detected
  if (isEncryptedBackupEnvelope(rawInput)) {
    const vaultEnvelope = validateVaultEnvelope(rawInput.vaultEnvelope);
    if (typeof rawInput.hmacSha256 !== "string") {
      throw new Error("Encrypted backup is missing required HMAC integrity tag.");
    }

    let keyMaterial: VaultKeyMaterial | null = null;
    let shouldZeroKey = false;
    try {
      if (unlockOptions?.dek) {
        keyMaterial = unlockOptions.dek;
      } else if (unlockOptions?.passphrase) {
        keyMaterial = await unlockVaultWithPassphrase(vaultEnvelope, unlockOptions.passphrase);
        shouldZeroKey = true;
      } else if (unlockOptions?.recoveryKey) {
        keyMaterial = await unlockVaultWithRecoveryKey(vaultEnvelope, unlockOptions.recoveryKey);
        shouldZeroKey = true;
      } else {
        const activeDek = await getActiveVaultDek();
        if (activeDek && (await verifyDekMatchesVault(vaultEnvelope, activeDek))) {
          keyMaterial = activeDek;
        }
      }

      if (!keyMaterial) {
        throw new BackupUnlockRequiredError(vaultEnvelope);
      }

      const { hmacSha256, ...unsignedEnvelope } = rawInput as Record<string, unknown>;
      const hmacKey = await deriveIntegrityHmacKey(keyMaterial, ["verify"]);
      const hmacOk = await verifyPayloadHmacSha256(unsignedEnvelope, hmacSha256 as string, hmacKey);
      if (!hmacOk) {
        throw new Error("Backup integrity verification failed: file may be corrupted or modified.");
      }

      const decryptedText = await decryptDualString(
        rawInput.encrypted,
        keyMaterial,
        "backups",
        `backup:${vaultEnvelope.vaultId}`
      );
      data = JSON.parse(decryptedText);
    } finally {
      if (shouldZeroKey && keyMaterial instanceof Uint8Array) {
        zeroBytes(keyMaterial);
      }
    }
  } else if ("integritySha256" in data && data.integritySha256 !== undefined) {
    // OWASP A08: Verify cryptographic SHA-256 backup digest when present
    const { integritySha256, ...unsignedData } = data as Record<string, unknown>;
    const valid = await verifyPayloadSha256(unsignedData, String(integritySha256));
    if (!valid) {
      throw new Error("Backup integrity verification failed: file may be corrupted or modified.");
    }
  }

  // ── Phase 1: Pre-validate ALL payloads atomically before writing anything ──
  const userRef = doc(db, "users", userId);
  let pendingUserPayload: Record<string, unknown> | null = null;

  if (data.user && typeof data.user === "object" && !Array.isArray(data.user)) {
    const allowedUserFields = [
      "displayName",
      "photoURL",
      "settings",
      "aesthetics",
      "wallpapers",
      "strikes",
      "freeze",
      "lockdown",
      "lastActiveDate",
      "hasOnboarded",
      "createdAt",
    ] as const;

    const pickedUser: Record<string, unknown> = {
      uid: userId,
      email: auth.currentUser?.email ?? null,
    };

    for (const field of allowedUserFields) {
      if (data.user[field] !== undefined) {
        pickedUser[field] = data.user[field];
      }
    }

    if (pickedUser.settings && typeof pickedUser.settings === "object" && !Array.isArray(pickedUser.settings)) {
      const { groqApiKey: _stripped, ...safeSettings } = pickedUser.settings as Record<string, unknown>;
      pickedUser.settings = safeSettings;
    }

    const boundedStrikes = sanitizeStrikesShape(pickedUser.strikes);
    if (boundedStrikes) {
      pickedUser.strikes = boundedStrikes;
    }

    pendingUserPayload = validateDocumentPayload(pickedUser, `users/${userId}`);
  }

  const pendingWrites: Array<{ docRef: ReturnType<typeof doc>; docData: Record<string, unknown> }> = [];
  function stageCollection(collectionName: string, items: any[]) {
    if (!items || !Array.isArray(items)) return;
    for (const item of items.slice(0, MAX_ITEMS_PER_COLLECTION)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      if (typeof item.id !== "string" || !SAFE_DOC_ID_REGEX.test(item.id)) continue;

      const docPath = `users/${userId}/${collectionName}/${item.id}`;
      const docRef = doc(db, "users", userId, collectionName, item.id);

      const { id: _id, ...rawDocData } = item;
      const docData = validateDocumentPayload<Record<string, unknown>>(rawDocData, docPath);
      docData.uid = userId;

      // SECURITY: Ensure notes are NEVER written to logs collection
      if (collectionName === "logs" && "notes" in docData) {
        delete docData.notes;
      }

      pendingWrites.push({ docRef, docData });
    }
  }

  stageCollection("habits", data.habits);
  stageCollection("todos", data.todos);
  stageCollection("logs", data.logs);
  stageCollection("groups", data.groups);
  stageCollection("sticky-notes", data["sticky-notes"]);
  stageCollection("timetable", data.timetable);

  // Pre-check Phase 3 note encryption readiness BEFORE committing Phase 2 user/collection writes
  const validDailyNotes = Array.isArray(data.dailyNotes)
    ? data.dailyNotes.filter(
        (note: any) => note && validateIsoDate(note.date) && typeof note.notes === "string"
      )
    : [];
  if (validDailyNotes.length > 0) {
    const policy = getEncryptionPolicy(userId);
    if (policy.localNotesDualLayer) {
      const dek = await getActiveVaultDek();
      if (!dek) {
        throw new Error(
          "[backupService] Unlock your Vault before restoring daily notes while dual-layer note encryption is enabled."
        );
      }
    }
  }

  // ── Phase 2: Commit validated user doc and collection batches ──
  if (pendingUserPayload) {
    await setDoc(userRef, pendingUserPayload, { merge: true });
  }

  let batch = writeBatch(db);
  let count = 0;
  for (const write of pendingWrites) {
    batch.set(write.docRef, write.docData, { merge: true });
    count++;
    if (count >= 400) {
      await batch.commit();
      batch = writeBatch(db);
      count = 0;
    }
  }
  if (count > 0) {
    await batch.commit();
  }

  // ── Phase 3: Restore Local Daily Notes to IndexedDB (valid ISO dates, marked sync_pending: true) ──
  for (const note of validDailyNotes) {
    const validUpdatedAt =
      typeof note.updatedAt === "number" && Number.isFinite(note.updatedAt) && note.updatedAt > 0
        ? note.updatedAt
        : undefined;
    await saveLocalNote(note.date, note.notes, validUpdatedAt);
  }
}
