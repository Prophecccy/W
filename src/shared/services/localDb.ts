import { get as idbGet, set as idbSet } from "idb-keyval";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import {
  clearPersistedVaultDek,
  decryptNote,
  getActiveVaultDek,
  resetEncryptionKeyCache,
} from "../utils/noteCrypto";
import {
  applyRemoteEncryptionMetadata,
  exportRemoteEncryptionMetadata,
  getEncryptionPolicy,
  getStoredVaultEnvelope,
  hasAnyEncryptionEnabled,
  saveStoredVaultEnvelope,
  updateEncryptionPolicy,
} from "../utils/encryptionPolicy";
import {
  decryptDualString,
  deriveIntegrityHmacKey,
  encryptDualString,
  isDualEncryptedPayload,
  validateVaultEnvelope,
  verifyDekMatchesVault,
  type DualEncryptedPayload,
} from "../utils/vaultCrypto";
import {
  computePayloadHmacSha256,
  computePayloadSha256,
  sanitizeStrikesShape,
  verifyPayloadHmacSha256,
  verifyPayloadSha256,
} from "../utils/integrity";
import { isPrimaryTauriWindow, isSyncCapableContext, isTauri, withTimeout } from "../utils/tauri";
import { 
  getValidAccessToken, 
  uploadStateToDrive, 
  downloadStateFromDrive 
} from "./googleDriveService";

// ─── Interfaces ──────────────────────────────────────────────────

export interface DocumentReference {
  type: "document";
  id: string;
  path: string;
}

export interface CollectionReference {
  type: "collection";
  id: string;
  path: string;
}

export interface WhereConstraint {
  type: "where";
  field: string;
  op: string;
  value: any;
}

export interface OrderByConstraint {
  type: "orderBy";
  field: string;
  dir: "asc" | "desc";
}

export interface LimitConstraint {
  type: "limit";
  count: number;
}

export type Constraint = WhereConstraint | OrderByConstraint | LimitConstraint;

export interface Query {
  type: "query";
  collectionRef: CollectionReference;
  constraints: Constraint[];
}

export interface DocumentSnapshot {
  id: string;
  exists: () => boolean;
  data: () => any;
  ref: DocumentReference;
}

export interface QuerySnapshot {
  docs: QueryDocumentSnapshot[];
  empty: boolean;
  size: number;
  forEach: (callback: (doc: QueryDocumentSnapshot) => void) => void;
}

export interface QueryDocumentSnapshot {
  id: string;
  exists: () => boolean;
  data: () => any;
  ref: DocumentReference;
}

export interface LocalUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  metadata: {
    lastSignInTime?: string;
    creationTime?: string;
  };
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
}

// ─── Mock Database Token ──────────────────────────────────────────

export const db = { type: "local-firestore" };

// ─── Reference Constructors ───────────────────────────────────────

function cleanPathSegments(segments: (string | undefined | null)[]): string[] {
  return segments
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .flatMap((s) => s.replace(/\\/g, "/").split("/"))
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== "." && s !== "..");
}

function generateCryptoId(): string {
  if (typeof crypto !== "undefined") {
    if (typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    if (typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  }
  throw new Error("Cryptographically secure random generator is unavailable.");
}

export function doc(dbOrCol: any, ...pathSegments: string[]): DocumentReference {
  if (dbOrCol && dbOrCol.type === "collection") {
    const id = generateCryptoId();
    const path = `${dbOrCol.path}/${id}`;
    return { type: "document", id, path };
  }
  const clean = cleanPathSegments(pathSegments);
  const path = clean.join("/");
  const id = clean[clean.length - 1] || "";
  return { type: "document", id, path };
}

export function collection(_dbInstance: any, ...pathSegments: string[]): CollectionReference {
  const clean = cleanPathSegments(pathSegments);
  const path = clean.join("/");
  const id = clean[clean.length - 1] || "";
  return { type: "collection", id, path };
}

// ─── Query Constraint Builders ───────────────────────────────────

export function query(collectionRef: CollectionReference, ...constraints: Constraint[]): Query {
  return { type: "query", collectionRef, constraints };
}

export function where(field: string, op: string, value: any): WhereConstraint {
  return { type: "where", field, op, value };
}

export function orderBy(field: string, dir: "asc" | "desc" = "asc"): OrderByConstraint {
  return { type: "orderBy", field, dir };
}

export function limit(count: number): LimitConstraint {
  return { type: "limit", count };
}

// ─── IndexedDB Storage Accessors ──────────────────────────────────

let localDbLogQueue: string[] = [];
let isLocalDbFlushing = false;
let localDbFlushTimer: ReturnType<typeof setTimeout> | null = null;
const LOCAL_DB_LOG_MAX_BYTES = 100_000; // 100KB max log file size
const LOCAL_DB_FLUSH_DELAY = 5_000; // 5 seconds debounce

async function flushLocalDbLogQueue() {
  if (isLocalDbFlushing || localDbLogQueue.length === 0) return;
  isLocalDbFlushing = true;
  try {
    const { writeTextFile, BaseDirectory } = await import("@tauri-apps/plugin-fs");
    let windowLabel = "unknown";
    try {
      windowLabel = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label || "unknown";
    } catch {}
    const logFile = `w_localdb_${windowLabel}_debug.log`;
    const toWrite = localDbLogQueue.join("\n");
    localDbLogQueue = [];

    // Always overwrite — logs are ephemeral debug data, not worth reading 160K lines
    const trimmed = toWrite.length > LOCAL_DB_LOG_MAX_BYTES
      ? toWrite.slice(-LOCAL_DB_LOG_MAX_BYTES)
      : toWrite;
    await writeTextFile(logFile, trimmed, { baseDir: BaseDirectory.AppData });
  } catch (e) {
    // Silently fail — logging should never block the app
  } finally {
    isLocalDbFlushing = false;
    if (localDbLogQueue.length > 0) {
      scheduleLogFlush();
    }
  }
}

function scheduleLogFlush() {
  if (localDbFlushTimer) return; // already scheduled
  localDbFlushTimer = setTimeout(() => {
    localDbFlushTimer = null;
    flushLocalDbLogQueue().catch(() => {});
  }, LOCAL_DB_FLUSH_DELAY);
}

function localDbLogDebug(msg: string) {
  if (import.meta.env.DEV && typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
    const logLine = `[${new Date().toISOString()}] [localDb]: ${msg}`;
    localDbLogQueue.push(logLine);
    scheduleLogFlush();
  }
}

const collectionWriteQueues = new Map<string, Promise<unknown>>();

/**
 * Serializes read-modify-write updates per lock key so concurrent
 * writes (e.g. multi-day timetable updates) never clobber sibling documents.
 */
function withCollectionWriteLock<T>(parentPath: string, task: () => Promise<T>): Promise<T> {
  const prev = collectionWriteQueues.get(parentPath) ?? Promise.resolve();
  const next = prev.then(task, task);
  const cleanup = next
    .then(() => undefined, () => undefined)
    .finally(() => {
      if (collectionWriteQueues.get(parentPath) === cleanup) {
        collectionWriteQueues.delete(parentPath);
      }
    });
  collectionWriteQueues.set(parentPath, cleanup);
  return next;
}

/**
 * Global FIFO write lock serializing setDoc, updateDoc, deleteDoc, writeBatch,
 * runTransaction, and pullAndMergeFromGoogleDrive read-merge-write phases.
 */
function withDbWriteLock<T>(task: () => Promise<T>): Promise<T> {
  return withCollectionWriteLock("__db_write__", task);
}

// ─── Optional v3 Dual-Layer LocalDB Encryption & Sub-Window Proxy ──

interface EncryptedDbRecord {
  __wEncryptedDb: true;
  encrypted: DualEncryptedPayload;
}

const ALLOWED_SUBWINDOW_SOURCES = new Set([
  "widget",
  "sticky-overlay",
  "tray-menu",
  "todo-creator",
]);

const ALLOWED_SUBCOLLECTIONS = new Set([
  "groups",
  "habits",
  "logs",
  "todos",
  "sticky-notes",
  "undoHistory",
  "timetable",
]);

function isEncryptedDbRecord(val: unknown): val is EncryptedDbRecord {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const rec = val as Record<string, unknown>;
  return rec.__wEncryptedDb === true && isDualEncryptedPayload(rec.encrypted);
}

function extractUidFromStorageKey(storageKey: string): string | null {
  if (storageKey.startsWith("w_doc_users/")) {
    const rest = storageKey.slice("w_doc_users/".length);
    const uid = rest.split("/")[0];
    return uid || null;
  }
  if (storageKey.startsWith("w_col_users/")) {
    const rest = storageKey.slice("w_col_users/".length);
    const uid = rest.split("/")[0];
    return uid || null;
  }
  return null;
}

function extractUidFromPath(path: string): string | null {
  const parts = path.split("/");
  if (parts[0] === "users" && parts.length >= 2 && parts[1]) {
    return parts[1];
  }
  return null;
}

function getCurrentWindowLabel(): string {
  try {
    if (typeof window !== "undefined") {
      return (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label || "main";
    }
  } catch {
    // ignore
  }
  return "main";
}

function shouldProxyThroughMain(path: string): boolean {
  if (!isTauri() || isPrimaryTauriWindow()) return false;
  const uid = extractUidFromPath(path);
  if (!uid) return false;
  return getEncryptionPolicy(uid).localDbEncrypted;
}

async function syncRemoteCloudMetadataSafely(
  uid: string,
  rawMeta: unknown,
  isAuthenticatedV3Envelope: boolean
): Promise<void> {
  if (!rawMeta || typeof rawMeta !== "object" || Array.isArray(rawMeta)) return;
  const meta = rawMeta as { policy?: Record<string, unknown>; vaultEnvelope?: unknown };
  const localPolicy = getEncryptionPolicy(uid);
  const localEnvelope = getStoredVaultEnvelope(uid);

  if (!localEnvelope && !localPolicy.vaultEnabled) {
    // Fresh device with no local vault yet: adopt cloud vault flags only (keep device-local storage flags false until migrated)
    if (meta.vaultEnvelope) {
      try {
        const validEnv = validateVaultEnvelope(meta.vaultEnvelope);
        applyRemoteEncryptionMetadata(uid, {
          vaultEnvelope: validEnv,
          policy: {
            version: 1,
            vaultEnabled: meta.policy?.vaultEnabled === true,
            localDbEncrypted: false,
            localNotesDualLayer: false,
            driveStateEncrypted: meta.policy?.driveStateEncrypted === true,
            driveNotesEncrypted: meta.policy?.driveNotesEncrypted === true,
            backupEncrypted: false,
            purgePlaintextDriveRevisions: meta.policy?.purgePlaintextDriveRevisions !== false,
            updatedAt: typeof meta.policy?.updatedAt === "number" ? meta.policy.updatedAt : Date.now(),
          },
        });
      } catch {
        // ignore invalid remote vault metadata
      }
    }
    return;
  }

  // Existing device: refuse unauthenticated envelope swaps and verify vaultId / active DEK match
  if (meta.vaultEnvelope && isAuthenticatedV3Envelope) {
    try {
      const validEnv = validateVaultEnvelope(meta.vaultEnvelope);
      const sameVault = !localEnvelope || validEnv.vaultId === localEnvelope.vaultId;
      const isNewerOrSame = !localEnvelope || validEnv.updatedAt >= localEnvelope.updatedAt;
      if (sameVault && isNewerOrSame) {
        const activeDek = await getActiveVaultDek();
        const matchesDek = !activeDek || (await verifyDekMatchesVault(validEnv, activeDek));
        if (matchesDek) {
          saveStoredVaultEnvelope(uid, validEnv);
        } else {
          console.error("[LocalDB] SECURITY SKIP: Remote vaultEnvelope failed DEK match verification.");
        }
      } else if (!sameVault) {
        console.error("[LocalDB] SECURITY SKIP: Remote vaultEnvelope vaultId does not match local vault.");
      }
    } catch {
      // ignore invalid remote vault envelope
    }
  }
  const remoteUpdatedAt =
    typeof meta.policy?.updatedAt === "number" && Number.isFinite(meta.policy.updatedAt)
      ? meta.policy.updatedAt
      : 0;
  if (remoteUpdatedAt > localPolicy.updatedAt && meta.policy) {
    try {
      const nextDriveState =
        typeof meta.policy.driveStateEncrypted === "boolean"
          ? meta.policy.driveStateEncrypted
          : localPolicy.driveStateEncrypted;
      const nextDriveNotes =
        typeof meta.policy.driveNotesEncrypted === "boolean"
          ? meta.policy.driveNotesEncrypted
          : localPolicy.driveNotesEncrypted;
      const nextPurge =
        typeof meta.policy.purgePlaintextDriveRevisions === "boolean"
          ? meta.policy.purgePlaintextDriveRevisions
          : localPolicy.purgePlaintextDriveRevisions;
      if (
        nextDriveState !== localPolicy.driveStateEncrypted ||
        nextDriveNotes !== localPolicy.driveNotesEncrypted ||
        nextPurge !== localPolicy.purgePlaintextDriveRevisions
      ) {
        updateEncryptionPolicy(uid, {
          driveStateEncrypted: nextDriveState,
          driveNotesEncrypted: nextDriveNotes,
          purgePlaintextDriveRevisions: nextPurge,
        });
      }
    } catch {
      // keep existing local policy if invariant check fails
    }
  }
}

function emitVaultUnlockRequired(uid: string, source: "drive-state" | "drive-notes" | "local-db"): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(
        new CustomEvent("w:vault-unlock-required", {
          detail: {
            uid,
            source,
            vaultEnvelope: getStoredVaultEnvelope(uid),
          },
        })
      );
    } catch {
      // ignore minimal test window stubs
    }
  }
}

