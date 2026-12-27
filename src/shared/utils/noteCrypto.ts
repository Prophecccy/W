/**
 * ─── LAYER 6: AES-256-GCM ENCRYPTION AT REST ────────────────────
 *
 * Encrypts Daily Notes and local API secrets before persisting to IndexedDB.
 *
 * - Tauri Desktop: AES-256-GCM key is persisted inside Windows DPAPI vault
 *   (`secure_store.rs` -> `$APPDATA/.vault/note_key.dpapi`), migrating any
 *   legacy plaintext `$APPDATA/note_key.json`.
 * - Web / Mobile: Non-extractable `CryptoKey` (`extractable: false`) is stored
 *   directly in IndexedDB via WebCrypto structured clone — never exported as
 *   plaintext JWK to `localStorage`.
 */

import { get as idbGet, set as idbSet, del as idbDel } from "idb-keyval";
import { isTauri, withTimeout } from "./tauri";
import {
  base64ToBytes,
  bytesToBase64,
  decryptDualString,
  encryptDualString,
  importNonExtractableDekKey,
  isDualEncryptedPayload,
  zeroBytes,
  type DualEncryptedPayload,
  type VaultCipherDomain,
  type VaultKeyMaterial,
} from "./vaultCrypto";

export interface EncryptedPayload {
  /** Version 2 payloads enforce context AAD binding */
  v?: 2;
  /** Base64-encoded 12-byte initialization vector */
  iv: string;
  /** Base64-encoded AES-256-GCM ciphertext */
  ct: string;
}

export type AnyEncryptedPayload = EncryptedPayload | DualEncryptedPayload;

const LEGACY_KEY_FILE = "note_key.json";
const WEB_KEY_STORE = "w_note_crypto_key";
const VAULT_DEK_DPAPI_KEY = "vault_dek";
const WEB_VAULT_KEY_STORE = "w_vault_dek_key";
let cachedKey: CryptoKey | null = null;
let cachedVaultDek: VaultKeyMaterial | null = null;
let initPromise: Promise<void> | null = null;
let vaultInitPromise: Promise<VaultKeyMaterial | null> | null = null;
let cacheGeneration = 0;

/**
 * Clears in-memory CryptoKey and Vault DEK references on sign-out or account switch.
 */
export function resetEncryptionKeyCache(): void {
  cacheGeneration++;
  cachedKey = null;
  initPromise = null;
  if (cachedVaultDek instanceof Uint8Array) {
    zeroBytes(cachedVaultDek);
  }
  cachedVaultDek = null;
  vaultInitPromise = null;
}

// ─── v3 Dual-Layer Vault DEK Cache & Device Persistence ──────────

export function hasActiveVaultDek(): boolean {
  return cachedVaultDek !== null;
}

export function setActiveVaultDek(keyMaterial: VaultKeyMaterial | null): void {
  if (cachedVaultDek instanceof Uint8Array) {
    zeroBytes(cachedVaultDek);
  }
  if (keyMaterial === null) {
    cachedVaultDek = null;
    return;
  }
  if (keyMaterial instanceof Uint8Array) {
    if (keyMaterial.byteLength !== 32) {
      throw new Error("[noteCrypto] Vault DEK must be 32 bytes.");
    }
    const copy = new Uint8Array(32);
    copy.set(keyMaterial);
    cachedVaultDek = copy;
    return;
  }
  cachedVaultDek = keyMaterial;
}

/**
 * Persists an unlocked 32-byte Vault DEK for seamless sessions on this device:
 *   - Tauri Desktop: sealed inside Windows DPAPI vault (`vault_dek.dpapi`, main window only).
 *   - Web / Mobile: imported as a non-extractable HKDF CryptoKey in IndexedDB.
 */
export async function persistVaultDek(dek: Uint8Array): Promise<VaultKeyMaterial> {
  if (!(dek instanceof Uint8Array) || dek.byteLength !== 32) {
    throw new Error("[noteCrypto] Vault DEK must be a 32-byte Uint8Array.");
  }
  const myGen = cacheGeneration;

  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const encoded = bytesToBase64(dek);
    await withTimeout(
      invoke("secure_store_set", { key: VAULT_DEK_DPAPI_KEY, value: encoded }),
      2500,
      "secure_store_set(vault_dek)"
    );
    const copy = new Uint8Array(32);
    copy.set(dek);
    if (cacheGeneration === myGen) {
      setActiveVaultDek(copy);
    }
    return copy;
  }

  const nonExtractable = await importNonExtractableDekKey(dek);
  await idbSet(WEB_VAULT_KEY_STORE, nonExtractable);
  if (cacheGeneration === myGen) {
    setActiveVaultDek(nonExtractable);
  }
  return nonExtractable;
}

