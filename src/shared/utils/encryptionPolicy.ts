/**
 * ─── PER-USER OPTIONAL ENCRYPTION POLICY STORE ───────────────────
 *
 * Stores non-secret encryption preferences and the public (wrapped-key-only)
 * VaultEnvelopeV1 per account UID in localStorage for synchronous startup checks.
 *
 * Safety Guarantees:
 *   1. Defaults to standard mode (all v3 toggles false) so existing accounts and
 *      sessions continue working identically until a user opts in via Settings.
 *   2. Enabling any v3 dual-layer encryption surface requires `vaultEnabled: true`
 *      AND a valid dual-slot VaultEnvelopeV1 so data is always recoverable via
 *      either the 5-word passphrase or 256-bit Recovery Key.
 *   3. Disabling `vaultEnabled` is blocked while any encrypted surface flag is
 *      still active, preventing orphaned ciphertext with no active key.
 *   4. Zero secret material is ever stored here (no DEK, passphrase, or recovery key).
 */

import {
  VaultError,
  validateVaultEnvelope,
  type VaultEnvelopeV1,
} from "./vaultCrypto";

export const ENCRYPTION_POLICY_VERSION = 1 as const;
export const ENCRYPTION_POLICY_EVENT = "w:encryption-policy-changed";
const POLICY_KEY_PREFIX = "w_encryption_policy_";
const ENVELOPE_KEY_PREFIX = "w_vault_envelope_";
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface EncryptionPolicy {
  version: typeof ENCRYPTION_POLICY_VERSION;
  /** True when the user has created a dual-slot vault (5-word passphrase + Recovery Key) */
  vaultEnabled: boolean;
  /** Encrypt local IndexedDB collections (users, habits, todos, timetable, logs, groups, sticky-notes, undoHistory) */
  localDbEncrypted: boolean;
  /** Upgrade local Daily Notes from legacy v2 AES-256-GCM to v3 dual-layer cascade */
  localNotesDualLayer: boolean;
  /** Encrypt Google Drive W_state.json envelope with v3 dual-layer + keyed HMAC-SHA256 */
  driveStateEncrypted: boolean;
  /** Encrypt Google Drive W_Logbook/YYYY/YYYY-MM-DD.md files with v3 dual-layer */
  driveNotesEncrypted: boolean;
  /** Encrypt local auto-backups and manual JSON exports */
  backupEncrypted: boolean;
  /** Replace Drive files on enable so older plaintext Google Drive revisions are purged */
  purgePlaintextDriveRevisions: boolean;
  /** Unix ms timestamp of last policy update */
  updatedAt: number;
}

export type EncryptionPolicyPatch = Partial<
  Omit<EncryptionPolicy, "version" | "updatedAt">
>;

export type EncryptionPolicyErrorCode =
  | "VAULT_REQUIRED"
  | "ENVELOPE_REQUIRED"
  | "ACTIVE_SURFACES_REMAIN"
  | "INVALID_POLICY";

export class EncryptionPolicyError extends Error {
  readonly code: EncryptionPolicyErrorCode;
  constructor(code: EncryptionPolicyErrorCode, message: string) {
    super(message);
    this.name = "EncryptionPolicyError";
    this.code = code;
  }
}

export interface PolicyChangeDetail {
  uid: string;
  policy: EncryptionPolicy;
}

export function createDefaultEncryptionPolicy(): EncryptionPolicy {
  return {
    version: ENCRYPTION_POLICY_VERSION,
    vaultEnabled: false,
    localDbEncrypted: false,
    localNotesDualLayer: false,
    driveStateEncrypted: false,
    driveNotesEncrypted: false,
    backupEncrypted: false,
    purgePlaintextDriveRevisions: true,
    updatedAt: 0,
  };
}

function getSafeUid(uid: string): string {
  const cleaned = (typeof uid === "string" ? uid : "").trim().replace(/[^A-Za-z0-9_-]/g, "_");
  return cleaned || "local_user";
}

function getPolicyKey(uid: string): string {
  return `${POLICY_KEY_PREFIX}${getSafeUid(uid)}`;
}