function isAllowedSubwindowDbPath(path: string): boolean {
  const activeUid = auth.currentUser?.uid;
  if (!activeUid) return false;
  if (!path || path.includes("..") || path.includes("\\") || path.length > 300) return false;
  const parts = path.split("/");
  if (parts[0] !== "users" || parts[1] !== activeUid) return false;
  if (parts.length === 2) return true;
  if (parts.length === 3) return ALLOWED_SUBCOLLECTIONS.has(parts[2]);
  if (parts.length === 4) return ALLOWED_SUBCOLLECTIONS.has(parts[2]) && parts[3].length > 0;
  return false;
}

async function decodeStoredDbValue<T>(storageKey: string, raw: unknown, fallback: T): Promise<T> {
  if (raw === undefined || raw === null) return fallback;
  if (!isEncryptedDbRecord(raw)) {
    return raw as T;
  }
  const dek = await getActiveVaultDek();
  if (!dek) {
    const uid = extractUidFromStorageKey(storageKey);
    if (uid) emitVaultUnlockRequired(uid, "local-db");
    throw new Error(`[localDb Vault] Vault is locked; cannot decrypt "${storageKey}".`);
  }
  const plaintext = await decryptDualString(
    raw.encrypted,
    dek,
    "local-db",
    `idb:${storageKey}`
  );
  return JSON.parse(plaintext) as T;
}

async function encodeDbValueForStorage(
  storageKey: string,
  plain: unknown,
  forceEncrypt?: boolean
): Promise<unknown> {
  const uid = extractUidFromStorageKey(storageKey);
  const shouldEncrypt =
    forceEncrypt !== undefined
      ? forceEncrypt
      : Boolean(uid && getEncryptionPolicy(uid).localDbEncrypted);

  if (!shouldEncrypt) {
    return plain;
  }

  const dek = await getActiveVaultDek();
  if (!dek) {
    if (uid) emitVaultUnlockRequired(uid, "local-db");
    throw new Error(`[localDb Vault] Vault is locked; refusing plaintext write to "${storageKey}".`);
  }

  const encrypted = await encryptDualString(
    JSON.stringify(plain),
    dek,
    "local-db",
    `idb:${storageKey}`
  );
  return {
    __wEncryptedDb: true,
    encrypted,
  } satisfies EncryptedDbRecord;
}

async function readDbDocUnlocked(uid: string): Promise<any | null> {
  const key = `w_doc_users/${uid}`;
  const raw = await idbGet(key);
  return decodeStoredDbValue<any | null>(key, raw, null);
}

async function writeDbDocUnlocked(
  uid: string,
  data: any,
  forceEncrypt?: boolean
): Promise<void> {
  const key = `w_doc_users/${uid}`;
  const stored = await encodeDbValueForStorage(key, data, forceEncrypt);
  await idbSet(key, stored);
}

// ─── Sub-Window Main-Mediated Proxy Client (Zero Key Exposure) ───

interface VaultDbProxyRequest {
  reqId: string;
  source: string;
  op: "getDoc" | "getCollection" | "setDoc" | "updateDoc" | "deleteDoc";
  path: string;
  data?: unknown;
  options?: { merge?: boolean };
}

