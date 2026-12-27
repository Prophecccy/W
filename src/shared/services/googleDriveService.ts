import {
  getPendingSyncNotes,
  clearSyncPending,
  getLocalNoteRecord,
  getLocalNoteHistory,
  getAllLocalNoteDates,
  saveDownloadedNote
} from "../../features/logs/services/localLogService";
import { getToday } from "../utils/dateUtils";
import { validateIsoDate } from "../utils/security";
import { get as idbGet, set as idbSet } from "idb-keyval";
import { isSyncCapableContext, isTauri } from "../utils/tauri";
import { getEncryptionPolicy, getStoredVaultEnvelope } from "../utils/encryptionPolicy";
import { getActiveVaultDek } from "../utils/noteCrypto";
import {
  decryptDualString,
  encryptDualString,
  isDualEncryptedPayload,
  type DualEncryptedPayload,
} from "../utils/vaultCrypto";

const DRIVE_ID_REGEX = /^[A-Za-z0-9_-]{8,128}$/;
const ENCRYPTED_DRIVE_NOTE_FORMAT = "w-encrypted-note-v3" as const;

interface EncryptedDriveNoteEnvelope {
  format: typeof ENCRYPTED_DRIVE_NOTE_FORMAT;
  date: string;
  vaultId: string;
  encrypted: DualEncryptedPayload;
}

function getCurrentAuthUidFromStorage(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem("w_auth_user");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return typeof parsed?.uid === "string" && parsed.uid.trim() ? parsed.uid : null;
  } catch {
    return null;
  }
}

function isEncryptedDriveNoteEnvelope(val: unknown): val is EncryptedDriveNoteEnvelope {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const rec = val as Record<string, unknown>;
  return (
    rec.format === ENCRYPTED_DRIVE_NOTE_FORMAT &&
    typeof rec.date === "string" &&
    typeof rec.vaultId === "string" &&
    /^[A-Za-z0-9_-]{8,128}$/.test(rec.vaultId) &&
    isDualEncryptedPayload(rec.encrypted) &&
    rec.encrypted.dom === "drive-notes"
  );
}

function tryParseEncryptedDriveNote(rawText: string): EncryptedDriveNoteEnvelope | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("{") || !trimmed.includes(ENCRYPTED_DRIVE_NOTE_FORMAT)) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    return isEncryptedDriveNoteEnvelope(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function encodeDriveNoteIfEnabled(
  dateStr: string,
  plaintext: string,
  forceEncrypt?: boolean
): Promise<{ body: string; mimeType: string }> {
  const uid = getCurrentAuthUidFromStorage();
  const policy = uid ? getEncryptionPolicy(uid) : null;
  const shouldEncrypt =
    forceEncrypt !== undefined ? forceEncrypt : Boolean(policy?.driveNotesEncrypted);

  if (!shouldEncrypt) {
    return { body: plaintext, mimeType: "text/markdown" };
  }

  if (!uid) {
    throw new Error("[GDrive Vault] Cannot encrypt Drive note without an active user session.");
  }
  const envelope = getStoredVaultEnvelope(uid);
  const dek = await getActiveVaultDek();
  if (!envelope || !dek) {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(
        new CustomEvent("w:vault-unlock-required", {
          detail: { uid, source: "drive-notes", vaultEnvelope: envelope },
        })
      );
    }
    throw new Error("[GDrive Vault] Vault is locked; refusing plaintext note upload to Google Drive.");
  }

  const encrypted = await encryptDualString(
    plaintext,
    dek,
    "drive-notes",
    `drive-note:${envelope.vaultId}:${dateStr}`
  );
  const wrapped: EncryptedDriveNoteEnvelope = {
    format: ENCRYPTED_DRIVE_NOTE_FORMAT,
    date: dateStr,
    vaultId: envelope.vaultId,
    encrypted,
  };
  return {
    body: JSON.stringify(wrapped, null, 2),
    mimeType: "application/json",
  };
}

/**
 * Escapes backslashes and single quotes before interpolating values into Drive API `q=` strings.
 */
export function escapeDriveQueryLiteral(value: string): string {
  return value
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'");
}

/**
 * Validates that a Google Drive file/folder ID matches Drive's safe identifier grammar.
 */
export function isValidDriveId(id: unknown): id is string {
  return typeof id === "string" && DRIVE_ID_REGEX.test(id);
}

export function assertValidDriveId(id: unknown, context: string): string {
  if (!isValidDriveId(id)) {
    throw new Error(`[GDrive Security] Rejected malformed Drive ID for ${context}.`);
  }
  return id;
}

const USER_EMAIL_KEY = "w_gdrive_user_email";
const FOLDER_CACHE_KEY = "w_gdrive_folder_cache";
const TOKENS_FILE = "gdrive_session.json";

// Legacy localStorage token keys scrubbed on init/logout so tokens never persist in Web localStorage
const LEGACY_TOKEN_KEYS = [
  "w_gdrive_refresh_token",
  "w_gdrive_access_token",
  "w_gdrive_expires_at",
];

// In-memory ephemeral access token for Web/Mobile BFF sessions (refresh token lives solely in HttpOnly cookie)
let webMemoryAccessToken: string | null = null;
let webMemoryExpiresAt = 0;
let webMemoryUser: any | null = null;

export type WebBffRefreshResult =
  | { status: "ok"; accessToken: string; expiresIn: number; user?: any }
  | { status: "unauthenticated" }
  | { status: "error"; statusCode?: number; error: string };

export function setWebMemoryToken(accessToken: string, expiresInSeconds: number, user?: any): void {
  webMemoryAccessToken = accessToken;
  const safeTtl = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600;
  webMemoryExpiresAt = Date.now() + safeTtl * 1000;
  if (user !== undefined) {
    webMemoryUser = user;
  }
}

export function clearWebMemoryToken(): void {
  webMemoryAccessToken = null;
  webMemoryExpiresAt = 0;
  webMemoryUser = null;
}

class DriveHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "DriveHttpError";
    this.status = status;
  }
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs = 5000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function scrubLegacyWebTokenStorage(): void {
  if (typeof localStorage === "undefined") return;
  for (const key of LEGACY_TOKEN_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
}

export interface GDriveTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

interface GDriveFolderCache {
  rootFolderId: string | null;
  yearFolderIds: Record<string, string>;
  stateFileId?: string | null;
}

export interface OAuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userEmail?: string | null;
}

let cachedSession: OAuthSession | null = null;
let isSessionInitialized = false;
let sessionInitPromise: Promise<void> | null = null;
let sessionGeneration = 0;
let refreshTokenInFlight: Promise<string | null> | null = null;
let webRefreshInFlight: Promise<WebBffRefreshResult> | null = null;