function getEnvelopeKey(uid: string): string {
  return `${ENVELOPE_KEY_PREFIX}${getSafeUid(uid)}`;
}

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function sanitizeStoredPolicy(raw: unknown): EncryptionPolicy {
  const fallback = createDefaultEncryptionPolicy();
  if (!isPlainObject(raw)) {
    console.warn("[encryptionPolicy] Stored encryption policy is not a plain object; falling back to default.");
    return fallback;
  }

  for (const key of Object.keys(raw)) {
    if (DANGEROUS_KEYS.has(key)) {
      console.warn("[encryptionPolicy] Stored encryption policy contains forbidden key; falling back to default.");
      return fallback;
    }
  }
  if (raw.version !== ENCRYPTION_POLICY_VERSION) {
    console.warn(`[encryptionPolicy] Unsupported stored policy version (${String(raw.version)}); falling back to default.`);
    return fallback;
  }

  const updatedAt =
    typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
      ? raw.updatedAt
      : 0;

  return {
    version: ENCRYPTION_POLICY_VERSION,
    vaultEnabled: raw.vaultEnabled === true,
    localDbEncrypted: raw.localDbEncrypted === true,
    localNotesDualLayer: raw.localNotesDualLayer === true,
    driveStateEncrypted: raw.driveStateEncrypted === true,
    driveNotesEncrypted: raw.driveNotesEncrypted === true,
    backupEncrypted: raw.backupEncrypted === true,
    purgePlaintextDriveRevisions: raw.purgePlaintextDriveRevisions !== false,
    updatedAt,
  };
}

export function hasAnyEncryptionEnabled(policy: EncryptionPolicy): boolean {
  return (
    policy.localDbEncrypted ||
    policy.localNotesDualLayer ||
    policy.driveStateEncrypted ||
    policy.driveNotesEncrypted ||
    policy.backupEncrypted
  );
}

export function isEncryptedDriveSyncActive(policy: EncryptionPolicy): boolean {
  return policy.driveStateEncrypted || policy.driveNotesEncrypted;
}

export function requiresVaultUnlock(
  policy: EncryptionPolicy,
  hasDeviceKey: boolean
): boolean {
  return (policy.vaultEnabled || hasAnyEncryptionEnabled(policy)) && !hasDeviceKey;
}

// ─── Public Vault Envelope Storage (Non-Secret Wrapped Slots Only) ──

export function getStoredVaultEnvelope(uid: string): VaultEnvelopeV1 | null {
  const storage = getStorage();
  if (!storage) return null;
  const rawStr = storage.getItem(getEnvelopeKey(uid));
  if (!rawStr) return null;
  try {
    const parsed = JSON.parse(rawStr);
    return validateVaultEnvelope(parsed);
  } catch (err) {
    console.warn("[encryptionPolicy] Stored vault envelope is invalid or corrupted:", err);
    return null;
  }
}

export function saveStoredVaultEnvelope(uid: string, rawEnvelope: unknown): VaultEnvelopeV1 {
  const validated = validateVaultEnvelope(rawEnvelope);
  const storage = getStorage();
  if (!storage) {
    throw new VaultError("CRYPTO_UNAVAILABLE", "Persistent storage is unavailable.");
  }
  storage.setItem(getEnvelopeKey(uid), JSON.stringify(validated));
  return validated;
}

export function clearStoredVaultEnvelope(uid: string): void {
  const storage = getStorage();
  if (!storage) return;
  storage.removeItem(getEnvelopeKey(uid));
}

// ─── Policy Read, Validation & Atomic Write ──────────────────────

export function getEncryptionPolicy(uid: string): EncryptionPolicy {
  const storage = getStorage();
  if (!storage) return createDefaultEncryptionPolicy();
  const rawStr = storage.getItem(getPolicyKey(uid));
  if (!rawStr) return createDefaultEncryptionPolicy();
  try {
    const parsed = JSON.parse(rawStr);
    return sanitizeStoredPolicy(parsed);
  } catch {
    return createDefaultEncryptionPolicy();
  }
}

/**
 * Validates a proposed policy transition without persisting it.
 * Throws EncryptionPolicyError if an invariant would be violated.
 */