interface VaultDbProxyResponse {
  reqId: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

const pendingProxyRequests = new Map<
  string,
  { resolve: (val: any) => void; reject: (err: Error) => void }
>();
let proxyResponseListenerReady = false;
let proxyResponseListenerPromise: Promise<void> | null = null;

async function ensureProxyResponseListener(): Promise<void> {
  if (proxyResponseListenerReady) return;
  if (proxyResponseListenerPromise) return proxyResponseListenerPromise;
  proxyResponseListenerPromise = listen<VaultDbProxyResponse>("w_vault_db_res", (event) => {
    const payload = event.payload;
    if (!payload?.reqId) return;
    const entry = pendingProxyRequests.get(payload.reqId);
    if (!entry) return;
    pendingProxyRequests.delete(payload.reqId);
    if (payload.ok) {
      entry.resolve(payload.data);
    } else {
      entry.reject(new Error(payload.error || "[localDb Proxy] Operation denied or failed."));
    }
  })
    .then(() => {
      proxyResponseListenerReady = true;
    })
    .finally(() => {
      proxyResponseListenerPromise = null;
    });
  return proxyResponseListenerPromise;
}

async function callMainDbProxy<T>(
  op: VaultDbProxyRequest["op"],
  path: string,
  data?: unknown,
  options?: { merge?: boolean }
): Promise<T> {
  await ensureProxyResponseListener();
  const reqId = generateCryptoId();
  const source = getCurrentWindowLabel();
  if (!ALLOWED_SUBWINDOW_SOURCES.has(source)) {
    throw new Error(`[localDb Proxy] Window "${source}" is not authorized for DB proxy.`);
  }

  const responsePromise = new Promise<T>((resolve, reject) => {
    pendingProxyRequests.set(reqId, { resolve, reject });
  });

  await emitTo("main", "w_vault_db_req", {
    reqId,
    source,
    op,
    path,
    data,
    options,
  } satisfies VaultDbProxyRequest);

  try {
    return await withTimeout(responsePromise, 4000, `localDbProxy.${op}(${path})`);
  } catch (err) {
    pendingProxyRequests.delete(reqId);
    throw err;
  }
}

async function getCollectionMap(path: string): Promise<Record<string, any>> {
  if (shouldProxyThroughMain(path)) {
    const proxied = await callMainDbProxy<Record<string, any>>("getCollection", path);
    return proxied || {};
  }
  const key = `w_col_${path}`;
  localDbLogDebug(`getCollectionMap idbGet: ${key}`);
  const raw = await idbGet(key);
  return decodeStoredDbValue<Record<string, any>>(key, raw, {});
}

async function saveCollectionMap(
  path: string,
  map: Record<string, any>,
  forceEncrypt?: boolean
): Promise<void> {
  const key = `w_col_${path}`;
  localDbLogDebug(`saveCollectionMap start idbSet: ${key}`);
  const stored = await encodeDbValueForStorage(key, map, forceEncrypt);
  await idbSet(key, stored);
  localDbLogDebug(`saveCollectionMap end idbSet: ${key}`);
}

async function getDocumentDataUnlocked(path: string): Promise<any | null> {
  localDbLogDebug(`getDocumentData: ${path}`);
  if (shouldProxyThroughMain(path)) {
    return callMainDbProxy<any | null>("getDoc", path);
  }
  if (path.startsWith("users/") && path.split("/").length === 2) {
    const key = `w_doc_${path}`;
    const raw = await idbGet(key);
    return decodeStoredDbValue<any | null>(key, raw, null);
  }

  const parts = path.split("/");
  if (parts.length === 4) {
    const [col, uid, subcol, docId] = parts;
    const parentPath = `${col}/${uid}/${subcol}`;
    const map = await getCollectionMap(parentPath);
    return map[docId] || null;
  }

  return null;
}

async function getDocumentData(path: string): Promise<any | null> {
  return getDocumentDataUnlocked(path);
}

async function saveDocumentDataUnlocked(path: string, data: any): Promise<void> {
  localDbLogDebug(`saveDocumentData entry: ${path}`);
  if (path.startsWith("users/") && path.split("/").length === 2) {
    const key = `w_doc_${path}`;
    localDbLogDebug(`saveDocumentData users start idbSet: ${key}`);
    const stored = await encodeDbValueForStorage(key, data);
    await idbSet(key, stored);
    localDbLogDebug(`saveDocumentData users end idbSet: ${key}`);
    return;
  }

  const parts = path.split("/");
  if (parts.length === 4) {
    const [col, uid, subcol, docId] = parts;
    const parentPath = `${col}/${uid}/${subcol}`;
    localDbLogDebug(`saveDocumentData subcollection: ${parentPath}, docId: ${docId}`);
    const map = await getCollectionMap(parentPath);
    map[docId] = data;
    await saveCollectionMap(parentPath, map);
  }
}

async function deleteDocumentDataUnlocked(path: string): Promise<void> {
  if (path.startsWith("users/") && path.split("/").length === 2) {
    const key = `w_doc_${path}`;
    const raw = await idbGet(key);
    const current = await decodeStoredDbValue<any | null>(key, raw, null);
    if (current) {
      const stored = await encodeDbValueForStorage(key, {
        ...current,
        deleted: true,
        updatedAt: Date.now(),
      });
      await idbSet(key, stored);
    }
    return;
  }

  const parts = path.split("/");
  if (parts.length === 4) {
    const [col, uid, subcol, docId] = parts;
    const parentPath = `${col}/${uid}/${subcol}`;
    const map = await getCollectionMap(parentPath);
    map[docId] = {
      ...(map[docId] || {}),
      deleted: true,
      updatedAt: Date.now(),
    };
    await saveCollectionMap(parentPath, map);
  }
}

async function deleteDocumentData(path: string): Promise<void> {
  await withDbWriteLock(() => deleteDocumentDataUnlocked(path));
}

// LocalDB Proxy Server (runs strictly inside primary `main` window — DEK never leaves `main`)
if (typeof window !== "undefined" && isTauri() && isPrimaryTauriWindow()) {
  listen<VaultDbProxyRequest>("w_vault_db_req", async (event) => {
    const req = event.payload;
    if (!req || typeof req.reqId !== "string" || !ALLOWED_SUBWINDOW_SOURCES.has(req.source)) {
      return;
    }
    const reply = async (res: Omit<VaultDbProxyResponse, "reqId">) => {
      await emitTo(req.source, "w_vault_db_res", { reqId: req.reqId, ...res }).catch(() => {});
    };

    if (!isAllowedSubwindowDbPath(req.path)) {
      await reply({ ok: false, error: "[localDb Proxy] Unauthorized document path." });
      return;
    }

    try {
      if (req.op === "getDoc") {
        const data = await getDocumentDataUnlocked(req.path);
        await reply({ ok: true, data });
      } else if (req.op === "getCollection") {
        const parts = req.path.split("/");
        if (parts.length !== 3) {
          await reply({ ok: false, error: "[localDb Proxy] Invalid collection path." });
          return;
        }
        const map = await getCollectionMap(req.path);
        await reply({ ok: true, data: map });
      } else if (req.op === "setDoc") {
        const validated = validateDocumentPayload(req.data, req.path);
        const docRef: DocumentReference = {
          type: "document",
          id: req.path.split("/").pop() || "",
          path: req.path,
        };
        await withDbWriteLock(() => applySetUnlocked(docRef, validated, req.options));
        triggerListeners(req.path);
        triggerSync();
        await reply({ ok: true });
      } else if (req.op === "updateDoc") {
        const validated = validateDocumentPayload(req.data, req.path);
        const docRef: DocumentReference = {
          type: "document",
          id: req.path.split("/").pop() || "",
          path: req.path,
        };
        await withDbWriteLock(() => applyUpdateUnlocked(docRef, validated));
        triggerListeners(req.path);
        triggerSync();
        await reply({ ok: true });
      } else if (req.op === "deleteDoc") {
        await deleteDocumentData(req.path);
        triggerListeners(req.path);
        triggerSync();
        await reply({ ok: true });
      } else {
        await reply({ ok: false, error: "[localDb Proxy] Unsupported operation." });
      }
    } catch (err) {
      await reply({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }).catch(() => {});
}

// ─── Field Value Builders ────────────────────────────────────────

class ArrayUnionFieldValue {
  constructor(public elements: any[]) {}
}

export function arrayUnion(...elements: any[]) {
  return new ArrayUnionFieldValue(elements);
}

const DANGEROUS_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function serializeArrayUnionItem(val: any): string {
  if (val === null) return "null";
  if (typeof val === "object") {
    try {
      return `obj:${JSON.stringify(val)}`;
    } catch {
      return `ref:${String(val)}`;
    }
  }
  return `${typeof val}:${String(val)}`;
}

function applyArrayUnion(existing: unknown, elements: any[]): any[] {
  const result = Array.isArray(existing) ? [...existing] : [];
  const seen = new Set<string>(result.map(serializeArrayUnionItem));
  for (const el of elements) {
    const key = serializeArrayUnionItem(el);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(el);
    }
  }
  return result;
}

function setNestedField(obj: any, path: string, value: any) {
  const keys = path.split(".");
  for (const seg of keys) {
    if (!seg || DANGEROUS_PROTO_KEYS.has(seg)) {
      throw new Error(`[localDb Security] Blocked dangerous nested key segment "${seg}".`);
    }
  }
  let current = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (!Object.prototype.hasOwnProperty.call(current, k) || current[k] == null || typeof current[k] !== "object") {
      current[k] = {};
    }
    current = current[k];
  }

  const lastKey = keys[keys.length - 1];
  if (value instanceof ArrayUnionFieldValue) {
    current[lastKey] = applyArrayUnion(current[lastKey], value.elements);
  } else {
    current[lastKey] = value;
  }
}

// ─── Firestore Operations Implementation ──────────────────────────

export async function getDoc(docRef: DocumentReference): Promise<DocumentSnapshot> {
  localDbLogDebug(`getDoc: ${docRef.path}`);
  const data = await getDocumentData(docRef.path);
  const exists = data !== null && !data.deleted;
  return {
    id: docRef.id,
    exists: () => exists,
    data: () => exists ? data : null,
    ref: docRef,
  };
}

export async function getDocs(queryRef: Query | CollectionReference): Promise<QuerySnapshot> {
  const path = queryRef.type === "query" ? queryRef.collectionRef.path : queryRef.path;
  const map = await getCollectionMap(path);
  let docs = Object.entries(map)
    .map(([id, data]) => ({ id, ...(data as any) }))
    .filter(docVal => !docVal.deleted);

  if (queryRef.type === "query") {
    for (const c of queryRef.constraints) {
      if (c.type === "where") {
        const { field, op, value } = c;
        docs = docs.filter(docVal => {
          const val = docVal[field] !== undefined ? docVal[field] : (field === "date" ? docVal.id : undefined);
          if (op === "==") return val === value;
          if (op === "!=") return val !== value;
          if (op === ">") return val > value;
          if (op === "<") return val < value;
          if (op === ">=") return val >= value;
          if (op === "<=") return val <= value;
          return true;
        });
      }
    }

    for (const c of queryRef.constraints) {
      if (c.type === "orderBy") {
        const { field, dir } = c;
        docs.sort((a, b) => {
          const valA = a[field] !== undefined ? a[field] : (field === "date" ? a.id : undefined);
          const valB = b[field] !== undefined ? b[field] : (field === "date" ? b.id : undefined);
          if (valA === valB) return 0;
          if (valA == null) return 1;
          if (valB == null) return -1;
          if (dir === "asc") {
            return valA > valB ? 1 : -1;
          } else {
            return valA < valB ? 1 : -1;
          }
        });
      }
    }

    for (const c of queryRef.constraints) {
      if (c.type === "limit") {
        docs = docs.slice(0, c.count);
      }
    }
  }

  const resultDocs = docs.map(docData => {
    const originalData = { ...docData };
    if (originalData.date === undefined && path.includes("/logs")) {
      originalData.date = docData.id;
    }
    delete originalData.id;
    const docRefPath = `${path}/${docData.id}`;
    return {
      id: docData.id,
      exists: () => true,
      data: () => originalData,
      ref: { type: "document" as const, id: docData.id, path: docRefPath },
    };
  });

  return {
    docs: resultDocs,
    empty: resultDocs.length === 0,
    size: resultDocs.length,
    forEach(callback: (doc: QueryDocumentSnapshot) => void) {
      resultDocs.forEach(callback);
    }
  };
}

// ─── Data Access Layer Storage Validation Gate ───────────────────

export function validateDocumentPayload<T = any>(data: unknown, path: string): T {
  if (!path || typeof path !== "string" || path.trim().length === 0) {
    throw new Error("[localDb Security] Write rejected: Empty document path.");
  }
  if (path.includes("..") || path.includes("\\")) {
    throw new Error(`[localDb Security] Write rejected: Path traversal sequence detected in "${path}".`);
  }
  if (path.length > 300) {
    throw new Error(`[localDb Security] Write rejected: Path exceeds maximum length (300 chars): "${path}".`);
  }
  if (data == null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`[localDb Security] Write rejected at "${path}": Payload must be a non-null plain object.`);
  }

  // Recursive prototype pollution defense & key validation
  function sanitizeDeep(current: any, depth = 0): any {
    if (depth > 20) {
      throw new Error(`[localDb Security] Write rejected at "${path}": Nesting depth exceeds maximum (20).`);
    }
    if (current == null || typeof current !== "object") return current;
    if (current instanceof ArrayUnionFieldValue) {
      return new ArrayUnionFieldValue(
        current.elements.map((el) => sanitizeDeep(el, depth + 1))
      );
    }
    if (Array.isArray(current)) {
      return current.map(item => sanitizeDeep(item, depth + 1));
    }
    const clean: Record<string, any> = {};
    for (const [key, value] of Object.entries(current)) {
      if (
        DANGEROUS_PROTO_KEYS.has(key) ||
        (depth === 0 && key.includes(".") && key.split(".").some((seg) => DANGEROUS_PROTO_KEYS.has(seg)))
      ) {
        console.warn(`[localDb Security] Prototype pollution key "${key}" neutralized at path "${path}".`);
        continue;
      }
      clean[key] = sanitizeDeep(value, depth + 1);
    }
    return clean;
  }

  const cleanData = sanitizeDeep(data);

  // Size boundary check to prevent IndexedDB storage exhaustion DoS
  const isLargeEntity = path.includes("notes") || path.includes("log") || path.includes("backup");
  const MAX_BYTES = isLargeEntity ? 5_000_000 : 500_000;
  
  try {
    const serialized = JSON.stringify(cleanData);
    if (serialized.length > MAX_BYTES) {
      throw new Error(`[localDb Security] Write rejected: Payload size (${serialized.length} bytes) exceeds limit (${MAX_BYTES} bytes) at "${path}".`);
    }
  } catch (e: any) {
    if (e.message?.includes("exceeds limit")) throw e;
    throw new Error(`[localDb Security] Write rejected at "${path}": Non-serializable payload (circular reference detected).`);
  }

  return cleanData as T;
}

/**
 * Validates each document inside a merged subcollection individually so large
 * collections never trip the single-document 500KB payload cap.
 */
function validateMergedCollection(map: unknown, colPath: string): Record<string, any> {
  if (!map || typeof map !== "object" || Array.isArray(map)) {
    return {};
  }
  const cleanMap: Record<string, any> = {};
  for (const [docId, docVal] of Object.entries(map as Record<string, unknown>)) {
    if (
      !docId ||
      DANGEROUS_PROTO_KEYS.has(docId) ||
      docId.includes("..") ||
      docId.includes("/") ||
      docId.includes("\\")
    ) {
      console.warn(`[localDb Security] Dropped invalid document key "${docId}" in "${colPath}".`);
      continue;
    }
    cleanMap[docId] = validateDocumentPayload(docVal, `${colPath}/${docId}`);
  }
  return cleanMap;
}

async function applySetUnlocked(docRef: DocumentReference, validated: any, options?: { merge?: boolean }): Promise<void> {
  const now = Date.now();
  const dataWithTime = { ...validated, updatedAt: now };
  if (options?.merge) {
    const current = (await getDocumentDataUnlocked(docRef.path)) || {};
    await saveDocumentDataUnlocked(docRef.path, { ...current, ...dataWithTime });
  } else {
    await saveDocumentDataUnlocked(docRef.path, dataWithTime);
  }
}

async function applyUpdateUnlocked(docRef: DocumentReference, validated: Record<string, any>): Promise<void> {
  const now = Date.now();
  const currentData = (await getDocumentDataUnlocked(docRef.path)) || {};
  const updatedData = { ...currentData, updatedAt: now };

  for (const [key, value] of Object.entries(validated)) {
    if (key.includes(".")) {
      setNestedField(updatedData, key, value);
    } else if (value instanceof ArrayUnionFieldValue) {
      updatedData[key] = applyArrayUnion(updatedData[key], value.elements);
    } else {
      updatedData[key] = value;
    }
  }

  await saveDocumentDataUnlocked(docRef.path, updatedData);
}

export async function setDoc(docRef: DocumentReference, data: any, options?: { merge?: boolean }): Promise<void> {
  const validated = validateDocumentPayload(data, docRef.path);
  if (shouldProxyThroughMain(docRef.path)) {
    await callMainDbProxy("setDoc", docRef.path, validated, options);
    triggerListeners(docRef.path);
    return;
  }
  await withDbWriteLock(() => applySetUnlocked(docRef, validated, options));

  triggerListeners(docRef.path);
  triggerSync();
}

export async function updateDoc(docRef: DocumentReference, updates: Record<string, any>): Promise<void> {
  const validated = validateDocumentPayload(updates, docRef.path);
  if (shouldProxyThroughMain(docRef.path)) {
    await callMainDbProxy("updateDoc", docRef.path, validated);
    triggerListeners(docRef.path);
    return;
  }
  await withDbWriteLock(() => applyUpdateUnlocked(docRef, validated));

  triggerListeners(docRef.path);
  triggerSync();
}

export async function deleteDoc(docRef: DocumentReference): Promise<void> {
  if (shouldProxyThroughMain(docRef.path)) {
    await callMainDbProxy("deleteDoc", docRef.path);
    triggerListeners(docRef.path);
    return;
  }
  await deleteDocumentData(docRef.path);
  triggerListeners(docRef.path);
  triggerSync();
}

export async function addDoc(colRef: CollectionReference, data: any): Promise<DocumentReference> {
  const id = generateCryptoId();
  const docRef = doc(db, colRef.path, id);
  await setDoc(docRef, { ...data, id });
  return docRef;
}

// ─── Real-Time Listeners (pub/sub) ────────────────────────────────

interface ActiveListener {
  path: string;
  isCollection: boolean;
  callback: (snapshot: any) => void;
  onError?: (err: Error) => void;
  queryConstraints?: Constraint[];
}

const activeListeners = new Set<ActiveListener>();

export function onSnapshot(
  ref: DocumentReference | CollectionReference | Query,
  onNext: (snapshot: any) => void,
  onError?: (err: Error) => void
): () => void {
  let path = "";
  let isCollection = false;
  let queryConstraints: Constraint[] | undefined;

  if (ref.type === "document") {
    path = ref.path;
    isCollection = false;
  } else if (ref.type === "collection") {
    path = ref.path;
    isCollection = true;
  } else if (ref.type === "query") {
    path = ref.collectionRef.path;
    isCollection = true;
    queryConstraints = ref.constraints;
  }

  const listener: ActiveListener = {
    path,
    isCollection,
    callback: onNext,
    onError,
    queryConstraints,
  };

  activeListeners.add(listener);

  // Trigger initial load
  triggerInitialLoad(listener);

  return () => {
    activeListeners.delete(listener);
  };
}

const listenerLoadSeq = new WeakMap<ActiveListener, number>();

async function triggerInitialLoad(listener: ActiveListener) {
  const seq = (listenerLoadSeq.get(listener) ?? 0) + 1;
  listenerLoadSeq.set(listener, seq);
  try {
    const snap = await fetchSnapshotData(listener.path, listener.isCollection, listener.queryConstraints);
    if (!activeListeners.has(listener) || listenerLoadSeq.get(listener) !== seq) return;
    listener.callback(snap);
  } catch (err) {
    if (!activeListeners.has(listener) || listenerLoadSeq.get(listener) !== seq) return;
    if (listener.onError) listener.onError(err as Error);
  }
}

async function fetchSnapshotData(path: string, isCollection: boolean, queryConstraints?: Constraint[]): Promise<any> {
  if (!isCollection) {
    const data = await getDocumentData(path);
    const docId = path.split("/").pop() || "";
    const exists = data !== null && !data.deleted;
    return {
      id: docId,
      exists: () => exists,
      data: () => exists ? data : null,
      ref: { type: "document" as const, id: docId, path },
    };
  } else {
    const map = await getCollectionMap(path);
    let docs = Object.entries(map)
      .map(([id, data]) => ({ id, ...(data as any) }))
      .filter(docVal => !docVal.deleted);

    if (queryConstraints) {
      for (const c of queryConstraints) {
        if (c.type === "where") {
          const { field, op, value } = c;
          docs = docs.filter(docVal => {
            const val = docVal[field] !== undefined ? docVal[field] : (field === "date" ? docVal.id : undefined);
            if (op === "==") return val === value;
            if (op === "!=") return val !== value;
            if (op === ">") return val > value;
            if (op === "<") return val < value;
            if (op === ">=") return val >= value;
            if (op === "<=") return val <= value;
            return true;
          });
        }
      }

      for (const c of queryConstraints) {
        if (c.type === "orderBy") {
          const { field, dir } = c;
          docs.sort((a, b) => {
            const valA = a[field] !== undefined ? a[field] : (field === "date" ? a.id : undefined);
            const valB = b[field] !== undefined ? b[field] : (field === "date" ? b.id : undefined);
            if (valA === valB) return 0;
            if (valA == null) return 1;
            if (valB == null) return -1;
            if (dir === "asc") {
              return valA > valB ? 1 : -1;
            } else {
              return valA < valB ? 1 : -1;
            }
          });
        }
      }

      for (const c of queryConstraints) {
        if (c.type === "limit") {
          docs = docs.slice(0, c.count);
        }
      }
    }

    const resultDocs = docs.map(docData => {
      const originalData = { ...docData };
      if (originalData.date === undefined && path.includes("/logs")) {
        originalData.date = docData.id;
      }
      delete originalData.id;
      const docRefPath = `${path}/${docData.id}`;
      return {
        id: docData.id,
        exists: () => true,
        data: () => originalData,
        ref: { type: "document" as const, id: docData.id, path: docRefPath },
      };
    });

    return {
      docs: resultDocs,
      empty: resultDocs.length === 0,
      size: resultDocs.length,
      forEach(callback: (doc: QueryDocumentSnapshot) => void) {
        resultDocs.forEach(callback);
      }
    };
  }
}

// ─── Sync Notifications Across Webviews ───────────────────────────

function triggerListeners(path: string) {
  runLocalListeners(path);
  emit("w_localdb_write", { path }).catch(() => {});
}

function runLocalListeners(path: string) {
  for (const listener of activeListeners) {
    let matches = false;
    if (listener.path === path) {
      // 1. Exact match (document or collection)
      matches = true;
    } else if (listener.isCollection && path.startsWith(listener.path + "/")) {
      // 2. A document inside this collection was modified
      matches = true;
    } else if (listener.path.startsWith(path + "/")) {
      // 3. A parent path / container (e.g., "users/UID/logs" or "users/UID") was updated
      matches = true;
    }

    if (matches) {
      triggerInitialLoad(listener);
    }
  }
}

export function triggerLocalListenersForEverything(uid: string) {
  runLocalListeners(`users/${uid}`);
  runLocalListeners(`users/${uid}/groups`);
  runLocalListeners(`users/${uid}/habits`);
  runLocalListeners(`users/${uid}/logs`);
  runLocalListeners(`users/${uid}/todos`);
  runLocalListeners(`users/${uid}/sticky-notes`);
  runLocalListeners(`users/${uid}/undoHistory`);
  runLocalListeners(`users/${uid}/timetable`);
}

export function notifyDataChanged(uid: string) {
  triggerLocalListenersForEverything(uid);
  emit("w_localdb_write", { path: `users/${uid}` }).catch(() => {});
  emit("w_data_synced", { uid }).catch(() => {});
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("w:data-synced", { detail: { uid } }));
  }
}

