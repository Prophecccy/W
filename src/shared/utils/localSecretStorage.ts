import { get as idbGet, set as idbSet } from "idb-keyval";
import { decryptNote, encryptNote, isEncryptedRecord, type EncryptedPayload } from "./noteCrypto";
import { isTauri } from "./tauri";

const GROQ_IDB_PREFIX = "w_local_groq_key_";

export interface GroqKeyStatus {
  hasKey: boolean;
  maskedHint: string;
}

function getSafeUid(uid: string): string {
  return (uid || "local_user").replace(/[^A-Za-z0-9_-]/g, "_");
}

function maskKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * Stores the user's Groq API key strictly locally and encrypted at rest
 * (Write-only Windows DPAPI vault on Tauri Desktop; AES-GCM with non-extractable WebCrypto key on Web).
 * Never uploaded to Google Drive or stored in plaintext JSON backups.
 */
export async function saveLocalGroqKey(uid: string, apiKey: string): Promise<GroqKeyStatus> {
  const safeUid = getSafeUid(uid);
  const trimmed = apiKey.trim();

  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<GroqKeyStatus>("groq_save_key", { uid: safeUid, apiKey: trimmed });
  }

  const idbKey = `${GROQ_IDB_PREFIX}${safeUid}`;
  if (!trimmed) {
    await idbSet(idbKey, null);
    return { hasKey: false, maskedHint: "" };
  }

  const encrypted = await encryptNote(trimmed, `groq_key:${safeUid}`);
  if (!encrypted) {
    return { hasKey: false, maskedHint: "" };
  }
  await idbSet(idbKey, { encrypted });
  return { hasKey: true, maskedHint: maskKey(trimmed) };
}

/**
 * Queries whether a Groq API key is sealed in local storage without ever exposing the raw key on Desktop.
 */
export async function getGroqKeyStatus(uid: string): Promise<GroqKeyStatus> {
  const safeUid = getSafeUid(uid);

  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<GroqKeyStatus>("groq_get_key_status", { uid: safeUid });
    } catch {
      return { hasKey: false, maskedHint: "" };
    }
  }

  const plain = await loadLocalGroqKey(uid);
  return {
    hasKey: Boolean(plain.trim()),
    maskedHint: plain.trim() ? maskKey(plain) : "",
  };
}

/**
 * Loads and decrypts the user's locally stored Groq API key (Web browser fallback only).
 * On Tauri Desktop, the DPAPI vault is strictly write-only from JS and returns "".
 */
export async function loadLocalGroqKey(uid: string): Promise<string> {
  if (isTauri()) {
    return "";
  }

  const safeUid = getSafeUid(uid);
  const idbKey = `${GROQ_IDB_PREFIX}${safeUid}`;
  const stored = await idbGet<{ encrypted?: EncryptedPayload } | null>(idbKey);
  if (stored && isEncryptedRecord(stored)) {
    const plain = await decryptNote(stored.encrypted, `groq_key:${safeUid}`);
    return plain ?? "";
  }
  return "";
}