/**
 * Loads the persisted Vault DEK from device storage without generating or overwriting one.
 * Returns null if no vault key has been provisioned on this device.
 */
export async function loadPersistedVaultDek(): Promise<VaultKeyMaterial | null> {
  if (cachedVaultDek) return cachedVaultDek;
  if (vaultInitPromise) return vaultInitPromise;

  const myGen = cacheGeneration;
  let currentInit: Promise<VaultKeyMaterial | null> | null = null;
  currentInit = (async () => {
    try {
      let loaded: VaultKeyMaterial | null = null;
      if (isTauri()) {
        const { invoke } = await import("@tauri-apps/api/core");
        const b64 = await withTimeout(
          invoke<string | null>("secure_store_get", { key: VAULT_DEK_DPAPI_KEY }),
          2500,
          "secure_store_get(vault_dek)"
        );
        if (typeof b64 === "string" && b64.length > 0) {
          const decoded = base64ToBytes(b64);
          if (decoded.byteLength !== 32) {
            zeroBytes(decoded);
            throw new Error("[noteCrypto] Persisted vault_dek has invalid byte length.");
          }
          loaded = decoded;
        }
      } else {
        const stored = await idbGet<CryptoKey | null>(WEB_VAULT_KEY_STORE);
        if (isCryptoKey(stored) && stored.algorithm.name === "HKDF") {
          loaded = stored;
        }
      }

      if (cacheGeneration !== myGen) {
        if (loaded instanceof Uint8Array) zeroBytes(loaded);
        return null;
      }

      if (loaded) {
        setActiveVaultDek(loaded);
        if (loaded instanceof Uint8Array) {
          zeroBytes(loaded);
        }
        return cachedVaultDek;
      }
      return null;
    } catch (err) {
      console.error("[noteCrypto] Failed to load persisted vault DEK:", err);
      return null;
    } finally {
      if (currentInit && vaultInitPromise === currentInit) {
        vaultInitPromise = null;
      }
    }
  })();

  vaultInitPromise = currentInit;
  return currentInit;
}

export async function getActiveVaultDek(): Promise<VaultKeyMaterial | null> {
  if (cachedVaultDek) return cachedVaultDek;
  return loadPersistedVaultDek();
}

export async function clearPersistedVaultDek(): Promise<void> {
  // Bump generation first so any in-flight loadPersistedVaultDek() cannot repopulate cachedVaultDek
  cacheGeneration++;
  if (cachedVaultDek instanceof Uint8Array) {
    zeroBytes(cachedVaultDek);
  }
  cachedVaultDek = null;
  vaultInitPromise = null;

  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await withTimeout(
      invoke("secure_store_delete", { key: VAULT_DEK_DPAPI_KEY }),
      2500,
      "secure_store_delete(vault_dek)"
    );
  } else {
    await idbDel(WEB_VAULT_KEY_STORE);
  }
}

/**
 * Encrypts plaintext with the v3 dual-layer cascade (AES-256-GCM + XChaCha20-Poly1305).
 * Fails closed (throws) if no active Vault DEK is loaded — never falls back to plaintext.
 */
export async function encryptDualNote(
  plaintext: string,
  aadContext: string,
  domain: VaultCipherDomain = "notes"
): Promise<DualEncryptedPayload> {
  const dek = await getActiveVaultDek();
  if (!dek) {
    throw new Error("[noteCrypto] Vault DEK is not unlocked or provisioned.");
  }
  return encryptDualString(plaintext, dek, domain, aadContext);
}

/**
 * Transparently decrypts either a v3 dual-layer cascade payload (requires active Vault DEK)
 * or a legacy v1/v2 AES-256-GCM payload (uses legacy note_key).
 */