if (typeof window !== "undefined") {
  listen("w_localdb_write", (event) => {
    const payload = event.payload as { path: string };
    if (payload?.path) {
      runLocalListeners(payload.path);
    }
  }).catch(() => {});

  listen("w_data_synced", (event) => {
    const payload = event.payload as { uid: string };
    if (payload?.uid) {
      triggerLocalListenersForEverything(payload.uid);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("w:data-synced", { detail: payload }));
      }
    }
  }).catch(() => {});
}

// ─── Batches & Transactions ───────────────────────────────────────

export function writeBatch(_dbInstance: any) {
  const operations: {
    type: "set" | "update" | "delete";
    docRef: DocumentReference;
    data?: any;
    options?: { merge?: boolean };
  }[] = [];

  return {
    set(docRef: DocumentReference, data: any, options?: { merge?: boolean }) {
      operations.push({ type: "set", docRef, data, options });
    },
    update(docRef: DocumentReference, data: any) {
      operations.push({ type: "update", docRef, data });
    },
    delete(docRef: DocumentReference) {
      operations.push({ type: "delete", docRef });
    },
    async commit() {
      // Pre-validate every operation before mutating storage to minimize partial writes
      const validatedOps = operations.map((op) => {
        if (op.type === "delete") {
          if (!op.docRef.path || op.docRef.path.includes("..") || op.docRef.path.includes("\\")) {
            throw new Error(`[localDb Security] Delete rejected: Invalid path "${op.docRef.path}".`);
          }
          return { ...op, validated: undefined };
        }
        return {
          ...op,
          validated: validateDocumentPayload(op.data, op.docRef.path),
        };
      });

      await withDbWriteLock(async () => {
        for (const op of validatedOps) {
          if (op.type === "set") {
            await applySetUnlocked(op.docRef, op.validated, op.options);
          } else if (op.type === "update") {
            await applyUpdateUnlocked(op.docRef, op.validated);
          } else {
            await deleteDocumentDataUnlocked(op.docRef.path);
          }
        }
      });

      const paths = new Set(validatedOps.map((op) => op.docRef.path));
      for (const p of paths) {
        triggerListeners(p);
      }
      if (validatedOps.length > 0) {
        triggerSync();
      }
    },
  };
}

export async function runTransaction(_dbInstance: any, callback: (transaction: any) => Promise<any>) {
  const modifiedPaths: string[] = [];

  const result = await withDbWriteLock(async () => {
    const updates: {
      ref: DocumentReference;
      data?: any;
      isSet?: boolean;
      isDelete?: boolean;
      options?: any;
    }[] = [];

    const transaction = {
      async get(docRef: DocumentReference): Promise<DocumentSnapshot> {
        const data = await getDocumentDataUnlocked(docRef.path);
        const exists = data !== null && !data.deleted;
        return {
          id: docRef.id,
          exists: () => exists,
          data: () => (exists ? data : null),
          ref: docRef,
        };
      },
      update(docRef: DocumentReference, data: any) {
        updates.push({ ref: docRef, data });
      },
      set(docRef: DocumentReference, data: any, options?: any) {
        updates.push({ ref: docRef, data, isSet: true, options });
      },
      delete(docRef: DocumentReference) {
        updates.push({ ref: docRef, isDelete: true });
      },
    };

    const txResult = await callback(transaction);

    // Pre-validate all queued writes before committing
    const validatedUpdates = updates.map((item) => {
      if (item.isDelete) {
        if (!item.ref.path || item.ref.path.includes("..") || item.ref.path.includes("\\")) {
          throw new Error(`[localDb Security] Transaction delete rejected: Invalid path "${item.ref.path}".`);
        }
        return { ...item, validated: undefined };
      }
      return {
        ...item,
        validated: validateDocumentPayload(item.data, item.ref.path),
      };
    });

    for (const item of validatedUpdates) {
      if (item.isDelete) {
        await deleteDocumentDataUnlocked(item.ref.path);
      } else if (item.isSet) {
        await applySetUnlocked(item.ref, item.validated, item.options);
      } else {
        await applyUpdateUnlocked(item.ref, item.validated);
      }
      modifiedPaths.push(item.ref.path);
    }

    return txResult;
  });

  if (modifiedPaths.length > 0) {
    const uniquePaths = new Set(modifiedPaths);
    for (const p of uniquePaths) {
      triggerListeners(p);
    }
    triggerSync();
  }

  return result;
}