// Helper to asynchronously initialize the session cache from file or localStorage
async function ensureSessionInitialized(): Promise<void> {
  if (isSessionInitialized) return;
  if (!isSyncCapableContext()) {
    isSessionInitialized = true;
    return;
  }
  if (sessionInitPromise) {
    return sessionInitPromise;
  }

  const myGen = sessionGeneration;
  let currentInit: Promise<void> | null = null;
  currentInit = (async () => {
    if (isTauri()) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const dpapiContents = await invoke<string | null>("secure_store_get", { key: "gdrive_session" });
        if (sessionGeneration !== myGen) return;

        if (dpapiContents) {
          cachedSession = JSON.parse(dpapiContents) as OAuthSession;
          console.info("[GDrive Service] OAuth session loaded from DPAPI vault.");
        } else {
          // One-time migration from legacy plaintext AppData file into DPAPI vault
          const { exists, readTextFile, remove, BaseDirectory } = await import("@tauri-apps/plugin-fs");
          if (await exists(TOKENS_FILE, { baseDir: BaseDirectory.AppData })) {
            const contents = await readTextFile(TOKENS_FILE, { baseDir: BaseDirectory.AppData });
            const parsed = JSON.parse(contents) as OAuthSession;
            // Persist to DPAPI FIRST; delete plaintext TOKENS_FILE only after secure_store_set succeeds
            await invoke("secure_store_set", { key: "gdrive_session", value: contents });
            await remove(TOKENS_FILE, { baseDir: BaseDirectory.AppData }).catch(() => {});
            if (sessionGeneration !== myGen) return;
            cachedSession = parsed;
            console.info("[GDrive Service] Migrated legacy OAuth session into DPAPI vault.");
          }
        }

        if (sessionGeneration === myGen) {
          isSessionInitialized = true;
        }
      } catch (e) {
        // Keep isSessionInitialized = false on transient read/migration error so future calls retry
        console.error("[GDrive Service] Failed to load OAuth session from DPAPI vault:", e);
      }
    } else {
      // Web/Mobile uses HttpOnly BFF cookies + in-memory access tokens; scrub any legacy plaintext tokens
      scrubLegacyWebTokenStorage();
      if (sessionGeneration === myGen) {
        isSessionInitialized = true;
      }
    }
  })().finally(() => {
    if (currentInit && sessionInitPromise === currentInit) {
      sessionInitPromise = null;
    }
  });

  sessionInitPromise = currentInit;
  return currentInit;
}

async function getOAuthSession(): Promise<OAuthSession | null> {
  await ensureSessionInitialized();
  return cachedSession;
}

export async function getSessionUserEmail(): Promise<string | null> {
  const session = await getOAuthSession();
  return session?.userEmail || localStorage.getItem(USER_EMAIL_KEY) || null;
}

async function getFolderCache(): Promise<GDriveFolderCache> {
  try {
    const cached = await idbGet<GDriveFolderCache>(FOLDER_CACHE_KEY);
    if (!cached || typeof cached !== "object") {
      return { rootFolderId: null, yearFolderIds: {}, stateFileId: null };
    }
    const safeYearFolderIds: Record<string, string> = {};
    if (cached.yearFolderIds && typeof cached.yearFolderIds === "object") {
      for (const [yr, id] of Object.entries(cached.yearFolderIds)) {
        if (/^\d{4}$/.test(yr) && isValidDriveId(id)) {
          safeYearFolderIds[yr] = id;
        }
      }
    }
    return {
      rootFolderId: isValidDriveId(cached.rootFolderId) ? cached.rootFolderId : null,
      yearFolderIds: safeYearFolderIds,
      stateFileId: isValidDriveId(cached.stateFileId) ? cached.stateFileId : null,
    };
  } catch {
    return { rootFolderId: null, yearFolderIds: {}, stateFileId: null };
  }
}

async function saveFolderCache(cache: GDriveFolderCache): Promise<void> {
  try {
    await idbSet(FOLDER_CACHE_KEY, cache);
  } catch (err) {
    console.error("Failed to save folder cache:", err);
  }
}

async function clearFolderCache(): Promise<void> {
  try {
    await idbSet(FOLDER_CACHE_KEY, { rootFolderId: null, yearFolderIds: {}, stateFileId: null });
  } catch (err) {
    console.error("Failed to clear folder cache:", err);
  }
}

export interface SaveOAuthTokensOptions {
  replaceSession?: boolean;
  silent?: boolean;
}

/**
 * Clears cached and persisted OAuth session state for an account switch without
 * revoking the previous user's remote grant or firing w:gdrive-unlinked.
 */
export async function clearSessionForAccountSwitch(): Promise<void> {
  if (!isSyncCapableContext()) {
    return;
  }
  cancelPendingSyncRetry();
  sessionGeneration++;
  cachedSession = null;
  refreshTokenInFlight = null;
  webRefreshInFlight = null;
  isSessionInitialized = true;
  clearWebMemoryToken();
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(USER_EMAIL_KEY);
    localStorage.removeItem("w_daily_reset_time");
  }
  scrubLegacyWebTokenStorage();

  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("secure_store_delete", { key: "gdrive_session" }).catch(() => {});
      const { exists, remove, BaseDirectory } = await import("@tauri-apps/plugin-fs");
      if (await exists(TOKENS_FILE, { baseDir: BaseDirectory.AppData })) {
        await remove(TOKENS_FILE, { baseDir: BaseDirectory.AppData });
      }
    } catch (e) {
      console.error("[GDrive Service] Failed to clear DPAPI session on account switch:", e);
    }
  }

  await clearFolderCache();
}

/**
 * Saves the OAuth tokens securely.
 */
export async function saveOAuthTokens(
  accessToken: string,
  refreshToken: string,
  expiresIn: number,
  userEmail?: string,
  options?: SaveOAuthTokensOptions
): Promise<void> {
  if (!isSyncCapableContext()) {
    return;
  }
  const myGen = sessionGeneration;
  const expiresAt = Date.now() + expiresIn * 1000;
  const replaceSession = options?.replaceSession === true;

  const existingSession = replaceSession ? null : await getOAuthSession();
  if (sessionGeneration !== myGen) {
    return;
  }

  const normalizedNextEmail = userEmail ? userEmail.toLowerCase().trim() : null;
  const normalizedPrevEmail = existingSession?.userEmail
    ? existingSession.userEmail.toLowerCase().trim()
    : null;
  const emailChanged = Boolean(
    normalizedNextEmail && normalizedPrevEmail && normalizedNextEmail !== normalizedPrevEmail
  );
  const safeExisting = emailChanged ? null : existingSession;

  const finalRefreshToken = refreshToken || safeExisting?.refreshToken || "";
  const finalEmail = userEmail || safeExisting?.userEmail || null;

  cachedSession = {
    accessToken,
    refreshToken: finalRefreshToken,
    expiresAt,
    userEmail: finalEmail,
  };
  isSessionInitialized = true;

  localStorage.setItem("driveLinked", "true");
  if (finalEmail) {
    localStorage.setItem(USER_EMAIL_KEY, finalEmail);
  } else if (replaceSession || emailChanged) {
    localStorage.removeItem(USER_EMAIL_KEY);
  }

  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      if (sessionGeneration !== myGen) return;
      await invoke("secure_store_set", {
        key: "gdrive_session",
        value: JSON.stringify(cachedSession),
      });
      console.info("[GDrive Service] OAuth session sealed in DPAPI vault.");
    } catch (e) {
      console.error("[GDrive Service] Failed to save OAuth session to DPAPI vault:", e);
    }
  } else {
    // Web/Mobile keeps only ephemeral access tokens in JS memory; refresh token stays in HttpOnly cookie
    setWebMemoryToken(accessToken, expiresIn);
    scrubLegacyWebTokenStorage();
  }

  if (sessionGeneration !== myGen) return;

  if (options?.silent) {
    window.dispatchEvent(new CustomEvent("w:gdrive-token-refreshed"));
  } else {
    window.dispatchEvent(new CustomEvent("w:gdrive-linked"));
  }
}

/**
 * Checks if the user is authenticated with Google Drive.
 */
export function isDriveAuthenticated(): boolean {
  return localStorage.getItem("driveLinked") === "true";
}

/**
 * Clear cached Google Drive credentials (e.g. on logout).
 */