export async function decryptAnyNote(
  payload: AnyEncryptedPayload,
  aadContext?: string,
  expectedDomain: VaultCipherDomain = "notes"
): Promise<string | null> {
  if (isDualEncryptedPayload(payload)) {
    if (!aadContext) {
      console.error("[noteCrypto] Missing required AAD context for v3 dual-layer payload.");
      return null;
    }
    const dek = await getActiveVaultDek();
    if (!dek) {
      console.error("[noteCrypto] Cannot decrypt v3 payload: Vault DEK is not unlocked.");
      return null;
    }
    try {
      return await decryptDualString(payload, dek, expectedDomain, aadContext);
    } catch (err) {
      console.error("[noteCrypto] Dual-layer decryption failed:", err);
      return null;
    }
  }
  return decryptNote(payload, aadContext);
}

export function initEncryptionKey(): Promise<void> {
  if (cachedKey) return Promise.resolve();
  if (initPromise) return initPromise;

  const myGen = cacheGeneration;
  let currentInit: Promise<void> | null = null;
  currentInit = (async () => {
    try {
      const key = isTauri()
        ? await withTimeout(
            loadOrCreateTauriKey(),
            4500,
            "noteCrypto.loadOrCreateTauriKey"
          )
        : await loadOrCreateWebKey();

      if (cacheGeneration !== myGen) {
        return;
      }

      cachedKey = key;
      console.info("[noteCrypto] Encryption key initialised.");
    } catch (err) {
      console.error("[noteCrypto] Failed to initialise encryption key:", err);
      if (cacheGeneration === myGen) {
        cachedKey = null;
      }
    } finally {
      if (currentInit && initPromise === currentInit) {
        initPromise = null;
      }
    }
  })();

  initPromise = currentInit;
  return currentInit;
}

async function ensureKey(): Promise<CryptoKey | null> {
  if (cachedKey) return cachedKey;
  await initEncryptionKey();
  return cachedKey;
}

export async function encryptNote(
  plaintext: string,
  aadContext?: string
): Promise<EncryptedPayload | null> {
  const key = await ensureKey();
  if (!key) return null;

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const algorithm: AesGcmParams = aadContext
    ? { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aadContext) }
    : { name: "AES-GCM", iv };

  const cipherBuffer = await crypto.subtle.encrypt(algorithm, key, encoded);

  return {
    ...(aadContext ? { v: 2 as const } : {}),
    iv: uint8ToBase64(iv),
    ct: uint8ToBase64(new Uint8Array(cipherBuffer)),
  };
}

export async function decryptNote(
  payload: EncryptedPayload,
  aadContext?: string
): Promise<string | null> {
  const key = await ensureKey();
  if (!key) return null;

  try {
    const iv = base64ToUint8(payload.iv);
    const ct = base64ToUint8(payload.ct);

    if (payload.v === 2) {
      if (!aadContext) {
        console.error("[noteCrypto] Missing required AAD context for v2 encrypted payload.");
        return null;
      }
      const plainBuffer = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aadContext) },
        key,
        ct
      );
      return new TextDecoder().decode(plainBuffer);
    }

    // Legacy payloads without v: 2 try context AAD first if supplied, then fall back to AAD-less
    if (aadContext) {
      try {
        const plainWithAad = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aadContext) },
          key,
          ct
        );
        return new TextDecoder().decode(plainWithAad);
      } catch {
        // Fallback to legacy un-bound AAD decryption below
      }
    }

    const plainBuffer = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      ct
    );

    return new TextDecoder().decode(plainBuffer);
  } catch (err) {
    console.error("[noteCrypto] Decryption failed:", err);
    return null;
  }
}

export function isEncryptedRecord(
  record: unknown
): record is { encrypted: EncryptedPayload } {
  if (!record || typeof record !== "object") return false;
  const r = record as Record<string, unknown>;
  if (!r.encrypted || typeof r.encrypted !== "object") return false;
  const enc = r.encrypted as Record<string, unknown>;
  return typeof enc.iv === "string" && typeof enc.ct === "string" && enc.v !== 3;
}

export function isAnyEncryptedRecord(
  record: unknown
): record is { encrypted: AnyEncryptedPayload } {
  if (!record || typeof record !== "object") return false;
  const r = record as Record<string, unknown>;
  if (!r.encrypted || typeof r.encrypted !== "object") return false;
  return isDualEncryptedPayload(r.encrypted) || isEncryptedRecord(record);
}

// ─── Tauri DPAPI Vault Key Persistence ──────────────────────────