// ─── Authentication Simulation & State ─────────────────────────────

const authListeners = new Set<(user: LocalUser | null) => void>();

export const auth = {
  get currentUser(): LocalUser | null {
    const userStr = localStorage.getItem("w_auth_user");
    if (!userStr) return null;
    try {
      const u = JSON.parse(userStr);
      if (!u || typeof u.uid !== "string" || !u.uid.trim()) {
        return null;
      }
      return {
        ...u,
        getIdToken: async () => "",
      };
    } catch {
      return null;
    }
  }
};

export function onAuthStateChanged(
  authInstanceOrCallback: any,
  callback?: (user: LocalUser | null) => void
) {
  const cb = typeof authInstanceOrCallback === "function" ? authInstanceOrCallback : callback;
  if (!cb) return () => {};
  authListeners.add(cb);
  cb(auth.currentUser);
  return () => {
    authListeners.delete(cb);
  };
}

function triggerAuthChange() {
  const user = auth.currentUser;
  for (const cb of authListeners) {
    cb(user);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === "w_auth_user") {
      triggerAuthChange();
      window.dispatchEvent(new CustomEvent("w:auth-changed"));
    }
  });
  if ((window as any).__TAURI_INTERNALS__) {
    listen("w_auth_changed", () => {
      triggerAuthChange();
      window.dispatchEvent(new CustomEvent("w:auth-changed"));
    }).catch(() => {});
  }
}

export async function signInAnonymously(_authInstance: any) {
  if (!import.meta.env.DEV) {
    throw new Error("Anonymous sign-in is disabled outside development builds.");
  }
  const mockUser: LocalUser = {
    uid: "local-user",
    email: null,
    displayName: "Guest User",
    photoURL: null,
    metadata: {
      lastSignInTime: new Date().toISOString(),
      creationTime: new Date().toISOString(),
    },
    getIdToken: async () => "",
  };
  localStorage.setItem("w_auth_user", JSON.stringify(mockUser));
  triggerAuthChange();
  return { user: mockUser };
}

export async function signOut() {
  // Invalidate any in-flight syncs/pulls so they cannot repopulate IDB after idbClear()
  dbGeneration++;
  if (syncTimeout) {
    window.clearTimeout(syncTimeout);
    syncTimeout = null;
  }
  hasPendingSync = false;

  localStorage.removeItem("w_auth_user");
  localStorage.removeItem("w-auth-mock");
  localStorage.removeItem("driveLinked");
  localStorage.removeItem("w_gdrive_state_modified_time");
  localStorage.removeItem("w_gdrive_state_last_sync");
  localStorage.removeItem("w_gdrive_last_poll");
  localStorage.removeItem("w_daily_reset_time");
  // Clear Google Tasks inbox caches and reset lockdown monitor state on sign-out
  try {
    const gtasksKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("w_gtasks_")) gtasksKeys.push(k);
    }
    gtasksKeys.forEach((k) => localStorage.removeItem(k));
  } catch {}
  try {
    const { resetLockdownMonitorState } = await import("../../features/lockdown/services/lockdownService");
    resetLockdownMonitorState();
  } catch {}
  if (pendingSyncRetryTimer !== null) {
    clearTimeout(pendingSyncRetryTimer);
    pendingSyncRetryTimer = null;
  }
  dbGeneration++;
  
  // Clear OAuth credentials, pending sticky completions, in-memory keys, and persisted Desktop DPAPI Vault DEK
  try {
    const { clearPendingCompletions } = await import("../../features/todos/services/todoService");
    clearPendingCompletions();
  } catch {}
  try {
    const { clearLocalWallpaperCache } = await import("../utils/storageUtils");
    clearLocalWallpaperCache();
  } catch {}
  resetEncryptionKeyCache();
  await clearPersistedVaultDek().catch((err) => {
    console.warn("[LocalDB] Failed to clear persisted Vault DEK on sign-out:", err);
  });
  const { clearOAuthTokens } = await import("./googleDriveService");
  await clearOAuthTokens();

  // Clear local IndexedDB cache on logout
  try {
    const { clear: idbClear } = await import("idb-keyval");
    await idbClear();
  } catch (err) {
    console.error("Failed to clear local cache on signout:", err);
  }

  triggerAuthChange();
}

export async function deleteUser(_user: LocalUser): Promise<void> {
  await signOut();
}

// ─── Google Drive Data Syncing & Merging Engine ───────────────────

let dbGeneration = 0;
let syncTimeout: number | null = null;
let pendingSyncRetryTimer: ReturnType<typeof setTimeout> | null = null;
let isSyncing = false;
let hasPendingSync = false;
let activeSyncPromise: Promise<any> | null = null;

export function triggerSync() {
  if (syncTimeout) window.clearTimeout(syncTimeout);
  syncTimeout = window.setTimeout(async () => {
    syncTimeout = null;
    await syncToGoogleDrive();
  }, 250);
}

/**
 * Flushes any debounced state upload and pending Drive notes immediately (e.g. on app quit).
 */
export async function flushSyncNow(): Promise<void> {
  if (!isSyncCapableContext()) return;

  let hadPendingTimeout = false;
  if (syncTimeout) {
    window.clearTimeout(syncTimeout);
    syncTimeout = null;
    hadPendingTimeout = true;
  }

  if (activeSyncPromise) {
    await activeSyncPromise.catch(() => {});
  }

  if (!auth.currentUser || localStorage.getItem("driveLinked") !== "true") {
    return;
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return;
  }

  if (hadPendingTimeout || hasPendingSync) {
    await syncToGoogleDrive();
  }

  const { runBackgroundSync } = await import("./googleDriveService");
  await runBackgroundSync();
}

export async function syncToGoogleDrive(options?: { purgeRevisions?: boolean; throwOnError?: boolean }) {
  const throwOnError = Boolean(options?.throwOnError);
  if (!isSyncCapableContext()) {
    if (throwOnError) throw new Error("Google Drive sync is unavailable in this window.");
    return;
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    if (throwOnError) throw new Error("You are offline. Reconnect and try again.");
    return;
  }
  if (isSyncing) {
    hasPendingSync = true;
    if (throwOnError && activeSyncPromise) {
      await activeSyncPromise.catch(() => {});
      if (isSyncing) throw new Error("Another sync is already in progress. Try again shortly.");
    } else {
      return;
    }
  }
  const user = auth.currentUser;
  if (!user) {
    if (throwOnError) throw new Error("Not authenticated.");
    return;
  }

  const isLinked = localStorage.getItem("driveLinked") === "true";
  if (!isLinked) {
    if (throwOnError) throw new Error("Google Drive is not linked on this device.");
    return;
  }

  const myGen = dbGeneration;
  const expectedUid = user.uid;
  isSyncing = true;
  let capturedError: unknown = null;

  let currentPromise: Promise<void> | null = null;
  currentPromise = (async () => {
    try {
      do {
        if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
          break;
        }
        hasPendingSync = false;
        const accessToken = await getValidAccessToken();
        if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
          break;
        }
        if (!accessToken) {
          console.warn("[LocalDB] State upload aborted: No valid access token.");
          if (throwOnError) throw new Error("Google Drive session expired. Please re-link Drive.");
          break;
        }

        const uid = user.uid;
        const policy = getEncryptionPolicy(uid);
        const rawUserDoc = await readDbDocUnlocked(uid);
        if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
          break;
        }
        if (!rawUserDoc) {
          break;
        }

        // Security: Never sync local API credentials (groqApiKey) to cloud Drive state
        const userDoc = { ...rawUserDoc };
        if (userDoc.settings && typeof userDoc.settings === "object") {
          const { groqApiKey: _stripped, ...safeSettings } = userDoc.settings;
          userDoc.settings = safeSettings;
        }

        const groups = await getCollectionMap(`users/${uid}/groups`);
        const habits = await getCollectionMap(`users/${uid}/habits`);
        const logs = await getCollectionMap(`users/${uid}/logs`);
        const todos = await getCollectionMap(`users/${uid}/todos`);
        const stickyNotes = await getCollectionMap(`users/${uid}/sticky-notes`);
        const undoHistory = await getCollectionMap(`users/${uid}/undoHistory`);
        const timetable = await getCollectionMap(`users/${uid}/timetable`);

        if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
          break;
        }

        const statePayload = {
          version: 2,
          ownerEmail: user.email || null,
          ownerUid: user.uid,
          user: userDoc,
          groups,
          habits,
          logs,
          todos,
          stickyNotes,
          undoHistory,
          timetable,
          updatedAt: Date.now(),
        };

        const shouldAttachEncryptionMeta =
          policy.vaultEnabled || hasAnyEncryptionEnabled(policy) || policy.updatedAt > 0;
        const encryptionMeta = shouldAttachEncryptionMeta
          ? exportRemoteEncryptionMetadata(uid)
          : undefined;

        let uploadContent: string;
        if (policy.driveStateEncrypted) {
          const normalizedOwnerEmail = (user.email || "").toLowerCase().trim();
          if (!normalizedOwnerEmail) {
            console.error("[LocalDB] SECURITY ABORT: Cannot upload encrypted v3 state without verified ownerEmail.");
            if (throwOnError) throw new Error("Verified account email is required for encrypted Drive state upload.");
            break;
          }
          const dek = await getActiveVaultDek();
          if (!dek || !encryptionMeta?.vaultEnvelope) {
            console.warn("[LocalDB] Encrypted Drive upload aborted: Vault is locked or missing envelope.");
            emitVaultUnlockRequired(uid, "drive-state");
            if (throwOnError) throw new Error("Vault is locked or missing its envelope.");
            break;
          }
          const encrypted = await encryptDualString(
            JSON.stringify(statePayload),
            dek,
            "drive-state",
            `drive-state:${normalizedOwnerEmail}`
          );
          const unsignedEnvelope = {
            version: 3 as const,
            ownerEmail: user.email || null,
            ownerUid: user.uid,
            encrypted,
            encryptionMeta,
            updatedAt: Date.now(),
          };
          const hmacKey = await deriveIntegrityHmacKey(dek, ["sign"]);
          const hmacSha256 = await computePayloadHmacSha256(unsignedEnvelope, hmacKey);
          uploadContent = JSON.stringify({ ...unsignedEnvelope, hmacSha256 }, null, 2);
        } else if (encryptionMeta) {
          const unsignedPlain = { ...statePayload, encryptionMeta };
          const integritySha256 = await computePayloadSha256(unsignedPlain);
          uploadContent = JSON.stringify({ ...unsignedPlain, integritySha256 }, null, 2);
        } else {
          const integritySha256 = await computePayloadSha256(statePayload);
          uploadContent = JSON.stringify({ ...statePayload, integritySha256 }, null, 2);
        }

        const modifiedTime = await uploadStateToDrive(accessToken, uploadContent, options);

        if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
          break;
        }
        localStorage.setItem("w_gdrive_state_last_sync", Date.now().toString());
        localStorage.setItem("w_gdrive_state_modified_time", modifiedTime);
        console.info("[LocalDB] State uploaded successfully at", new Date().toLocaleTimeString());
      } while (hasPendingSync && dbGeneration === myGen);
    } catch (err) {
      capturedError = err;
      console.error("[LocalDB] Background state upload to Google Drive failed:", err);
    } finally {
      isSyncing = false;
      if (activeSyncPromise === currentPromise) {
        activeSyncPromise = null;
      }
      if (hasPendingSync && dbGeneration === myGen) {
        hasPendingSync = false;
        if (pendingSyncRetryTimer !== null) clearTimeout(pendingSyncRetryTimer);
        pendingSyncRetryTimer = setTimeout(() => {
          pendingSyncRetryTimer = null;
          if (dbGeneration === myGen) {
            syncToGoogleDrive().catch(console.error);
          }
        }, 50);
      }
    }
  })();

  activeSyncPromise = currentPromise;
  await currentPromise;
  if (throwOnError && capturedError) {
    throw capturedError;
  }
}