export async function clearOAuthTokens(): Promise<void> {
  if (!isSyncCapableContext()) {
    return;
  }

  cancelPendingSyncRetry();

  // Initialize session before invalidating so Desktop revoke can read the persisted token
  if (isTauri() && !isSessionInitialized) {
    await ensureSessionInitialized().catch(() => {});
  }

  const prevSession = cachedSession;
  sessionGeneration++;
  cachedSession = null;
  refreshTokenInFlight = null;
  webRefreshInFlight = null;
  isSessionInitialized = true;
  clearWebMemoryToken();
  localStorage.setItem("driveLinked", "false");
  localStorage.removeItem(USER_EMAIL_KEY);
  scrubLegacyWebTokenStorage();

  if (isTauri()) {
    try {
      const tokenToRevoke = prevSession?.refreshToken || prevSession?.accessToken;
      if (tokenToRevoke && isValidTokenString(tokenToRevoke)) {
        await fetchWithTimeout(
          "https://oauth2.googleapis.com/revoke",
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: tokenToRevoke }),
          },
          5000
        ).catch(() => {});
      }
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("secure_store_delete", { key: "gdrive_session" }).catch(() => {});
      const { exists, remove, BaseDirectory } = await import("@tauri-apps/plugin-fs");
      if (await exists(TOKENS_FILE, { baseDir: BaseDirectory.AppData })) {
        await remove(TOKENS_FILE, { baseDir: BaseDirectory.AppData });
      }
      console.info("[GDrive Service] OAuth session deleted from DPAPI vault.");
    } catch (e) {
      console.error("[GDrive Service] Failed to delete OAuth session file:", e);
    }
  } else {
    try {
      await fetchWithTimeout(
        "/api/auth/logout",
        {
          method: "POST",
          credentials: "same-origin",
        },
        5000
      );
    } catch {
      /* ignore network errors or timeout on logout */
    }
  }

  await clearFolderCache();
  window.dispatchEvent(new CustomEvent("w:gdrive-unlinked"));
}

function isValidTokenString(token: unknown): boolean {
  if (typeof token !== "string") return false;
  const t = token.trim();
  return t.length >= 10 && t.length <= 4096 && /^[A-Za-z0-9\-_.~+/=]+$/.test(t);
}

function emitSessionValid(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("w:gdrive-session-valid"));
  }
}

/**
 * Shared deduplicated Web BFF refresh used by both authService and getValidAccessToken
 * so concurrent mount checks never double-rotate the HttpOnly refresh cookie.
 */
export async function refreshWebBffSession(
  endpoint = "/api/auth/refresh",
  force = false
): Promise<WebBffRefreshResult> {
  if (
    !force &&
    webMemoryAccessToken &&
    isValidTokenString(webMemoryAccessToken) &&
    webMemoryExpiresAt > Date.now() + 60000
  ) {
    emitSessionValid();
    return {
      status: "ok",
      accessToken: webMemoryAccessToken,
      expiresIn: Math.max(1, Math.floor((webMemoryExpiresAt - Date.now()) / 1000)),
      user: webMemoryUser ?? undefined,
    };
  }

  if (webRefreshInFlight && !force) {
    return webRefreshInFlight;
  }

  const myGen = sessionGeneration;
  let currentPromise: Promise<WebBffRefreshResult> | null = null;
  currentPromise = (async (): Promise<WebBffRefreshResult> => {
    try {
      const bffRes = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
      });

      if (sessionGeneration !== myGen) {
        return { status: "error", error: "Session invalidated during refresh." };
      }

      if (bffRes.ok) {
        const bffData = await bffRes.json();
        if (sessionGeneration !== myGen) {
          return { status: "error", error: "Session invalidated during refresh." };
        }
        if (bffData?.accessToken && isValidTokenString(bffData.accessToken)) {
          const expiresIn =
            Number.isFinite(bffData.expiresIn) && bffData.expiresIn > 0
              ? bffData.expiresIn
              : 3600;
          setWebMemoryToken(bffData.accessToken, expiresIn, bffData.user);
          emitSessionValid();
          return {
            status: "ok",
            accessToken: bffData.accessToken,
            expiresIn,
            user: bffData.user,
          };
        }
        return { status: "error", error: "Incomplete BFF refresh response." };
      }

      if (bffRes.status === 401) {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("w:gdrive-session-expired"));
        }
        await clearOAuthTokens();
        return { status: "unauthenticated" };
      }

      const errPayload = await bffRes.json().catch(() => ({}));
      return {
        status: "error",
        statusCode: bffRes.status,
        error: errPayload?.error || `Session refresh failed (HTTP ${bffRes.status})`,
      };
    } catch (err) {
      console.warn("[GDrive Service] /api/auth/refresh failed:", err);
      return {
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  })();

  webRefreshInFlight = currentPromise;
  try {
    return await currentPromise;
  } finally {
    if (webRefreshInFlight === currentPromise) {
      webRefreshInFlight = null;
    }
  }
}

/**
 * Retrieves a valid, unexpired access token. Automatically refreshes it if needed.
 */
export async function getValidAccessToken(): Promise<string | null> {
  if (!isSyncCapableContext() || !isDriveAuthenticated()) {
    return null;
  }

  // Web/Mobile: keep refresh tokens strictly in HttpOnly cookies; hold short-lived access token in memory only
  if (!isTauri()) {
    const result = await refreshWebBffSession("/api/auth/refresh", false);
    return result.status === "ok" ? result.accessToken : null;
  }

  const myGen = sessionGeneration;
  const session = await getOAuthSession();
  if (sessionGeneration !== myGen || !isDriveAuthenticated()) {
    return null;
  }

  const accessToken = session?.accessToken;
  const expiresAt = session?.expiresAt || 0;

  // If token is valid and structurally sound for at least 60 seconds, return it immediately
  if (accessToken && isValidTokenString(accessToken) && expiresAt > Date.now() + 60000) {
    emitSessionValid();
    return accessToken;
  }

  if (refreshTokenInFlight) {
    return refreshTokenInFlight;
  }

  let currentRefresh: Promise<string | null> | null = null;
  currentRefresh = (async () => {
    // Otherwise, we need a refresh token to request a new access token on Desktop
    const refreshToken = session?.refreshToken;
    if (!refreshToken || !isValidTokenString(refreshToken)) {
      if (!isSessionInitialized) {
        // Transient DPAPI read error — do NOT clear session or emit expiry
        return null;
      }
      console.warn("[GDrive Service] Access token is expired/missing and no refresh token found.");
      if (isDriveAuthenticated() && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("w:gdrive-session-expired"));
      }
      if (isDriveAuthenticated() && isTauri()) {
        console.warn("[GDrive Service] Session is marked as authenticated but session file/token is missing. Clearing OAuth state.");
        await clearOAuthTokens();
      }
      return null;
    }

    console.info("[GDrive Service] Access token expired or missing. Refreshing...");

    const clientId = import.meta.env.VITE_GOOGLE_DESKTOP_CLIENT_ID || import.meta.env.VITE_GOOGLE_CLIENT_ID;
    if (!clientId) {
      console.error("[GDrive Service] VITE_GOOGLE_CLIENT_ID environment variable is missing.");
      return null;
    }

    let data: any = null;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      data = await invoke("oauth_refresh_desktop_token", {
        clientId,
        refreshToken,
      });
    } catch (err) {
      if (sessionGeneration !== myGen) return null;
      const errText = err instanceof Error ? err.message : String(err);
      console.error("[GDrive Service] Native token refresh failed:", errText);
      if (errText.includes("invalid_grant") || errText.includes("invalid_client")) {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("w:gdrive-session-expired"));
        }
        await clearOAuthTokens();
      }
      return null;
    }

    if (sessionGeneration !== myGen) {
      return null;
    }

    if (!data?.access_token || !isValidTokenString(data.access_token)) {
      return null;
    }

    const newAccessToken = data.access_token;
    const newExpiresIn = data.expires_in || 3600;

    // Emit w:gdrive-token-refreshed instead of w:gdrive-linked on routine refreshes
    await saveOAuthTokens(
      newAccessToken,
      data.refresh_token || refreshToken,
      newExpiresIn,
      undefined,
      { silent: true }
    );
    if (sessionGeneration !== myGen) {
      return null;
    }
    emitSessionValid();

    console.info("[GDrive Service] Access token refreshed successfully.");
    return newAccessToken;
  })();

  refreshTokenInFlight = currentRefresh;
  try {
    return await currentRefresh;
  } finally {
    if (refreshTokenInFlight === currentRefresh) {
      refreshTokenInFlight = null;
    }
  }
}