async function loadOrCreateTauriKey(): Promise<CryptoKey> {
  const { invoke } = await import("@tauri-apps/api/core");

  // 1. Try Windows DPAPI vault first — propagate any read/parse error instead of overwriting an existing key
  const dpapiJson = await withTimeout(
    invoke<string | null>("secure_store_get", { key: "note_key" }),
    2500,
    "secure_store_get(note_key)"
  );
  if (dpapiJson !== null && dpapiJson !== undefined) {
    const jwk = JSON.parse(dpapiJson) as JsonWebKey;
    return crypto.subtle.importKey("jwk", jwk, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
  }

  // 2. Only when vault unambiguously reports absence, check legacy plaintext $APPDATA/note_key.json
  const { exists, readTextFile, remove, BaseDirectory } = await import(
    "@tauri-apps/plugin-fs"
  );
  const hasLegacy = await withTimeout(
    exists(LEGACY_KEY_FILE, { baseDir: BaseDirectory.AppData }),
    2000,
    "fs.exists(note_key.json)"
  );
  if (hasLegacy) {
    const jwkJson = await withTimeout(
      readTextFile(LEGACY_KEY_FILE, { baseDir: BaseDirectory.AppData }),
      2000,
      "fs.readTextFile(note_key.json)"
    );
    const jwk = JSON.parse(jwkJson) as JsonWebKey;
    const key = await crypto.subtle.importKey("jwk", jwk, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
    await withTimeout(
      invoke("secure_store_set", { key: "note_key", value: jwkJson }),
      2500,
      "secure_store_set(note_key)"
    );
    // Delete legacy plaintext file only after DPAPI persistence succeeds
    await remove(LEGACY_KEY_FILE, { baseDir: BaseDirectory.AppData }).catch(() => {});
    console.info("[noteCrypto] Migrated legacy note_key.json into DPAPI vault.");
    return key;
  }

  // 3. First run — generate extractable once to persist inside DPAPI vault, then re-import non-extractable
  const tempKey = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", tempKey);
  await withTimeout(
    invoke("secure_store_set", { key: "note_key", value: JSON.stringify(jwk) }),
    2500,
    "secure_store_set(note_key)"
  );
  console.info("[noteCrypto] New encryption key generated and sealed in DPAPI vault.");

  return crypto.subtle.importKey("jwk", jwk, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

// ─── Web Non-Extractable CryptoKey Persistence ──────────────────

function isCryptoKey(val: unknown): val is CryptoKey {
  return (
    typeof val === "object" &&
    val !== null &&
    "type" in val &&
    "algorithm" in val &&
    "usages" in val
  );
}

async function loadOrCreateWebKey(): Promise<CryptoKey> {
  // Propagate IDB/localStorage read errors so transient storage issues never overwrite an existing key
  const storedIdb = await idbGet<CryptoKey | JsonWebKey>(WEB_KEY_STORE);

  // Modern non-extractable CryptoKey stored via IndexedDB structured clone
  if (isCryptoKey(storedIdb)) {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(WEB_KEY_STORE);
    }
    return storedIdb;
  }

  // Legacy JWK in IndexedDB or localStorage -> import as non-extractable, upgrade IDB, wipe localStorage
  let legacyJwk: JsonWebKey | null = null;
  if (storedIdb !== undefined && storedIdb !== null) {
    if (typeof storedIdb !== "object") {
      throw new Error("[noteCrypto] Unexpected non-object key entry in IndexedDB.");
    }
    legacyJwk = storedIdb;
  } else if (typeof localStorage !== "undefined") {
    const storedLs = localStorage.getItem(WEB_KEY_STORE);
    if (storedLs !== null) {
      legacyJwk = JSON.parse(storedLs) as JsonWebKey;
    }
  }

  if (legacyJwk) {
    const nonExtractable = await crypto.subtle.importKey(
      "jwk",
      legacyJwk,
      "AES-GCM",
      false,
      ["encrypt", "decrypt"]
    );
    await idbSet(WEB_KEY_STORE, nonExtractable);
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(WEB_KEY_STORE);
    }
    console.info("[noteCrypto] Upgraded legacy JWK to non-extractable CryptoKey.");
    return nonExtractable;
  }

  // First run on Web — storage unambiguously reported absence; generate non-extractable CryptoKey directly
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );

  await idbSet(WEB_KEY_STORE, key);
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(WEB_KEY_STORE);
  }
  console.info("[noteCrypto] New Web encryption key generated and persisted.");

  return key;
}

// ─── Base64 Helpers ─────────────────────────────────────────────

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