/**
 * Forces an immediate Drive state upload with optional file replacement to purge
 * older plaintext Google Drive revision history.
 */
export async function reuploadDriveStateNow(options?: {
  purgeRevisions?: boolean;
  throwOnError?: boolean;
}): Promise<void> {
  if (activeSyncPromise) {
    await activeSyncPromise.catch(() => {});
  }
  await syncToGoogleDrive(options);
}

/**
 * Migrates all local IndexedDB records for `uid` between encrypted v3 dual-layer
 * and standard plaintext format, verifying every roundtrip before committing.
 */
export async function migrateLocalDbEncryption(
  uid: string,
  enable: boolean
): Promise<{ migratedKeys: number }> {
  const dek = await getActiveVaultDek();
  if (enable && !dek) {
    throw new Error("[localDb Vault] Unlock or create a Vault before enabling local DB encryption.");
  }

  return withDbWriteLock(async () => {
    let migratedKeys = 0;
    const subcollections = [
      "groups",
      "habits",
      "logs",
      "todos",
      "sticky-notes",
      "undoHistory",
      "timetable",
    ];

    const userKey = `w_doc_users/${uid}`;
    const rawUser = await idbGet(userKey);
    if (rawUser !== undefined && rawUser !== null) {
      const plainUser = await decodeStoredDbValue<any>(userKey, rawUser, null);
      if (plainUser !== null) {
        const nextStored = await encodeDbValueForStorage(userKey, plainUser, enable);
        await idbSet(userKey, nextStored);
        migratedKeys++;
      }
    }

    for (const col of subcollections) {
      const colPath = `users/${uid}/${col}`;
      const colKey = `w_col_${colPath}`;
      const rawCol = await idbGet(colKey);
      if (rawCol === undefined || rawCol === null) continue;
      const plainCol = await decodeStoredDbValue<Record<string, any>>(colKey, rawCol, {});
      const nextStored = await encodeDbValueForStorage(colKey, plainCol, enable);
      await idbSet(colKey, nextStored);
      migratedKeys++;
    }

    return { migratedKeys };
  });
}

export async function pullAndMergeFromGoogleDrive(force = false): Promise<boolean> {
  if (!isSyncCapableContext()) {
    return false;
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return false;
  }
  if (isSyncing) {
    if (force && activeSyncPromise) {
      await activeSyncPromise.catch(() => {});
      if (isSyncing) return false;
    } else {
      return false;
    }
  }
  const user = auth.currentUser;
  if (!user) return false;

  const isLinked = localStorage.getItem("driveLinked") === "true";
  if (!isLinked) return false;

  const myGen = dbGeneration;
  const expectedUid = user.uid;
  isSyncing = true;

  let currentPromise: Promise<boolean> | null = null;
  currentPromise = (async (): Promise<boolean> => {
    try {
      const accessToken = await getValidAccessToken();
      if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
        return false;
      }
      if (!accessToken) {
        console.warn("[LocalDB] State pull aborted: No valid access token.");
        return false;
      }

      const uid = user.uid;
      let localUserDoc: any = null;
      try {
        localUserDoc = await readDbDocUnlocked(uid);
      } catch (err) {
        console.warn("[LocalDB] Local user doc cannot be read (vault locked):", err);
        return false;
      }
      if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
        return false;
      }
      const isLocallyLocked = localUserDoc?.strikes?.current >= 5;

      // If force is true or user is currently locked out locally, bypass modifiedTime check
      const ifModifiedSince = (force || isLocallyLocked)
        ? undefined
        : (localStorage.getItem("w_gdrive_state_modified_time") || undefined);

      const remoteData = await downloadStateFromDrive(accessToken, ifModifiedSince, force || isLocallyLocked);
      if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
        return false;
      }
      if (!remoteData || remoteData.notModified) {
        return false;
      }

      const { content, modifiedTime } = remoteData;
      const lastRemoteModifiedTime = localStorage.getItem("w_gdrive_state_modified_time");

      if (!force && !isLocallyLocked && lastRemoteModifiedTime && lastRemoteModifiedTime === modifiedTime) {
        console.info("[LocalDB] Google Drive state is already in sync. Skipping pull.");
        return false;
      }

      let remoteState: any = null;
      const parsedEnvelope = JSON.parse(content);
      const localPolicy = getEncryptionPolicy(uid);
      const normalizedLocalEmail = typeof user.email === "string"
        ? user.email.toLowerCase().trim()
        : "";

      // ─── v3 Dual-Layer Encrypted Drive Envelope ───
      if (parsedEnvelope && parsedEnvelope.version === 3 && isDualEncryptedPayload(parsedEnvelope.encrypted)) {
        const normalizedOuterEmail = typeof parsedEnvelope.ownerEmail === "string"
          ? parsedEnvelope.ownerEmail.toLowerCase().trim()
          : "";
        if (!normalizedOuterEmail || (normalizedLocalEmail && normalizedOuterEmail !== normalizedLocalEmail)) {
          console.error("[LocalDB] SECURITY ABORT: v3 remote state ownerEmail mismatch.");
          return false;
        }

        // Verify keyed HMAC-SHA256 before trusting or storing any metadata
        const dek = await getActiveVaultDek();
        if (!dek) {
          // Only adopt envelope on a fresh device with no local vault yet
          if (parsedEnvelope.encryptionMeta) {
            await syncRemoteCloudMetadataSafely(uid, parsedEnvelope.encryptionMeta, false);
          }
          console.info("[LocalDB] Encrypted v3 Drive state detected; awaiting vault unlock.");
          emitVaultUnlockRequired(uid, "drive-state");
          return false;
        }

        if (typeof parsedEnvelope.hmacSha256 !== "string") {
          console.error("[LocalDB] SECURITY ABORT: v3 remote state missing required hmacSha256.");
          return false;
        }
        const { hmacSha256, ...unsignedEnvelope } = parsedEnvelope;
        const hmacKey = await deriveIntegrityHmacKey(dek, ["verify"]);
        const hmacValid = await verifyPayloadHmacSha256(unsignedEnvelope, hmacSha256, hmacKey);
        if (!hmacValid) {
          console.error("[LocalDB] SECURITY ABORT: v3 remote state hmacSha256 verification failed.");
          return false;
        }

        // Only update stored vault envelope after HMAC succeeds
        if (parsedEnvelope.encryptionMeta) {
          await syncRemoteCloudMetadataSafely(uid, parsedEnvelope.encryptionMeta, true);
        }

        try {
          const decryptedText = await decryptDualString(
            parsedEnvelope.encrypted,
            dek,
            "drive-state",
            `drive-state:${normalizedOuterEmail}`
          );
          remoteState = JSON.parse(decryptedText);
          // Prevent inner/outer ownerEmail substitution
          const innerEmail = typeof remoteState?.ownerEmail === "string"
            ? remoteState.ownerEmail.toLowerCase().trim()
            : "";
          if (innerEmail && innerEmail !== normalizedOuterEmail) {
            console.error("[LocalDB] SECURITY ABORT: v3 inner ownerEmail mismatch.");
            return false;
          }
        } catch (err) {
          console.error("[LocalDB] v3 Drive state decryption failed:", err);
          return false;
        }
      } else {
        // Anti-downgrade guard: reject unexpected plaintext Drive state when local policy requires encryption
        if (localPolicy.driveStateEncrypted) {
          const remoteMeta = parsedEnvelope?.encryptionMeta;
          const remoteUpdatedAt = Number(remoteMeta?.policy?.updatedAt || 0);
          const remoteExplicitlyDisabled =
            remoteMeta?.policy?.driveStateEncrypted === false &&
            remoteUpdatedAt > localPolicy.updatedAt;
          if (!remoteExplicitlyDisabled) {
            console.error("[LocalDB] SECURITY ABORT: Refused plaintext Drive state while driveStateEncrypted is enabled.");
            if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
              window.dispatchEvent(new CustomEvent("w:vault-sync-conflict", { detail: { uid, source: "drive-state" } }));
            }
            return false;
          }
        }

        if (parsedEnvelope && parsedEnvelope.encrypted) {
          const decryptedText = await decryptNote(parsedEnvelope.encrypted);
          if (decryptedText) {
            try {
              remoteState = JSON.parse(decryptedText);
            } catch {
              // ignore
            }
          }
        }

        if (!remoteState && parsedEnvelope && typeof parsedEnvelope === "object") {
          remoteState = (parsedEnvelope.habits !== undefined || parsedEnvelope.todos !== undefined || parsedEnvelope.user !== undefined)
            ? parsedEnvelope
            : (parsedEnvelope.state || null);
        }

        if (!remoteState) {
          console.warn("[LocalDB] Unrecognized remote state format or decryption failed.");
          return false;
        }

        // ─── Integrity Verification (OWASP A08) for legacy/plaintext states ───
        if ("integritySha256" in remoteState && remoteState.integritySha256 !== undefined) {
          if (typeof remoteState.integritySha256 !== "string") {
            console.error("[LocalDB] SECURITY ABORT: Remote state integritySha256 has invalid type.");
            return false;
          }
          const { integritySha256, ...unsignedState } = remoteState;
          const digestValid = await verifyPayloadSha256(unsignedState, integritySha256);
          if (!digestValid) {
            console.error("[LocalDB] SECURITY ABORT: Remote state integritySha256 verification failed.");
            return false;
          }
        }

        // Propagate valid remote vault envelope only on fresh devices (never swap existing vault from unkeyed JSON)
        if (parsedEnvelope?.encryptionMeta) {
          await syncRemoteCloudMetadataSafely(uid, parsedEnvelope.encryptionMeta, false);
        }
      }

      if (!remoteState) {
        console.warn("[LocalDB] Unrecognized remote state format or decryption failed.");
        return false;
      }

      const normalizedRemoteEmail = typeof remoteState.ownerEmail === "string"
        ? remoteState.ownerEmail.toLowerCase().trim()
        : "";

      if (normalizedRemoteEmail && normalizedLocalEmail && normalizedRemoteEmail !== normalizedLocalEmail) {
        console.error("[LocalDB] SECURITY ABORT: Remote state ownerEmail does not match authenticated user.");
        return false;
      }

      const hasVerifiedEmailMatch = Boolean(normalizedRemoteEmail && normalizedLocalEmail && normalizedRemoteEmail === normalizedLocalEmail);
      if (remoteState.ownerUid && user.uid && remoteState.ownerUid !== user.uid && !hasVerifiedEmailMatch) {
        console.error("[LocalDB] SECURITY ABORT: Remote state ownerUid mismatch without verified email match.");
        return false;
      }

      if (remoteState.version === 2 && !normalizedRemoteEmail) {
        console.error("[LocalDB] SECURITY ABORT: v2 remote state missing ownerEmail.");
        return false;
      }

      // Serialize local read-merge-write under the global DB write lock
      const mergedCommitted = await withDbWriteLock(async () => {
        if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
          return false;
        }

        const freshLocalUserDoc = await readDbDocUnlocked(uid);
        const localGroups = await getCollectionMap(`users/${uid}/groups`);
        const localHabits = await getCollectionMap(`users/${uid}/habits`);
        const localLogs = await getCollectionMap(`users/${uid}/logs`);
        const localTodos = await getCollectionMap(`users/${uid}/todos`);
        const localStickyNotes = await getCollectionMap(`users/${uid}/sticky-notes`);
        const localUndoHistory = await getCollectionMap(`users/${uid}/undoHistory`);
        const localTimetable = await getCollectionMap(`users/${uid}/timetable`);

        if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
          return false;
        }

        const mergedUser = mergeObject(freshLocalUserDoc, remoteState.user);
        if (mergedUser && typeof mergedUser === "object") {
          // Preserve local-only groqApiKey if present; never accept remote groqApiKey injection
          if (mergedUser.settings && typeof mergedUser.settings === "object") {
            delete mergedUser.settings.groqApiKey;
            if (freshLocalUserDoc?.settings?.groqApiKey) {
              mergedUser.settings.groqApiKey = freshLocalUserDoc.settings.groqApiKey;
            }
          }
          const boundedStrikes = sanitizeStrikesShape(mergedUser.strikes);
          if (boundedStrikes) {
            mergedUser.strikes = boundedStrikes;
          }
        }

        const sanitizedUser = mergedUser ? validateDocumentPayload(mergedUser, `users/${uid}`) : null;
        const mergedGroups = validateMergedCollection(mergeCollection(localGroups, remoteState.groups), `users/${uid}/groups`);
        const mergedHabits = validateMergedCollection(mergeCollection(localHabits, remoteState.habits), `users/${uid}/habits`);
        const mergedLogs = validateMergedCollection(mergeLogsCollection(localLogs, remoteState.logs), `users/${uid}/logs`);
        const mergedTodos = validateMergedCollection(mergeCollection(localTodos, remoteState.todos), `users/${uid}/todos`);
        const mergedStickyNotes = validateMergedCollection(mergeCollection(localStickyNotes, remoteState.stickyNotes), `users/${uid}/sticky-notes`);
        const mergedUndoHistory = validateMergedCollection(mergeCollection(localUndoHistory, remoteState.undoHistory), `users/${uid}/undoHistory`);
        const mergedTimetable = validateMergedCollection(mergeCollection(localTimetable, remoteState.timetable || {}), `users/${uid}/timetable`);

        if (dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
          return false;
        }

        await writeDbDocUnlocked(uid, sanitizedUser);
        await saveCollectionMap(`users/${uid}/groups`, mergedGroups);
        await saveCollectionMap(`users/${uid}/habits`, mergedHabits);
        await saveCollectionMap(`users/${uid}/logs`, mergedLogs);
        await saveCollectionMap(`users/${uid}/todos`, mergedTodos);
        await saveCollectionMap(`users/${uid}/sticky-notes`, mergedStickyNotes);
        await saveCollectionMap(`users/${uid}/undoHistory`, mergedUndoHistory);
        await saveCollectionMap(`users/${uid}/timetable`, mergedTimetable);
        return true;
      });

      if (!mergedCommitted || dbGeneration !== myGen || auth.currentUser?.uid !== expectedUid) {
        return false;
      }

      localStorage.setItem("w_gdrive_state_modified_time", modifiedTime);
      localStorage.setItem("w_gdrive_state_last_sync", Date.now().toString());
      localStorage.setItem(`w_migrated_v2_${uid}`, "true");

      console.info("[LocalDB] Google Drive state pulled and merged successfully.");
      notifyDataChanged(uid);
      return true;
    } catch (err) {
      console.error("[LocalDB] Background state pull/merge failed:", err);
      return false;
    } finally {
      isSyncing = false;
      if (activeSyncPromise === currentPromise) {
        activeSyncPromise = null;
      }
      if (hasPendingSync && dbGeneration === myGen) {
        hasPendingSync = false;
        if (pendingSyncRetryTimer !== null) clearTimeout(pendingSyncRetryTimer);
        pendingSyncRetryTimer = setTimeout(() => {
          pendingSyncRetryTimer = null;
          if (dbGeneration === myGen) {
            syncToGoogleDrive().catch(console.error);
          }
        }, 50);
      }
    }
  })();

  activeSyncPromise = currentPromise;
  return currentPromise;
}

