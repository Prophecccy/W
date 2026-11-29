import {
  getPendingSyncNotes,
  clearSyncPending,
  getLocalNoteRecord,
  saveDownloadedNote
} from "../../features/logs/services/localLogService";
import { getToday } from "../utils/dateUtils";
import { validateIsoDate } from "../utils/security";
import { get as idbGet, set as idbSet } from "idb-keyval";
import { isSyncCapableContext, isTauri } from "../utils/tauri";

const DRIVE_ID_REGEX = /^[A-Za-z0-9_-]{8,128}$/;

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

export function setWebMemoryToken(accessToken: string, expiresInSeconds: number): void {
  webMemoryAccessToken = accessToken;
  const safeTtl = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600;
  webMemoryExpiresAt = Date.now() + safeTtl * 1000;
}

export function clearWebMemoryToken(): void {
  webMemoryAccessToken = null;
  webMemoryExpiresAt = 0;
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
let refreshTokenInFlight: Promise<string | null> | null = null;

// Helper to asynchronously initialize the session cache from file or localStorage
async function ensureSessionInitialized(): Promise<void> {
  if (isSessionInitialized) return;
  if (!isSyncCapableContext()) {
    isSessionInitialized = true;
    return;
  }

  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const dpapiContents = await invoke<string | null>("secure_store_get", { key: "gdrive_session" });
      if (dpapiContents) {
        cachedSession = JSON.parse(dpapiContents) as OAuthSession;
        console.info("[GDrive Service] OAuth session loaded from DPAPI vault.");
      } else {
        // One-time migration from legacy plaintext AppData file into DPAPI vault
        const { exists, readTextFile, remove, BaseDirectory } = await import("@tauri-apps/plugin-fs");
        if (await exists(TOKENS_FILE, { baseDir: BaseDirectory.AppData })) {
          const contents = await readTextFile(TOKENS_FILE, { baseDir: BaseDirectory.AppData });
          cachedSession = JSON.parse(contents) as OAuthSession;
          await invoke("secure_store_set", { key: "gdrive_session", value: contents }).catch(() => {});
          await remove(TOKENS_FILE, { baseDir: BaseDirectory.AppData }).catch(() => {});
          console.info("[GDrive Service] Migrated legacy OAuth session into DPAPI vault.");
        }
      }
    } catch (e) {
      console.error("[GDrive Service] Failed to load OAuth session from DPAPI vault:", e);
    }
  } else {
    // Web/Mobile uses HttpOnly BFF cookies + in-memory access tokens; scrub any legacy plaintext tokens
    scrubLegacyWebTokenStorage();
  }

  isSessionInitialized = true;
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

/**
 * Saves the OAuth tokens securely.
 */