export function validatePolicyTransition(
  current: EncryptionPolicy,
  patch: EncryptionPolicyPatch,
  hasValidEnvelope: boolean
): EncryptionPolicy {
  if (!isPlainObject(patch)) {
    throw new EncryptionPolicyError("INVALID_POLICY", "Policy patch must be a plain object.");
  }
  for (const key of Object.keys(patch)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new EncryptionPolicyError("INVALID_POLICY", `Invalid policy key: ${key}.`);
    }
  }

  const next: EncryptionPolicy = {
    version: ENCRYPTION_POLICY_VERSION,
    vaultEnabled:
      patch.vaultEnabled !== undefined ? Boolean(patch.vaultEnabled) : current.vaultEnabled,
    localDbEncrypted:
      patch.localDbEncrypted !== undefined
        ? Boolean(patch.localDbEncrypted)
        : current.localDbEncrypted,
    localNotesDualLayer:
      patch.localNotesDualLayer !== undefined
        ? Boolean(patch.localNotesDualLayer)
        : current.localNotesDualLayer,
    driveStateEncrypted:
      patch.driveStateEncrypted !== undefined
        ? Boolean(patch.driveStateEncrypted)
        : current.driveStateEncrypted,
    driveNotesEncrypted:
      patch.driveNotesEncrypted !== undefined
        ? Boolean(patch.driveNotesEncrypted)
        : current.driveNotesEncrypted,
    backupEncrypted:
      patch.backupEncrypted !== undefined
        ? Boolean(patch.backupEncrypted)
        : current.backupEncrypted,
    purgePlaintextDriveRevisions:
      patch.purgePlaintextDriveRevisions !== undefined
        ? Boolean(patch.purgePlaintextDriveRevisions)
        : current.purgePlaintextDriveRevisions,
    updatedAt: Date.now(),
  };

  const anySurfaceOn = hasAnyEncryptionEnabled(next);

  // Guard 1: Cannot turn vaultEnabled on without a valid dual-slot vault envelope
  if (next.vaultEnabled && !hasValidEnvelope) {
    throw new EncryptionPolicyError(
      "ENVELOPE_REQUIRED",
      "A valid passphrase and Recovery Key vault must be created before enabling vault protection."
    );
  }

  // Guard 2: Cannot disable vaultEnabled while any surface flag is still encrypted
  if (current.vaultEnabled && !next.vaultEnabled && anySurfaceOn) {
    throw new EncryptionPolicyError(
      "ACTIVE_SURFACES_REMAIN",
      "Disable and decrypt all active encryption toggles before turning off Vault Protection."
    );
  }

  // Guard 3: Cannot enable any v3 dual-layer encryption surface without vaultEnabled + valid envelope
  if (anySurfaceOn && !next.vaultEnabled) {
    throw new EncryptionPolicyError(
      "VAULT_REQUIRED",
      "Enable Vault Protection (5-word passphrase + Recovery Key) before turning on encryption."
    );
  }
  if (anySurfaceOn && !hasValidEnvelope) {
    throw new EncryptionPolicyError(
      "ENVELOPE_REQUIRED",
      "Cannot enable encryption without a valid dual-slot vault envelope."
    );
  }

  return next;
}

function emitPolicyChanged(uid: string, policy: EncryptionPolicy): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(
        new CustomEvent<PolicyChangeDetail>(ENCRYPTION_POLICY_EVENT, {
          detail: { uid: getSafeUid(uid), policy },
        })
      );
    } catch {
      // Non-browser test environments may stub minimal window objects
    }
  }
}

/**
 * Validates and synchronously commits a policy patch for `uid`, then broadcasts
 * `w:encryption-policy-changed` for reactive UI and sync subscribers.
 */