function mergeObject(local: any, remote: any): any {
  if (!local) return remote;
  if (!remote) return local;

  const localTime = local.updatedAt || local.createdAt || 0;
  const remoteTime = remote.updatedAt || remote.createdAt || 0;

  const merged = remoteTime > localTime
    ? { ...local, ...remote }
    : { ...remote, ...local };

  // Deep-merge aesthetics (desktop/mobile) and wallpapers so cross-device edits don't overwrite each other
  if (remote.aesthetics || local.aesthetics) {
    const baseAes = remoteTime > localTime
      ? { ...(local.aesthetics || {}), ...(remote.aesthetics || {}) }
      : { ...(remote.aesthetics || {}), ...(local.aesthetics || {}) };
    if (local.aesthetics?.desktop || remote.aesthetics?.desktop) {
      baseAes.desktop = remoteTime > localTime
        ? { ...(local.aesthetics?.desktop || {}), ...(remote.aesthetics?.desktop || {}) }
        : { ...(remote.aesthetics?.desktop || {}), ...(local.aesthetics?.desktop || {}) };
    }
    if (local.aesthetics?.mobile || remote.aesthetics?.mobile) {
      baseAes.mobile = remoteTime > localTime
        ? { ...(local.aesthetics?.mobile || {}), ...(remote.aesthetics?.mobile || {}) }
        : { ...(remote.aesthetics?.mobile || {}), ...(local.aesthetics?.mobile || {}) };
    }
    merged.aesthetics = baseAes;
  }
  if (remote.wallpapers || local.wallpapers) {
    merged.wallpapers = remoteTime > localTime
      ? { ...(local.wallpapers || {}), ...(remote.wallpapers || {}) }
      : { ...(remote.wallpapers || {}), ...(local.wallpapers || {}) };
  }

  // Deep-merge settings so individual remote/local settings aren't wiped out by shallow object spread
  if (remote.settings || local.settings) {
    const remoteSettingsTime = remote.settings?.updatedAt ?? remoteTime;
    const localSettingsTime = local.settings?.updatedAt ?? localTime;
    const newerSettings = remoteSettingsTime > localSettingsTime
      ? { ...(local.settings || {}), ...(remote.settings || {}) }
      : { ...(remote.settings || {}), ...(local.settings || {}) };

    // Respect updatedAt before letting a stale side disable strikeSystemEnabled
    if (remote.settings?.strikeSystemEnabled === false || local.settings?.strikeSystemEnabled === false) {
      const remoteDisables = remote.settings?.strikeSystemEnabled === false;
      const localDisables = local.settings?.strikeSystemEnabled === false;
      if (remoteDisables && localDisables) {
        newerSettings.strikeSystemEnabled = false;
      } else if (remoteDisables && remoteSettingsTime >= localSettingsTime) {
        newerSettings.strikeSystemEnabled = false;
      } else if (localDisables && localSettingsTime > remoteSettingsTime) {
        newerSettings.strikeSystemEnabled = false;
      }
    }

    merged.settings = newerSettings;
  }

  // If strike system is disabled anywhere, force strikes.current = 0
  if (merged.settings?.strikeSystemEnabled === false) {
    merged.strikes = {
      ...(merged.strikes || {}),
      current: 0,
    };
  }

  const remoteLastActive = remote.lastActiveDate || "";
  const localLastActive = local.lastActiveDate || "";
  const remoteStrikesTime = remote.strikes?.updatedAt ?? remoteTime;
  const localStrikesTime = local.strikes?.updatedAt ?? localTime;

  // Prevent a stale remote snapshot from wiping newer local strikes or regressing lastActiveDate
  const remoteCanResetStrikes =
    remoteStrikesTime > localStrikesTime ||
    (remoteStrikesTime === localStrikesTime && remoteLastActive >= localLastActive);
  if (
    remote.strikes &&
    remote.strikes.current === 0 &&
    merged.strikes &&
    merged.strikes.current > 0 &&
    remoteCanResetStrikes
  ) {
    console.info("[LocalDB] Remote lockout resolution detected. Resetting current strikes to 0.");
    merged.strikes = {
      ...merged.strikes,
      current: 0,
    };
    if (remoteLastActive && remoteLastActive > (merged.lastActiveDate || "")) {
      merged.lastActiveDate = remote.lastActiveDate;
    }
  }

  // ── Multi-Device Freeze Reconciliation ──────────────────────────
  const remoteIsNewer = remoteTime >= localTime || remoteLastActive > localLastActive;

  // If remote shows freeze is not active, but local was falsely auto-frozen by dormant absence:
  if (
    remote.freeze && remote.freeze.active === false && local.freeze?.reason === "auto_absence" &&
    (remoteIsNewer || remoteLastActive >= (local.freeze.startDate || ""))
  ) {
    console.info("[LocalDB] Remote active state detected. Overriding false local auto-absence freeze.");
    merged.freeze = {
      ...(local.freeze || {}),
      active: false,
      reason: null,
      startDate: null,
      endDate: null,
    };
    if (remoteLastActive && remoteLastActive > (merged.lastActiveDate || "")) {
      merged.lastActiveDate = remote.lastActiveDate;
    }
  } else if (
    (!remote.freeze || remote.freeze.active === false) &&
    local.freeze?.reason === "auto_absence" &&
    Boolean(remoteLastActive) &&
    remoteLastActive >= (local.freeze.startDate || "")
  ) {
    console.info("[LocalDB] Remote active state without freeze detected. Overriding false local auto-absence freeze.");
    merged.freeze = {
      ...(local.freeze || {}),
      active: false,
      reason: null,
      startDate: null,
      endDate: null,
    };
    if (remoteLastActive && remoteLastActive > (merged.lastActiveDate || "")) {
      merged.lastActiveDate = remote.lastActiveDate;
    }
  } else if (remoteLastActive > localLastActive && remote.freeze) {
    // Remote device is active much more recently; remote freeze state is authoritative
    merged.freeze = { ...remote.freeze };
    merged.lastActiveDate = remote.lastActiveDate;
  } else if (remoteLastActive > localLastActive) {
    if (local.freeze?.reason === "auto_absence") {
      merged.freeze = {
        ...(local.freeze || {}),
        active: false,
        reason: null,
        startDate: null,
        endDate: null,
      };
    }
    merged.lastActiveDate = remote.lastActiveDate;
  }

  // Guarantee lastActiveDate never regresses to an older remote value
  if (localLastActive > (merged.lastActiveDate || "")) {
    merged.lastActiveDate = localLastActive;
  }

  return merged;
}