export async function saveOAuthTokens(
  accessToken: string,
  refreshToken: string,
  expiresIn: number,
  userEmail?: string
): Promise<void> {
  if (!isSyncCapableContext()) {
    return;
  }
  const expiresAt = Date.now() + expiresIn * 1000;
  
  const existingSession = await getOAuthSession();
  const finalRefreshToken = refreshToken || existingSession?.refreshToken || "";
  const finalEmail = userEmail || existingSession?.userEmail || null;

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
  }

  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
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

  window.dispatchEvent(new CustomEvent("w:gdrive-linked"));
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
  const prevSession = cachedSession;
  cachedSession = null;
  isSessionInitialized = true;
  clearWebMemoryToken();
  localStorage.setItem("driveLinked", "false");
  localStorage.removeItem(USER_EMAIL_KEY);
  scrubLegacyWebTokenStorage();

  if (isTauri()) {
    try {
      const tokenToRevoke = prevSession?.refreshToken || prevSession?.accessToken;
      if (tokenToRevoke && isValidTokenString(tokenToRevoke)) {
        await fetch("https://oauth2.googleapis.com/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: tokenToRevoke }),
        }).catch(() => {});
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
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
    } catch {
      /* ignore network errors on logout */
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
 * Retrieves a valid, unexpired access token. Automatically refreshes it if needed.
 */
export async function getValidAccessToken(): Promise<string | null> {
  if (!isSyncCapableContext() || !isDriveAuthenticated()) {
    return null;
  }

  // Web/Mobile: keep refresh tokens strictly in HttpOnly cookies; hold short-lived access token in memory only
  if (!isTauri()) {
    if (webMemoryAccessToken && isValidTokenString(webMemoryAccessToken) && webMemoryExpiresAt > Date.now() + 60000) {
      emitSessionValid();
      return webMemoryAccessToken;
    }

    if (refreshTokenInFlight) {
      return refreshTokenInFlight;
    }

    refreshTokenInFlight = (async () => {
      try {
        const bffRes = await fetch("/api/auth/refresh", {
          method: "POST",
          credentials: "same-origin",
        });

        if (bffRes.ok) {
          const bffData = await bffRes.json();
          if (bffData?.accessToken && isValidTokenString(bffData.accessToken)) {
            setWebMemoryToken(bffData.accessToken, bffData.expiresIn || 3600);
            emitSessionValid();
            return bffData.accessToken;
          }
        } else if (bffRes.status === 401) {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("w:gdrive-session-expired"));
          }
          await clearOAuthTokens();
          return null;
        }
      } catch (err) {
        console.warn("[GDrive Service] /api/auth/refresh failed:", err);
      }

      return null;
    })();

    try {
      return await refreshTokenInFlight;
    } finally {
      refreshTokenInFlight = null;
    }
  }

  const session = await getOAuthSession();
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

  refreshTokenInFlight = (async () => {
    // Otherwise, we need a refresh token to request a new access token on Desktop
    const refreshToken = session?.refreshToken;
    if (!refreshToken || !isValidTokenString(refreshToken)) {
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

    if (!data?.access_token || !isValidTokenString(data.access_token)) {
      return null;
    }

    const newAccessToken = data.access_token;
    const newExpiresIn = data.expires_in || 3600;

    await saveOAuthTokens(newAccessToken, data.refresh_token || refreshToken, newExpiresIn);
    emitSessionValid();

    console.info("[GDrive Service] Access token refreshed successfully.");
    return newAccessToken;
  })();

  try {
    return await refreshTokenInFlight;
  } finally {
    refreshTokenInFlight = null;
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
      throw new Error(`Failed to list files: ${res.statusText}`);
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
async function deleteFileOrFolder(accessToken: string, fileId: string): Promise<void> {
  const safeFileId = assertValidDriveId(fileId, "deleteFileOrFolder");
  const url = `https://www.googleapis.com/drive/v3/files/${safeFileId}`;
  const res = await fetchWithRetry(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    console.warn(`[GDrive Service] Failed to delete file/folder ${safeFileId}: ${res.statusText}`);
  }
}

/**
 * Merges files and folders from a duplicate source folder into a target folder.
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
    const targetRes = await fetch(targetUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    
    let targetItem: GDriveFile | null = null;
    if (targetRes.ok) {
      const data = await targetRes.json();
      if (data.files && data.files.length > 0) {
        targetItem = data.files[0];
      }
    }

    if (targetItem) {
      const safeTargetItemId = assertValidDriveId(targetItem.id, "mergeFolders.targetItem");
      if (item.mimeType === "application/vnd.google-apps.folder" && targetItem.mimeType === "application/vnd.google-apps.folder") {
        await mergeFolders(accessToken, safeItemId, safeTargetItemId);
      } else {
        const sourceTime = item.modifiedTime ? new Date(item.modifiedTime).getTime() : 0;
        const targetTime = targetItem.modifiedTime ? new Date(targetItem.modifiedTime).getTime() : 0;

        if (sourceTime > targetTime) {
          const moveUrl = `https://www.googleapis.com/drive/v3/files/${safeItemId}?addParents=${safeTargetId}&removeParents=${safeSourceId}`;
          const moveRes = await fetch(moveUrl, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (moveRes.ok) {
            await deleteFileOrFolder(accessToken, safeTargetItemId);
          }
        } else {
          await deleteFileOrFolder(accessToken, safeItemId);
        }
      }
    } else {
      const moveUrl = `https://www.googleapis.com/drive/v3/files/${safeItemId}?addParents=${safeTargetId}&removeParents=${safeSourceId}`;
      await fetch(moveUrl, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    }
  }

  await deleteFileOrFolder(accessToken, safeSourceId);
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
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Failed to query W_Logbook folders: ${res.statusText}`);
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
    throw new Error(`Failed to create folder: ${res.statusText}`);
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
    throw new Error(`Failed to create metadata file: ${res.statusText}`);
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
    throw new Error(`Failed to upload file content: ${res.statusText}`);
  }

  const data = await res.json();
  return data.modifiedTime;
}

/**
 * Uploads consolidated W_state.json to Google Drive.
 */
export async function uploadStateToDrive(accessToken: string, content: string): Promise<string> {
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
 * Returns the server modifiedTime string.
 */
export async function syncNoteToDrive(accessToken: string, dateStr: string, content: string): Promise<string> {
  const year = dateStr.substring(0, 4);
  const fileName = `${dateStr}.md`;

  console.info(`[GDrive Service] Syncing note for ${dateStr} to W_Logbook/${year}/${fileName}...`);

  try {
    const cache = await getFolderCache();

    // 1. Locate or create root 'W_Logbook' folder
    let rootFolderId = cache.rootFolderId;
    if (!rootFolderId) {
      rootFolderId = await resolveAndConsolidateRootFolder(accessToken);
      cache.rootFolderId = rootFolderId;
      await saveFolderCache(cache);
    }

    // 2. Locate or create Year subfolder
    let yearFolderId = cache.yearFolderIds[year];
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
    let fileId = await findFile(accessToken, fileName, yearFolderId);

    if (!fileId) {
      console.info(`[GDrive Service] File '${fileName}' does not exist. Creating new...`);
      fileId = await createEmptyFile(accessToken, fileName, yearFolderId);
    }

    // 4. Overwrite raw file media contents and get server modified time
    const modifiedTime = await uploadFileContent(accessToken, fileId, content, "text/markdown");
    console.info(`[GDrive Service] Successfully sync'd ${fileName} to Drive.`);
    return modifiedTime;
  } catch (err) {
    console.error("[GDrive Service] Note sync failed, clearing folder ID cache:", err);
    await clearFolderCache();
    throw err;
  }
}

/**
 * Lists all Year subfolders and downloads missing daily note .md files from Google Drive W_Logbook.
 */
export async function pullNotesFromDrive(accessToken: string, skipDate?: string): Promise<void> {
  let downloadedCount = 0;
  try {
    console.info("[GDrive Service] Starting historical daily notes sync-down from Google Drive...");
    
    // 1. Locate root folder
    let rootFolderId = await resolveAndConsolidateRootFolder(accessToken);

    const cache = await getFolderCache();
    cache.rootFolderId = rootFolderId;
    await saveFolderCache(cache);

    // 2. List all subfolders (Years) under root folder
    const query = `'${rootFolderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    const yearFiles = await listGoogleDriveFiles(accessToken, query, "id,name");
    console.info(`[GDrive Service] Found ${yearFiles.length} Year folders on Drive.`);

    for (const yearFolder of yearFiles) {
      const yearName = yearFolder.name;
      const yearFolderId = yearFolder.id;
      
      // Update local cache
      cache.yearFolderIds[yearName] = yearFolderId;
      await saveFolderCache(cache);

      // 3. List all markdown files inside this Year folder (broadened to catch text/markdown, text/plain, and .md files)
      const noteQuery = `'${yearFolderId}' in parents and trashed = false and (mimeType = 'text/markdown' or mimeType = 'text/plain' or name contains '.md')`;
      const files = await listGoogleDriveFiles(accessToken, noteQuery, "id,name,modifiedTime");
      console.info(`[GDrive Service] Year ${yearName}: Found ${files.length} markdown notes.`);

      for (const file of files) {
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
        const remoteTime = file.modifiedTime ? new Date(file.modifiedTime).getTime() : 0;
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
        
        // 4. Download content
        const downloadUrl = `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`;
        const fileRes = await fetch(downloadUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });

        if (!fileRes.ok) {
          console.error(`[GDrive Service] Failed to download file ${file.name}:`, fileRes.statusText);
          continue;
        }

        const noteContent = await fileRes.text();
        
        // Skip system-generated placeholder notes (e.g. old auto-freeze entries)
        const trimmed = noteContent.trim();
        if (!trimmed || /^\[\s*AUTO-FREEZE\s*\]$/i.test(trimmed) || /^\[\s*FROZEN\s*\]$/i.test(trimmed) || /^\[\s*SYSTEM\s*\]$/i.test(trimmed)) {
          continue;
        }

        // 5. Save to local IndexedDB with remote timestamp
        await saveDownloadedNote(dateStr, noteContent, remoteTime);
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

const SYNC_LOCK_KEY = "w_gdrive_sync_lock";
const SYNC_LOCK_TIMEOUT_MS = 30000; // 30 seconds safety timeout

function acquireSyncLock(): boolean {
  if (typeof localStorage === "undefined") return true;
  const now = Date.now();
  const lockVal = localStorage.getItem(SYNC_LOCK_KEY);
  if (lockVal) {
    const lockTime = parseInt(lockVal, 10);
    // If the lock is not expired, we fail to acquire it
    if (!isNaN(lockTime) && now - lockTime < SYNC_LOCK_TIMEOUT_MS) {
      return false;
    }
  }
  localStorage.setItem(SYNC_LOCK_KEY, now.toString());
  return true;
}

function releaseSyncLock(): void {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(SYNC_LOCK_KEY);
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

  if (!navigator.onLine) {
    console.info("[GDrive Service] Network offline. Postponing sync.");
    return;
  }

  // Acquire cross-process lock to prevent duplicate creation race conditions
  if (!acquireSyncLock()) {
    console.info("[GDrive Service] Another window is currently syncing. Skipping trigger.");
    return;
  }

  try {
    const accessToken = await getValidAccessToken();
    if (!accessToken) {
      console.info("[GDrive Service] Skipping sync: User not authenticated with Google Drive.");
      return;
    }

    isSyncRunning = true;
    console.info("[GDrive Service] Background sync worker started.");

    const pendingNotes = await getPendingSyncNotes();
    if (pendingNotes.length === 0) {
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

    let todayDeferred = false;

    // Sync notes sequentially to avoid race conditions or folder creation duplication
    for (const note of pendingNotes) {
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
        const serverModifiedTimeMs = new Date(modifiedTimeStr).getTime();
        await clearSyncPending(note.date, localStartTimestamp, serverModifiedTimeMs);
        
        // Dispatch global notification for UI indicators
        window.dispatchEvent(new CustomEvent("w:note-synced", { detail: { date: note.date, source: "upload" } }));
      } catch (err) {
        console.error(`[GDrive Service] Failed to sync note for date ${note.date}:`, err);
        // Continue to next note in case one is corrupted, leaving this one flagged pending
      }
    }

    // Pull down any remote notes after local flush (skip today if active edit was deferred)
    try {
      await pullNotesFromDrive(accessToken, todayDeferred ? today : undefined);
    } catch (pullErr) {
      console.warn("[GDrive Service] Error pulling remote notes after push:", pullErr);
    }

    const remainingPending = await getPendingSyncNotes();
    if (remainingPending.length > 0) {
      console.info(`[GDrive Service] ${remainingPending.length} pending notes remaining. Scheduling follow-up sync in 5 seconds.`);
      setTimeout(() => {
        runBackgroundSync().catch((err) => {
          console.error("[GDrive Service] Follow-up background sync failed:", err);
        });
      }, 5000);
    }
  } catch (err) {
    console.error("[GDrive Service] Error in background sync lifecycle:", err);
  } finally {
    isSyncRunning = false;
    releaseSyncLock();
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