export function updateEncryptionPolicy(
  uid: string,
  patch: EncryptionPolicyPatch,
  options?: { vaultEnvelope?: VaultEnvelopeV1 }
): EncryptionPolicy {
  const storage = getStorage();
  if (!storage) {
    throw new EncryptionPolicyError("INVALID_POLICY", "Persistent storage is unavailable.");
  }

  // Persist optional accompanying envelope only after validating it
  let hasValidEnvelope = getStoredVaultEnvelope(uid) !== null;
  let validatedEnvelope: VaultEnvelopeV1 | null = null;
  if (options?.vaultEnvelope !== undefined) {
    validatedEnvelope = validateVaultEnvelope(options.vaultEnvelope);
    hasValidEnvelope = true;
  }

  const current = getEncryptionPolicy(uid);
  const next = validatePolicyTransition(current, patch, hasValidEnvelope);

  if (validatedEnvelope) {
    storage.setItem(getEnvelopeKey(uid), JSON.stringify(validatedEnvelope));
  }
  storage.setItem(getPolicyKey(uid), JSON.stringify(next));
  emitPolicyChanged(uid, next);
  return next;
}

/**
 * Resets a user's policy to standard defaults (all false) and optionally clears
 * their stored vault envelope. Call only after migrating encrypted data back to standard.
 */
export function resetEncryptionPolicy(uid: string, clearEnvelope = false): EncryptionPolicy {
  const storage = getStorage();
  const next = createDefaultEncryptionPolicy();
  if (storage) {
    storage.removeItem(getPolicyKey(uid));
    if (clearEnvelope) {
      storage.removeItem(getEnvelopeKey(uid));
    }
  }
  emitPolicyChanged(uid, next);
  return next;
}

/**
 * Builds a clean, portable public metadata snapshot safe to sync inside Google Drive
 * (contains zero secrets: only boolean flags and the wrapped-key-only vault envelope).
 */
export interface RemoteEncryptionMetadata {
  policy: EncryptionPolicy;
  vaultEnvelope: VaultEnvelopeV1 | null;
}

export function exportRemoteEncryptionMetadata(uid: string): RemoteEncryptionMetadata {
  return {
    policy: getEncryptionPolicy(uid),
    vaultEnvelope: getStoredVaultEnvelope(uid),
  };
}

/**
 * Applies verified encryption metadata fetched from Google Drive onto a device.
 * Validates the envelope strictly before persisting; never silently downgrades an
 * already-encrypted local policy when remote metadata is malformed.
 */
export function applyRemoteEncryptionMetadata(
  uid: string,
  raw: unknown
): RemoteEncryptionMetadata | null {
  if (!isPlainObject(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (DANGEROUS_KEYS.has(key)) return null;
  }

  let envelope: VaultEnvelopeV1 | null = null;
  if (raw.vaultEnvelope !== null && raw.vaultEnvelope !== undefined) {
    try {
      envelope = validateVaultEnvelope(raw.vaultEnvelope);
    } catch {
      return null;
    }
  }

  const sanitizedPolicy = sanitizeStoredPolicy(raw.policy);
  const storage = getStorage();
  if (!storage) return null;

  // Reject inconsistent remote state (surfaces enabled without a valid vault envelope)
  if ((sanitizedPolicy.vaultEnabled || hasAnyEncryptionEnabled(sanitizedPolicy)) && !envelope) {
    return null;
  }

  if (envelope) {
    storage.setItem(getEnvelopeKey(uid), JSON.stringify(envelope));
  }
  storage.setItem(getPolicyKey(uid), JSON.stringify(sanitizedPolicy));
  emitPolicyChanged(uid, sanitizedPolicy);
  return { policy: sanitizedPolicy, vaultEnvelope: envelope };
}

/**
 * Subscribes to same-window and cross-tab encryption policy changes for `uid`.
 */
export function subscribeEncryptionPolicy(
  uid: string,
  listener: (policy: EncryptionPolicy) => void
): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {};
  }
  const safeUid = getSafeUid(uid);
  const policyKey = getPolicyKey(uid);

  const onCustom = (event: Event) => {
    const detail = (event as CustomEvent<PolicyChangeDetail>).detail;
    if (detail && detail.uid === safeUid && detail.policy) {
      listener(detail.policy);
    }
  };

  const onStorage = (event: StorageEvent) => {
    if (event.key === policyKey) {
      listener(getEncryptionPolicy(uid));
    }
  };

  window.addEventListener(ENCRYPTION_POLICY_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(ENCRYPTION_POLICY_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}