/**
 * Safe fetch wrapper with exponential backoff and jitter for Google Drive API requests.
 * Automatically retries on HTTP 429 (Rate Limit / Too Many Requests) and 5xx errors.
 */
async function fetchWithRetry(
  url: string,
  options: RequestInit,
  maxRetries = 3
): Promise<Response> {
  let attempt = 0;
  let delay = 1000;

  while (attempt < maxRetries) {
    try {
      const response = await fetch(url, options);
      if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
        attempt++;
        if (attempt >= maxRetries) return response;
        const jitter = Math.random() * 250;
        console.warn(`[GDrive Rate/Server Guard] Status ${response.status}. Retrying attempt ${attempt}/${maxRetries} in ${Math.round(delay + jitter)}ms...`);
        await new Promise((resolve) => setTimeout(resolve, delay + jitter));
        delay *= 2;
        continue;
      }
      return response;
    } catch (err) {
      attempt++;
      if (attempt >= maxRetries) throw err;
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay *= 2;
    }
  }
  return fetch(url, options);
}

interface GDriveFile {
  id: string;
  name: string;
  modifiedTime?: string;
  mimeType?: string;
}

/**
 * Lists all files matching a query, recursively handling pagination using nextPageToken.
 */
async function listGoogleDriveFiles(
  accessToken: string,
  query: string,
  fields: string = "id,name"
): Promise<GDriveFile[]> {
  let allFiles: GDriveFile[] = [];
  let nextPageToken: string | null = null;

  do {
    let url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=nextPageToken,files(${fields})`;
    if (nextPageToken) {
      url += `&pageToken=${encodeURIComponent(nextPageToken)}`;
    }

    const res = await fetchWithRetry(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      throw new DriveHttpError(`Failed to list files: ${res.statusText}`, res.status);
    }

    const data = await res.json();
    if (data.files) {
      allFiles = allFiles.concat(data.files);
    }
    nextPageToken = data.nextPageToken || null;
  } while (nextPageToken);

  return allFiles;
}

/**
 * Deletes a file or folder on Google Drive.
 */
async function deleteFileOrFolder(accessToken: string, fileId: string, throwOnError = false): Promise<void> {
  const safeFileId = assertValidDriveId(fileId, "deleteFileOrFolder");
  const url = `https://www.googleapis.com/drive/v3/files/${safeFileId}`;
  const res = await fetchWithRetry(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok && res.status !== 404) {
    const msg = `[GDrive Service] Failed to delete file/folder ${safeFileId}: ${res.status} ${res.statusText}`;
    if (throwOnError) {
      throw new DriveHttpError(msg, res.status);
    }
    console.warn(msg);
  }
}

/**
 * Merges files and folders from a duplicate source folder into a target folder.
 * Deletes source folder ONLY after every child succeeds.
 */
async function mergeFolders(accessToken: string, sourceFolderId: string, targetFolderId: string): Promise<void> {
  const safeSourceId = assertValidDriveId(sourceFolderId, "mergeFolders.source");
  const safeTargetId = assertValidDriveId(targetFolderId, "mergeFolders.target");
  const query = `'${safeSourceId}' in parents and trashed = false`;
  const items = await listGoogleDriveFiles(accessToken, query, "id,name,mimeType,modifiedTime");

  for (const item of items) {
    const safeItemId = assertValidDriveId(item.id, "mergeFolders.item");
    const targetQuery = `'${safeTargetId}' in parents and name = '${escapeDriveQueryLiteral(item.name)}' and trashed = false`;
    const targetUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(targetQuery)}&fields=files(id,name,mimeType,modifiedTime)`;
    const targetRes = await fetchWithRetry(targetUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!targetRes.ok) {
      throw new DriveHttpError(
        `[GDrive Service] Failed to inspect target folder for "${item.name}": ${targetRes.status} ${targetRes.statusText}`,
        targetRes.status
      );
    }

    const data = await targetRes.json();
    const targetItem: GDriveFile | null =
      Array.isArray(data.files) && data.files.length > 0 ? data.files[0] : null;

    if (targetItem) {
      const safeTargetItemId = assertValidDriveId(targetItem.id, "mergeFolders.targetItem");
      if (item.mimeType === "application/vnd.google-apps.folder" && targetItem.mimeType === "application/vnd.google-apps.folder") {
        await mergeFolders(accessToken, safeItemId, safeTargetItemId);
      } else {
        const parsedSource = item.modifiedTime ? new Date(item.modifiedTime).getTime() : 0;
        const parsedTarget = targetItem.modifiedTime ? new Date(targetItem.modifiedTime).getTime() : 0;
        const sourceTime = Number.isFinite(parsedSource) ? parsedSource : 0;
        const targetTime = Number.isFinite(parsedTarget) ? parsedTarget : 0;

        if (sourceTime > targetTime) {
          const moveUrl = `https://www.googleapis.com/drive/v3/files/${safeItemId}?addParents=${safeTargetId}&removeParents=${safeSourceId}`;
          const moveRes = await fetchWithRetry(moveUrl, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (!moveRes.ok) {
            throw new DriveHttpError(
              `[GDrive Service] Failed to move newer item "${item.name}" into target folder: ${moveRes.status} ${moveRes.statusText}`,
              moveRes.status
            );
          }
          await deleteFileOrFolder(accessToken, safeTargetItemId, true);
        } else {
          await deleteFileOrFolder(accessToken, safeItemId, true);
        }
      }
    } else {
      const moveUrl = `https://www.googleapis.com/drive/v3/files/${safeItemId}?addParents=${safeTargetId}&removeParents=${safeSourceId}`;
      const moveRes = await fetchWithRetry(moveUrl, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!moveRes.ok) {
        throw new DriveHttpError(
          `[GDrive Service] Failed to move item "${item.name}" into target folder: ${moveRes.status} ${moveRes.statusText}`,
          moveRes.status
        );
      }
    }
  }

  await deleteFileOrFolder(accessToken, safeSourceId, true);
}

/**
 * Searches for a folder by name inside a parent directory.
 * If parentId is not provided, searches in 'root'.
 */
async function findFolder(accessToken: string, folderName: string, parentId?: string): Promise<string | null> {
  const safeName = escapeDriveQueryLiteral(folderName);
  let query = `name = '${safeName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  if (parentId) {
    const safeParentId = assertValidDriveId(parentId, "findFolder.parentId");
    query += ` and '${safeParentId}' in parents`;
  } else {
    query += ` and 'root' in parents`;
  }

  const files = await listGoogleDriveFiles(accessToken, query, "id");
  return files.length > 0 ? files[0].id : null;
}

/**
 * Resolves duplicate W_Logbook folders in root and consolidates them into the oldest folder.
 */
async function resolveAndConsolidateRootFolder(accessToken: string): Promise<string> {
  const query = `name = 'W_Logbook' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and 'root' in parents`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&orderBy=createdTime&fields=files(id,name,createdTime)`;
  const res = await fetchWithRetry(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new DriveHttpError(`Failed to query W_Logbook folders: ${res.statusText}`, res.status);
  }
  const data = await res.json();
  const folders = data.files || [];
  if (folders.length === 0) {
    console.info("[GDrive Service] No W_Logbook folder found. Creating...");
    return await createFolder(accessToken, "W_Logbook");
  }
  const oldestFolderId = folders[0].id;
  if (folders.length > 1) {
    console.warn(`[GDrive Service] Found ${folders.length} duplicate W_Logbook folders. Consolidating...`);
    for (let i = 1; i < folders.length; i++) {
      try {
        await mergeFolders(accessToken, folders[i].id, oldestFolderId);
      } catch (err) {
        console.error(`[GDrive Service] Failed to merge duplicate folder ${folders[i].id}:`, err);
      }
    }
    console.info("[GDrive Service] Consolidating complete.");
  }
  return oldestFolderId;
}