export function mergeDailyLog(localLog: any, remoteLog: any): any {
  if (!localLog) return remoteLog;
  if (!remoteLog) return localLog;

  const localDocTime = localLog.updatedAt || 0;
  const remoteDocTime = remoteLog.updatedAt || 0;

  const mergedHabits: Record<string, any> = { ...(localLog.habits || {}) };

  // Collect all habit keys from both local and remote
  const allHabitIds = new Set<string>([
    ...Object.keys(localLog.habits || {}),
    ...Object.keys(remoteLog.habits || {}),
  ]);

  for (const habitId of allHabitIds) {
    const localHabit = localLog.habits?.[habitId];
    const remoteHabit = remoteLog.habits?.[habitId];

    if (!localHabit && remoteHabit) {
      mergedHabits[habitId] = remoteHabit;
      continue;
    }
    if (localHabit && !remoteHabit) {
      mergedHabits[habitId] = localHabit;
      continue;
    }

    // Both sides have an entry for this habit.
    // Calculate effective modification timestamp for each side.
    const getHabitTime = (habit: any, fallbackDocTime: number): number => {
      if (habit.updatedAt && typeof habit.updatedAt === "number") return habit.updatedAt;
      if (habit.timestamp && typeof habit.timestamp === "number") return habit.timestamp;
      const comps = Array.isArray(habit.completions) ? habit.completions : [];
      if (comps.length > 0) {
        const maxCompTime = Math.max(...comps.map((c: any) => c.timestamp || 0));
        if (maxCompTime > 0) return maxCompTime;
      }
      return fallbackDocTime;
    };

    const localTime = getHabitTime(localHabit, localDocTime);
    const remoteTime = getHabitTime(remoteHabit, remoteDocTime);

    if (remoteTime > localTime) {
      // Remote is strictly newer for this habit (e.g. undo on web, or completion on web)
      mergedHabits[habitId] = remoteHabit;
    } else if (localTime > remoteTime) {
      // Local is strictly newer for this habit (e.g. undo on desktop, or completion on desktop)
      mergedHabits[habitId] = localHabit;
    } else {
      // Timestamps match. If completions differ, union non-duplicates.
      const localComps: any[] = Array.isArray(localHabit.completions) ? localHabit.completions : [];
      const remoteComps: any[] = Array.isArray(remoteHabit.completions) ? remoteHabit.completions : [];
      const compMap = new Map<number, any>();
      for (const c of [...localComps, ...remoteComps]) {
        if (c && c.timestamp) compMap.set(c.timestamp, c);
      }
      const allComps = Array.from(compMap.values()).sort((a, b) => a.timestamp - b.timestamp);
      const target = localHabit.target ?? remoteHabit.target ?? 1;
      const totalVal = allComps.reduce((sum, c) => sum + (Number(c.value) || 0), 0);
      const isCompleted = localHabit.completed && remoteHabit.completed
        ? true
        : (localHabit.completed || remoteHabit.completed)
          ? (allComps.length > 0 && totalVal >= target)
          : false;

      mergedHabits[habitId] = {
        ...(remoteHabit || localHabit),
        completed: isCompleted,
        value: totalVal,
        target,
        completions: allComps,
        updatedAt: localTime,
      };
    }
  }

  return {
    ...(remoteDocTime > localDocTime ? localLog : remoteLog),
    ...(remoteDocTime > localDocTime ? remoteLog : localLog),
    habits: mergedHabits,
    updatedAt: Math.max(localDocTime, remoteDocTime),
  };
}

function mergeLogsCollection(local: Record<string, any>, remote: Record<string, any>): Record<string, any> {
  const merged: Record<string, any> = { ...local };
  if (!remote) return merged;

  for (const [dateKey, remoteLog] of Object.entries(remote)) {
    const localLog = local[dateKey];
    if (!localLog) {
      merged[dateKey] = remoteLog;
    } else {
      merged[dateKey] = mergeDailyLog(localLog, remoteLog);
    }
  }
  return merged;
}

function mergeSubTodoEntries(winner: any, loser: any): any {
  if (
    !winner ||
    !loser ||
    winner.deleted ||
    loser.deleted ||
    !Array.isArray(winner.subtodos) ||
    !Array.isArray(loser.subtodos)
  ) {
    return winner;
  }

  const loserById = new Map<string, any>();
  for (const step of loser.subtodos) {
    if (step && typeof step.id === "string") {
      loserById.set(step.id, step);
    }
  }

  let mergedAny = false;
  let maxMergedUpdatedAt = typeof winner.updatedAt === "number" ? winner.updatedAt : 0;

  const mergedSubtodos = winner.subtodos.map((step: any) => {
    if (!step || typeof step.id !== "string") return step;
    const loserStep = loserById.get(step.id);
    if (!loserStep) return step;
    const loserStepUpdatedAt =
      typeof loserStep.updatedAt === "number" && Number.isFinite(loserStep.updatedAt)
        ? loserStep.updatedAt
        : 0;
    const winnerStepUpdatedAt =
      typeof step.updatedAt === "number" && Number.isFinite(step.updatedAt)
        ? step.updatedAt
        : 0;

    if (loserStepUpdatedAt > winnerStepUpdatedAt) {
      mergedAny = true;
      if (loserStepUpdatedAt > maxMergedUpdatedAt) maxMergedUpdatedAt = loserStepUpdatedAt;
      return {
        ...step,
        completed: Boolean(loserStep.completed),
        completedAt: loserStep.completed ? (loserStep.completedAt ?? loserStepUpdatedAt) : null,
        updatedAt: loserStepUpdatedAt,
      };
    }
    return step;
  });

  if (!mergedAny) return winner;

  const result = {
    ...winner,
    subtodos: mergedSubtodos,
    updatedAt: maxMergedUpdatedAt,
  };

  const autoCompleteParent = winner.subtodoConfig?.autoCompleteParent ?? true;
  if (
    winner.status === "active" &&
    autoCompleteParent &&
    mergedSubtodos.length > 0 &&
    mergedSubtodos.every((s: any) => Boolean(s?.completed))
  ) {
    result.status = "done";
    result.completedAt = maxMergedUpdatedAt || Date.now();
  }

  return result;
}

export function mergeCollection(local: Record<string, any>, remote: Record<string, any>): Record<string, any> {
  const merged: Record<string, any> = { ...local };
  if (!remote) return merged;

  for (const [id, remoteItem] of Object.entries(remote)) {
    const localItem = local[id];
    if (!localItem) {
      merged[id] = remoteItem;
    } else {
      const localTime = localItem.updatedAt || localItem.completedAt || localItem.createdAt || localItem.timestamp || 0;
      const remoteTime = remoteItem.updatedAt || remoteItem.completedAt || remoteItem.createdAt || remoteItem.timestamp || 0;

      if (remoteTime > localTime) {
        // Remote is strictly newer; preserve newer per-subtodo toggles from local when applicable
        merged[id] = mergeSubTodoEntries(remoteItem, localItem);
      } else if (localTime > remoteTime) {
        // Local is strictly newer; preserve newer per-subtodo toggles from remote when applicable
        merged[id] = mergeSubTodoEntries(localItem, remoteItem);
      } else {
        // Timestamps match: if either is marked deleted, tombstone wins to prevent resurrection
        const isDeleted = Boolean(localItem.deleted || remoteItem.deleted);
        const base = {
          ...localItem,
          ...remoteItem,
          deleted: isDeleted,
          updatedAt: localTime,
        };
        merged[id] = mergeSubTodoEntries(base, localItem);
      }
    }
  }
  return merged;
}

// ─── Setup Auto-Sync Listeners ────────────────────────────────────

if (typeof window !== "undefined" && isSyncCapableContext()) {
  let isSessionExpired = false;
  let pollIntervalMs = 2_500;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  window.addEventListener("w:gdrive-linked", () => {
    isSessionExpired = false;
    pollIntervalMs = 2_500;
    pullAndMergeFromGoogleDrive();
    scheduleNextPoll();
  });

  window.addEventListener("w:gdrive-session-valid", () => {
    if (isSessionExpired) {
      isSessionExpired = false;
      pollIntervalMs = 2_500;
      scheduleNextPoll();
    }
  });

  window.addEventListener("w:gdrive-token-refreshed", () => {
    if (isSessionExpired) {
      isSessionExpired = false;
      pollIntervalMs = 2_500;
      scheduleNextPoll();
    }
  });

  window.addEventListener("w:gdrive-session-expired", () => {
    isSessionExpired = true;
    pollIntervalMs = 60_000; // Back off to 60s when session expires to prevent hammering
  });

  window.addEventListener("w:gdrive-unlinked", () => {
    isSessionExpired = false;
    pollIntervalMs = 60_000;
  });

  function scheduleNextPoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      const isLinked = localStorage.getItem("driveLinked") === "true";
      if (!isLinked || isSessionExpired) {
        // Stop high-frequency polling if not linked or session has expired
        pollIntervalMs = 60_000;
        scheduleNextPoll();
        return;
      }
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        scheduleNextPoll();
        return;
      }
      // Multi-window coordination: avoid duplicate concurrent polls across windows within 2s
      const lastPoll = Number(localStorage.getItem("w_gdrive_last_poll") || 0);
      const now = Date.now();
      if (now - lastPoll >= 2000) {
        localStorage.setItem("w_gdrive_last_poll", now.toString());
        await pullAndMergeFromGoogleDrive();
      }
      scheduleNextPoll();
    }, pollIntervalMs);
  }

  scheduleNextPoll();

  // Eager sync on window focus (e.g. switching from desktop app to browser or vice versa)
  window.addEventListener("focus", () => {
    if (!isSessionExpired && localStorage.getItem("driveLinked") === "true") {
      pollIntervalMs = 2_500;
      pullAndMergeFromGoogleDrive();
      scheduleNextPoll();
    }
  });

  // Eager sync on tab visibility change
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      pollIntervalMs = (!isSessionExpired && localStorage.getItem("driveLinked") === "true") ? 2_500 : 60_000;
      if (!isSessionExpired && localStorage.getItem("driveLinked") === "true") {
        pullAndMergeFromGoogleDrive();
      }
    } else {
      pollIntervalMs = (!isSessionExpired && localStorage.getItem("driveLinked") === "true") ? 10_000 : 60_000;
    }
    scheduleNextPoll();
  });
}