/**
 * Creates a folder with the specified name inside a parent folder.
 */
async function createFolder(accessToken: string, folderName: string, parentId?: string): Promise<string> {
  const url = "https://www.googleapis.com/drive/v3/files";
  const body: { name: string; mimeType: string; parents?: string[] } = {
    name: folderName,
    mimeType: "application/vnd.google-apps.folder",
  };

  if (parentId) {
    body.parents = [parentId];
  }

  const res = await fetchWithRetry(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new DriveHttpError(`Failed to create folder: ${res.statusText}`, res.status);
  }

  const data = await res.json();
  return data.id;
}

/**
 * Searches for a file named fileName inside a parent folder.
 */
async function findFile(accessToken: string, fileName: string, parentId: string): Promise<string | null> {
  const safeParentId = assertValidDriveId(parentId, "findFile.parentId");
  const safeName = escapeDriveQueryLiteral(fileName);
  const query = `name = '${safeName}' and '${safeParentId}' in parents and trashed = false`;
  const files = await listGoogleDriveFiles(accessToken, query, "id");
  return files.length > 0 ? files[0].id : null;
}

/**
 * Creates a blank metadata-only file on Google Drive inside a parent folder.
 */
async function createEmptyFile(accessToken: string, fileName: string, parentId: string): Promise<string> {
  const safeParentId = assertValidDriveId(parentId, "createEmptyFile.parentId");
  const url = "https://www.googleapis.com/drive/v3/files";
  const body = {
    name: fileName,
    parents: [safeParentId],
    mimeType: fileName.endsWith(".json") ? "application/json" : "text/markdown",
  };

  const res = await fetchWithRetry(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new DriveHttpError(`Failed to create metadata file: ${res.statusText}`, res.status);
  }

  const data = await res.json();
  return data.id;
}

/**
 * Uploads/Overwrites the content of a file using standard media upload.
 * Returns the server modifiedTime of the uploaded file.
 */
async function uploadFileContent(
  accessToken: string,
  fileId: string,
  content: string,
  mimeType: string = "text/markdown"
): Promise<string> {
  const safeFileId = assertValidDriveId(fileId, "uploadFileContent");
  const url = `https://www.googleapis.com/upload/drive/v3/files/${safeFileId}?uploadType=media&fields=modifiedTime`;
  
  const res = await fetchWithRetry(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": mimeType,
    },
    body: content,
  });

  if (!res.ok) {
    throw new DriveHttpError(`Failed to upload file content: ${res.statusText}`, res.status);
  }

  const data = await res.json();
  return data.modifiedTime;
}

/**
 * Replaces a Drive file by creating & uploading a fresh file FIRST, then deleting
 * the old file ID so older plaintext Google Drive revision history is purged safely.
 */
async function replaceFileWithFreshCopy(
  accessToken: string,
  fileName: string,
  parentId: string,
  oldFileId: string | null | undefined,
  content: string,
  mimeType: string
): Promise<{ fileId: string; modifiedTime: string }> {
  const newFileId = await createEmptyFile(accessToken, fileName, parentId);
  const modifiedTime = await uploadFileContent(accessToken, newFileId, content, mimeType);
  if (oldFileId && oldFileId !== newFileId) {
    await deleteFileOrFolder(accessToken, oldFileId, false).catch((err) => {
      console.warn(`[GDrive Service] Could not remove previous file ${oldFileId} after replacement:`, err);
    });
  }
  return { fileId: newFileId, modifiedTime };
}

/**
 * Uploads consolidated W_state.json to Google Drive.
 * When `options.purgeRevisions` is true, creates a new file before removing the old one
 * so older plaintext revisions are purged from Google Drive history.
 */
export async function uploadStateToDrive(
  accessToken: string,
  content: string,
  options?: { purgeRevisions?: boolean }
): Promise<string> {
  const fileName = "W_state.json";
  try {
    const cache = await getFolderCache();
    let rootFolderId = cache.rootFolderId;
    let fileId = cache.stateFileId;

    if (options?.purgeRevisions) {
      if (!rootFolderId) {
        rootFolderId = await resolveAndConsolidateRootFolder(accessToken);
        cache.rootFolderId = rootFolderId;
      }
      const previousId = fileId || (await findFile(accessToken, fileName, rootFolderId));
      const replaced = await replaceFileWithFreshCopy(
        accessToken,
        fileName,
        rootFolderId,
        previousId,
        content,
        "application/json"
      );
      cache.stateFileId = replaced.fileId;
      await saveFolderCache(cache);
      console.info("[GDrive Service] Replaced W_state.json cleanly to purge previous revisions.");
      return replaced.modifiedTime;
    }

    if (!fileId) {
      if (!rootFolderId) {
        rootFolderId = await resolveAndConsolidateRootFolder(accessToken);
        cache.rootFolderId = rootFolderId;
      }
      fileId = await findFile(accessToken, fileName, rootFolderId);
      if (!fileId) {
        console.info("[GDrive Service] W_state.json does not exist on Drive. Creating new...");
        fileId = await createEmptyFile(accessToken, fileName, rootFolderId);
      }
      cache.stateFileId = fileId;
      await saveFolderCache(cache);
    }

    let modifiedTime: string;
    try {
      modifiedTime = await uploadFileContent(accessToken, fileId, content, "application/json");
    } catch (uploadErr) {
      console.warn("[GDrive Service] Upload with cached fileId failed. Re-resolving file...", uploadErr);
      rootFolderId = await resolveAndConsolidateRootFolder(accessToken);
      cache.rootFolderId = rootFolderId;
      fileId = await findFile(accessToken, fileName, rootFolderId);
      if (!fileId) {
        fileId = await createEmptyFile(accessToken, fileName, rootFolderId);
      }
      cache.stateFileId = fileId;
      await saveFolderCache(cache);
      modifiedTime = await uploadFileContent(accessToken, fileId, content, "application/json");
    }

    console.info("[GDrive Service] Successfully uploaded W_state.json to Drive.");
    return modifiedTime;
  } catch (err) {
    console.error("[GDrive Service] W_state.json upload failed:", err);
    throw err;
  }
}

/**
 * Downloads consolidated W_state.json from Google Drive.
 * Returns file content string or null if not found.
 */
export async function downloadStateFromDrive(
  accessToken: string,
  ifModifiedSince?: string,
  force: boolean = false
): Promise<{ content: string; modifiedTime: string; notModified?: boolean } | null> {
  const fileName = "W_state.json";
  try {
    const cache = await getFolderCache();
    let rootFolderId = cache.rootFolderId;
    let fileId = cache.stateFileId;

    if (!fileId) {
      if (!rootFolderId) {
        rootFolderId = await resolveAndConsolidateRootFolder(accessToken);
        cache.rootFolderId = rootFolderId;
      }
      fileId = await findFile(accessToken, fileName, rootFolderId);
      if (!fileId) {
        console.info("[GDrive Service] W_state.json not found on Drive.");
        return null;
      }
      cache.stateFileId = fileId;
      await saveFolderCache(cache);
    }

    // 1. Get file metadata first to compare modifiedTime
    fileId = assertValidDriveId(fileId, "downloadStateFromDrive.meta");
    const metaUrl = `https://www.googleapis.com/drive/v3/files/${fileId}?fields=modifiedTime`;
    let metaRes = await fetchWithRetry(metaUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    // If cached fileId is invalid/not found (404), bust cache and re-resolve
    if (metaRes.status === 404) {
      console.warn("[GDrive Service] Cached stateFileId returned 404. Refreshing cache...");
      rootFolderId = await resolveAndConsolidateRootFolder(accessToken);
      cache.rootFolderId = rootFolderId;
      fileId = await findFile(accessToken, fileName, rootFolderId);
      if (!fileId) {
        cache.stateFileId = null;
        await saveFolderCache(cache);
        return null;
      }
      fileId = assertValidDriveId(fileId, "downloadStateFromDrive.resolved");
      cache.stateFileId = fileId;
      await saveFolderCache(cache);
      metaRes = await fetchWithRetry(`https://www.googleapis.com/drive/v3/files/${fileId}?fields=modifiedTime`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    }

    let modifiedTime = "";
    if (metaRes.ok) {
      const meta = await metaRes.json();
      modifiedTime = meta.modifiedTime || "";
    }

    // If not forcing, check if the file was modified since last pull
    if (!force) {
      const checkTimestamp = ifModifiedSince || (typeof localStorage !== "undefined" ? localStorage.getItem("w_gdrive_state_modified_time") : null);
      if (checkTimestamp && modifiedTime && checkTimestamp === modifiedTime) {
        return { content: "", modifiedTime, notModified: true };
      }
    }

    // 2. Download file media content only if modified or forced
    const url = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;
    const res = await fetchWithRetry(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      throw new Error(`Failed to download W_state.json: ${res.statusText}`);
    }
    const content = await res.text();

    return { content, modifiedTime };
  } catch (err) {
    console.error("[GDrive Service] W_state.json download failed:", err);
    return null;
  }
}

/**
 * Syncs a single note to Google Drive under W_Logbook/[Year]/[Date].md structure.
 * Encrypts the uploaded payload with v3 dual-layer AEAD when `driveNotesEncrypted` is enabled.
 * Returns the server modifiedTime string.
 */
export async function syncNoteToDrive(
  accessToken: string,
  dateStr: string,
  content: string,
  options?: { forceEncrypt?: boolean; purgeRevisions?: boolean }
): Promise<string> {
  const year = dateStr.substring(0, 4);
  const fileName = `${dateStr}.md`;

  const prepared = await encodeDriveNoteIfEnabled(dateStr, content, options?.forceEncrypt);
  console.info(`[GDrive Service] Syncing note for ${dateStr} to W_Logbook/${year}/${fileName}...`);

  const cache = await getFolderCache();
  let rootFolderId = cache.rootFolderId;
  let yearFolderId: string | undefined = cache.yearFolderIds[year];
  let stage: "root" | "year" | "file" = "root";

  try {
    // 1. Locate or create root 'W_Logbook' folder
    if (!rootFolderId) {
      rootFolderId = await resolveAndConsolidateRootFolder(accessToken);
      cache.rootFolderId = rootFolderId;
      await saveFolderCache(cache);
    }

    // 2. Locate or create Year subfolder
    stage = "year";
    if (!yearFolderId) {
      const found = await findFolder(accessToken, year, rootFolderId);
      if (found) {
        yearFolderId = found;
      } else {
        console.info(`[GDrive Service] Year folder '${year}' not found. Creating...`);
        yearFolderId = await createFolder(accessToken, year, rootFolderId);
      }
      cache.yearFolderIds[year] = yearFolderId;
      await saveFolderCache(cache);
    }

    // 3. Search for existing Date.md file
    stage = "file";
    let fileId = await findFile(accessToken, fileName, yearFolderId);

    if (options?.purgeRevisions && fileId) {
      const replaced = await replaceFileWithFreshCopy(
        accessToken,
        fileName,
        yearFolderId,
        fileId,
        prepared.body,
        prepared.mimeType
      );
      console.info(`[GDrive Service] Replaced ${fileName} on Drive to purge previous revisions.`);
      return replaced.modifiedTime;
    }

    if (!fileId) {
      console.info(`[GDrive Service] File '${fileName}' does not exist. Creating new...`);
      fileId = await createEmptyFile(accessToken, fileName, yearFolderId);
    }

    // 4. Overwrite file media contents and get server modified time
    const modifiedTime = await uploadFileContent(accessToken, fileId, prepared.body, prepared.mimeType);
    console.info(`[GDrive Service] Successfully sync'd ${fileName} to Drive.`);
    return modifiedTime;
  } catch (err) {
    // Only invalidate the specific cached folder entry on HTTP 404 (preserve cache on transient errors)
    const status = err instanceof DriveHttpError ? err.status : (err as any)?.status;
    if (status === 404) {
      console.warn(`[GDrive Service] 404 during note sync (stage=${stage}), invalidating affected cache entry.`);
      if (stage === "root") {
        cache.rootFolderId = null;
        cache.yearFolderIds = {};
      } else {
        delete cache.yearFolderIds[year];
        if (stage === "year") {
          cache.rootFolderId = null;
        }
      }
      await saveFolderCache(cache);
    } else {
      console.error("[GDrive Service] Note sync failed (preserving folder cache):", err);
    }
    throw err;
  }
}

/**
 * Lists all Year subfolders and downloads missing daily note .md files from Google Drive W_Logbook.
 */
export async function pullNotesFromDrive(accessToken: string, skipDate?: string): Promise<void> {
  const myGen = sessionGeneration;
  let downloadedCount = 0;
  try {
    console.info("[GDrive Service] Starting historical daily notes sync-down from Google Drive...");
    
    // 1. Locate root folder
    const rootFolderId = assertValidDriveId(
      await resolveAndConsolidateRootFolder(accessToken),
      "pullNotesFromDrive.rootFolderId"
    );
    if (sessionGeneration !== myGen) return;

    const cache = await getFolderCache();
    cache.rootFolderId = rootFolderId;
    await saveFolderCache(cache);

    // 2. List all subfolders (Years) under root folder
    const query = `'${rootFolderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    const yearFiles = await listGoogleDriveFiles(accessToken, query, "id,name");
    if (sessionGeneration !== myGen) return;
    console.info(`[GDrive Service] Found ${yearFiles.length} Year folders on Drive.`);

    for (const yearFolder of yearFiles) {
      if (sessionGeneration !== myGen) return;
      const yearName = yearFolder.name;
      const yearFolderId = yearFolder.id;

      // Validate year folder name and Drive ID before querying
      if (!/^\d{4}$/.test(yearName) || !isValidDriveId(yearFolderId)) {
        continue;
      }
      
      // Update local cache
      cache.yearFolderIds[yearName] = yearFolderId;
      await saveFolderCache(cache);

      // 3. List all markdown files inside this Year folder (broadened to catch text/markdown, text/plain, and .md files)
      const noteQuery = `'${yearFolderId}' in parents and trashed = false and (mimeType = 'text/markdown' or mimeType = 'text/plain' or name contains '.md')`;
      const files = await listGoogleDriveFiles(accessToken, noteQuery, "id,name,modifiedTime");
      if (sessionGeneration !== myGen) return;
      console.info(`[GDrive Service] Year ${yearName}: Found ${files.length} markdown notes.`);

      for (const file of files) {
        if (sessionGeneration !== myGen) return;
        // Date.md
        const match = file.name.match(/^(\d{4}-\d{2}-\d{2})\.md$/);
        if (!match) continue;

        const dateStr = match[1];
        if (!validateIsoDate(dateStr)) continue;
        if (!isValidDriveId(file.id)) continue;

        // If explicitly requested to skip (e.g. today's note has active typing deferred)
        if (skipDate && dateStr === skipDate) {
          console.info(`[GDrive Service] Skipping pull for ${dateStr} - active edit deferred.`);
          continue;
        }
        
        // Check if note exists locally
        const existing = await getLocalNoteRecord(dateStr);
        if (sessionGeneration !== myGen) return;
        const parsedRemoteTime = file.modifiedTime ? new Date(file.modifiedTime).getTime() : 0;
        const remoteTime = Number.isFinite(parsedRemoteTime) ? parsedRemoteTime : 0;
        const localTime = existing ? (existing.updatedAt || 0) : 0;

        if (existing) {
          // If local note has un-uploaded pending changes, NEVER overwrite with remote!
          if (existing.sync_pending) {
            console.info(`[GDrive Service] Skipping pull for ${dateStr} - local note has pending unsynced changes.`);
            continue;
          }

          // Skip downloading if local note timestamp is equal or newer than remote
          if (localTime >= remoteTime) {
            continue;
          }
        }

        console.info(`[GDrive Service] Downloading missing or updated note for date ${dateStr}...`);
        
        // 4. Download content with retry/backoff
        const downloadUrl = `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`;
        const fileRes = await fetchWithRetry(downloadUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });

        if (!fileRes.ok) {
          console.error(`[GDrive Service] Failed to download file ${file.name}:`, fileRes.statusText);
          continue;
        }

        const rawNoteContent = await fileRes.text();
        if (sessionGeneration !== myGen) return;

        let noteContent = rawNoteContent;
        const encryptedEnvelope = tryParseEncryptedDriveNote(rawNoteContent);
        if (encryptedEnvelope) {
          if (encryptedEnvelope.date !== dateStr) {
            console.warn(`[GDrive Service] SECURITY SKIP: Encrypted Drive note date mismatch (${encryptedEnvelope.date} vs ${dateStr}).`);
            continue;
          }
          const uid = getCurrentAuthUidFromStorage();
          const dek = await getActiveVaultDek();
          if (!dek) {
            console.info(`[GDrive Service] Encrypted Drive note ${dateStr} awaiting vault unlock.`);
            if (uid && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
              window.dispatchEvent(
                new CustomEvent("w:vault-unlock-required", {
                  detail: { uid, source: "drive-notes", vaultEnvelope: getStoredVaultEnvelope(uid) },
                })
              );
            }
            continue;
          }
          const localVaultEnv = uid ? getStoredVaultEnvelope(uid) : null;
          if (localVaultEnv && encryptedEnvelope.vaultId !== localVaultEnv.vaultId) {
            console.warn(`[GDrive Service] SECURITY SKIP: Encrypted Drive note vaultId mismatch for ${dateStr}.`);
            if (uid && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
              window.dispatchEvent(
                new CustomEvent("w:vault-decrypt-failed", {
                  detail: { uid, source: "drive-notes", date: dateStr, reason: "vault-mismatch" },
                })
              );
            }
            continue;
          }
          try {
            noteContent = await decryptDualString(
              encryptedEnvelope.encrypted,
              dek,
              "drive-notes",
              `drive-note:${encryptedEnvelope.vaultId}:${dateStr}`
            );
          } catch (err) {
            console.error(`[GDrive Service] Failed to decrypt Drive note ${dateStr}:`, err);
            if (uid && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
              window.dispatchEvent(
                new CustomEvent("w:vault-decrypt-failed", {
                  detail: { uid, source: "drive-notes", date: dateStr, reason: "decrypt-failed" },
                })
              );
            }
            continue;
          }
          if (sessionGeneration !== myGen) return;
        }
        
        // Skip system-generated placeholder notes (e.g. old auto-freeze entries)
        const trimmed = noteContent.trim();
        if (!trimmed || /^\[\s*AUTO-FREEZE\s*\]$/i.test(trimmed) || /^\[\s*FROZEN\s*\]$/i.test(trimmed) || /^\[\s*SYSTEM\s*\]$/i.test(trimmed)) {
          continue;
        }

        // Re-check generation, sync_pending, and timestamp right before overwriting local record
        const latestLocal = await getLocalNoteRecord(dateStr);
        if (sessionGeneration !== myGen) return;
        if (latestLocal) {
          if (latestLocal.sync_pending) {
            console.info(`[GDrive Service] Skipping save for ${dateStr} - local note became dirty during download.`);
            continue;
          }
          if ((latestLocal.updatedAt || 0) >= remoteTime) {
            continue;
          }
        }

        // 5. Save to local IndexedDB with remote timestamp
        await saveDownloadedNote(dateStr, noteContent, remoteTime);
        if (sessionGeneration !== myGen) return;
        downloadedCount++;

        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("w:note-synced", {
              detail: { date: dateStr, source: "remote" },
            })
          );
        }
      }
    }

    if (sessionGeneration !== myGen) return;
    console.info(`[GDrive Service] Historical daily notes sync-down completed successfully (${downloadedCount} updated).`);
    if (downloadedCount > 0 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("w:note-synced", { detail: { source: "remote" } }));
    }
  } catch (err) {
    console.error("[GDrive Service] Failed to pull notes from Drive:", err);
    throw err;
  }
}

/**
 * Convenience helper to pull down notes from Google Drive on demand.
 * Obtains a valid access token and calls pullNotesFromDrive.
 */
export async function syncDownLogbookNotes(): Promise<boolean> {
  const accessToken = await getValidAccessToken();
  if (!accessToken) return false;
  await pullNotesFromDrive(accessToken);
  return true;
}

/**
 * Re-uploads all local Daily Notes to Google Drive in the requested mode:
 *   - `encrypt: true` uploads v3 dual-layer encrypted envelopes (optionally purging old plaintext Drive revisions).
 *   - `encrypt: false` uploads standard plaintext Markdown so notes remain readable outside W.
 */
export async function reuploadAllNotesForDriveMode(options: {
  encrypt: boolean;
  purgeRevisions?: boolean;
  onProgress?: (done: number, total: number) => void;
}): Promise<{ uploaded: number; failed: number }> {
  const accessToken = await getValidAccessToken();
  if (!accessToken) {
    throw new Error("[GDrive Service] Sign in to Google Drive before migrating cloud notes.");
  }

  const notes = await getLocalNoteHistory();
  const noteMap = new Map<string, string>();
  for (const n of notes) {
    if (n.date && validateIsoDate(n.date)) {
      noteMap.set(n.date, n.notes ?? "");
    }
  }
  // When encrypting, also re-upload locally emptied dates so old plaintext copies on Drive are replaced
  if (options.encrypt) {
    const allDates = await getAllLocalNoteDates();
    for (const d of allDates) {
      if (!noteMap.has(d)) {
        const rec = await getLocalNoteRecord(d);
        if (rec) {
          noteMap.set(d, rec.notes ?? "");
        }
      }
    }
  }

  const entries = Array.from(noteMap.entries());
  let uploaded = 0;
  let failed = 0;

  for (let i = 0; i < entries.length; i++) {
    const [noteDate, noteText] = entries[i];
    try {
      const localRecord = await getLocalNoteRecord(noteDate);
      const modifiedStr = await syncNoteToDrive(accessToken, noteDate, noteText, {
        forceEncrypt: options.encrypt,
        purgeRevisions: options.purgeRevisions,
      });
      const parsedMs = modifiedStr ? new Date(modifiedStr).getTime() : Date.now();
      const serverMs = Number.isFinite(parsedMs) ? parsedMs : Date.now();
      if (localRecord) {
        await clearSyncPending(noteDate, localRecord.updatedAt, serverMs);
      }
      uploaded++;
    } catch (err) {
      failed++;
      console.error(`[GDrive Service] Failed to migrate Drive note ${noteDate}:`, err);
    }
    options.onProgress?.(i + 1, entries.length);
  }

  return { uploaded, failed };
}

const SYNC_LOCK_KEY = "w_gdrive_sync_lock";
const SYNC_LOCK_TIMEOUT_MS = 30000; // 30 seconds safety timeout
const MAX_SYNC_RETRY_ATTEMPTS = 5;
const BASE_SYNC_RETRY_MS = 5000;
const MAX_SYNC_RETRY_MS = 60_000;

let pendingRetryAttempts = 0;
let pendingRetryTimer: ReturnType<typeof setTimeout> | null = null;

function cancelPendingSyncRetry(): void {
  if (pendingRetryTimer) {
    clearTimeout(pendingRetryTimer);
    pendingRetryTimer = null;
  }
  pendingRetryAttempts = 0;
}

function createSyncLockToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function acquireSyncLock(): string | null {
  if (typeof localStorage === "undefined") return "no-storage";
  const now = Date.now();
  const raw = localStorage.getItem(SYNC_LOCK_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.ts === "number" && now - parsed.ts < SYNC_LOCK_TIMEOUT_MS) {
        return null;
      }
    } catch {
      const lockTime = parseInt(raw, 10);
      if (!isNaN(lockTime) && now - lockTime < SYNC_LOCK_TIMEOUT_MS) {
        return null;
      }
    }
  }
  const owner = createSyncLockToken();
  localStorage.setItem(SYNC_LOCK_KEY, JSON.stringify({ owner, ts: now }));
  // Verify lock ownership to minimize simultaneous multi-tab acquisition race
  const verify = localStorage.getItem(SYNC_LOCK_KEY);
  if (verify) {
    try {
      const parsed = JSON.parse(verify);
      if (parsed?.owner !== owner) return null;
    } catch {
      return null;
    }
  }
  return owner;
}

function releaseSyncLock(ownerToken: string | null): void {
  if (typeof localStorage === "undefined" || !ownerToken || ownerToken === "no-storage") return;
  const raw = localStorage.getItem(SYNC_LOCK_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.owner === ownerToken) {
      localStorage.removeItem(SYNC_LOCK_KEY);
    }
  } catch {
    // Do not blindly remove an unrecognized/legacy lock that another window may own
  }
}

let isSyncRunning = false;

/**
 * Scans local-first IndexedDB for sync_pending notes and uploads them to Google Drive.
 * Exits quietly if the user is not authenticated or offline.
 */
export async function runBackgroundSync(): Promise<void> {
  if (!isSyncCapableContext() || !isDriveAuthenticated()) {
    return;
  }

  if (isSyncRunning) {
    console.info("[GDrive Service] Sync is already running. Skipping trigger.");
    return;
  }

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    console.info("[GDrive Service] Network offline. Postponing sync.");
    return;
  }

  // Acquire owner-token cross-process lock to prevent duplicate creation / clobbering
  const lockOwner = acquireSyncLock();
  if (!lockOwner) {
    console.info("[GDrive Service] Another window is currently syncing. Skipping trigger.");
    return;
  }

  const myGen = sessionGeneration;
  let failedCount = 0;
  let todayDeferred = false;

  try {
    const accessToken = await getValidAccessToken();
    if (sessionGeneration !== myGen || !accessToken) {
      console.info("[GDrive Service] Skipping sync: User not authenticated with Google Drive.");
      return;
    }

    isSyncRunning = true;
    console.info("[GDrive Service] Background sync worker started.");

    const pendingNotes = await getPendingSyncNotes();
    if (sessionGeneration !== myGen) return;
    if (pendingNotes.length === 0) {
      pendingRetryAttempts = 0;
      console.info("[GDrive Service] No pending sync items found. Pulling down remote notes...");
      try {
        await pullNotesFromDrive(accessToken);
      } catch (pullErr) {
        console.warn("[GDrive Service] Error pulling remote notes:", pullErr);
      }
      return;
    }

    console.info(`[GDrive Service] Found ${pendingNotes.length} notes pending sync.`);

    const resetTime = localStorage.getItem("w_daily_reset_time") || "04:00";
    const today = getToday(undefined, resetTime);

    // Sync notes sequentially to avoid race conditions or folder creation duplication
    for (const note of pendingNotes) {
      if (sessionGeneration !== myGen) return;
      if (note.date === today) {
        const lastEditAge = Date.now() - (note.updatedAt || 0);
        // If edited within the last 2 seconds, defer briefly to avoid spamming during active typing
        if (lastEditAge < 2000) {
          console.info(`[GDrive Service] Deferring sync of today's note (${note.date}) - active editing detected.`);
          todayDeferred = true;
          continue;
        }
      }

      try {
        const localStartTimestamp = note.updatedAt;
        const modifiedTimeStr = await syncNoteToDrive(accessToken, note.date, note.notes);
        if (sessionGeneration !== myGen) return;
        const parsedServerMs = modifiedTimeStr ? new Date(modifiedTimeStr).getTime() : Date.now();
        const serverModifiedTimeMs = Number.isFinite(parsedServerMs) ? parsedServerMs : Date.now();
        await clearSyncPending(note.date, localStartTimestamp, serverModifiedTimeMs);
        
        // Dispatch global notification for UI indicators
        window.dispatchEvent(new CustomEvent("w:note-synced", { detail: { date: note.date, source: "upload" } }));
      } catch (err) {
        failedCount++;
        console.error(`[GDrive Service] Failed to sync note for date ${note.date}:`, err);
        // Continue to next note in case one is corrupted, leaving this one flagged pending
      }
    }

    if (sessionGeneration !== myGen) return;

    // Pull down any remote notes after local flush (skip today if active edit was deferred)
    try {
      await pullNotesFromDrive(accessToken, todayDeferred ? today : undefined);
    } catch (pullErr) {
      console.warn("[GDrive Service] Error pulling remote notes after push:", pullErr);
    }

    if (sessionGeneration !== myGen) return;

    const remainingPending = await getPendingSyncNotes();
    if (remainingPending.length === 0) {
      pendingRetryAttempts = 0;
    } else if (failedCount === 0 && todayDeferred) {
      // Only active typing deferred — do not burn failure retry budget
      if (pendingRetryTimer) clearTimeout(pendingRetryTimer);
      pendingRetryTimer = setTimeout(() => {
        pendingRetryTimer = null;
        runBackgroundSync().catch((err) => {
          console.error("[GDrive Service] Follow-up background sync failed:", err);
        });
      }, BASE_SYNC_RETRY_MS);
    } else if (pendingRetryAttempts < MAX_SYNC_RETRY_ATTEMPTS) {
      pendingRetryAttempts++;
      const delayMs = Math.min(
        MAX_SYNC_RETRY_MS,
        BASE_SYNC_RETRY_MS * Math.pow(2, pendingRetryAttempts - 1)
      );
      console.info(
        `[GDrive Service] ${remainingPending.length} pending notes remaining. Scheduling retry ${pendingRetryAttempts}/${MAX_SYNC_RETRY_ATTEMPTS} in ${delayMs}ms.`
      );
      if (pendingRetryTimer) clearTimeout(pendingRetryTimer);
      pendingRetryTimer = setTimeout(() => {
        pendingRetryTimer = null;
        runBackgroundSync().catch((err) => {
          console.error("[GDrive Service] Follow-up background sync failed:", err);
        });
      }, delayMs);
    } else {
      console.warn(
        `[GDrive Service] Reached max retry attempts (${MAX_SYNC_RETRY_ATTEMPTS}) for pending notes. Will retry on next manual/focus sync.`
      );
    }
  } catch (err) {
    console.error("[GDrive Service] Error in background sync lifecycle:", err);
  } finally {
    isSyncRunning = false;
    releaseSyncLock(lockOwner);
    console.info("[GDrive Service] Background sync worker completed cycle.");
  }
}

/**
 * Triggers an immediate, comprehensive sync cycle:
 * 1. Pushes pending local notes and pulls missing remote notes from Drive.
 * 2. Pulls and merges consolidated W_state.json from Drive.
 */
export async function flushAndPullAll(): Promise<void> {
  try {
    await runBackgroundSync();
  } catch (err) {
    console.error("[GDrive Service] Background note sync failed during flush:", err);
  }

  try {
    const { pullAndMergeFromGoogleDrive } = await import("./localDb");
    await pullAndMergeFromGoogleDrive();
  } catch (err) {
    console.error("[GDrive Service] State pull/merge failed during flush:", err);
  }
}

