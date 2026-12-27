import { parseAssistantTask, type AssistantCommand } from "./assistantTaskParser";

const GTASKS_API_BASE = "https://tasks.googleapis.com/tasks/v1";
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,256}$/;

export const GTASKS_STORAGE_KEYS = {
  LAST_POLL: "w_gtasks_last_poll",
  LAST_SYNC: "w_gtasks_last_sync",
  SYNC_LOCK: "w_gtasks_sync_lock",
  IMPORTED_IDS: "w_gtasks_imported_ids",
  SCOPE_MISSING: "w_gtasks_scope_missing",
} as const;

const DEFAULT_POLL_INTERVAL_MS = 30_000;
const LOCK_TTL_MS = 20_000;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_IMPORTED_IDS = 500;
const MAX_LIST_PAGES = 20;

interface GoogleTaskItem {
  id?: string;
  title?: string;
  notes?: string;
  due?: string;
  updated?: string;
  status?: string;
  deleted?: boolean;
}

export interface GoogleTasksSyncResult {
  status: "ok" | "skipped" | "scope_missing" | "unauthenticated" | "error";
  importedTodos: number;
  importedHabits: number;
  updatedTodos: number;
  updatedHabits: number;
  deletedTodos: number;
  deletedHabits: number;
  deletedCount: number;
  skippedMalformed: number;
  errors: string[];
}

export interface SyncGoogleTasksOptions {
  /** Override settings flag check (used by manual Sync Now button and tests). */
  enabled?: boolean;
  /** Bypass the 30s throttle and scope-missing pause. */
  force?: boolean;
}

let inFlight = false;

export function isGoogleTasksScopeMissing(): boolean {
  try {
    return localStorage.getItem(GTASKS_STORAGE_KEYS.SCOPE_MISSING) === "true";
  } catch {
    return false;
  }
}

export function clearGoogleTasksScopeMissing(): void {
  try {
    localStorage.removeItem(GTASKS_STORAGE_KEYS.SCOPE_MISSING);
  } catch {
    /* ignore storage errors */
  }
}

export function getGoogleTasksLastSync(): number | null {
  try {
    const raw = localStorage.getItem(GTASKS_STORAGE_KEYS.LAST_SYNC);
    const num = raw ? Number(raw) : NaN;
    return Number.isFinite(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

function readImportedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(GTASKS_STORAGE_KEYS.IMPORTED_IDS);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((x): x is string => typeof x === "string" && x.length > 0));
  } catch {
    return new Set();
  }
}

function writeImportedIds(ids: Set<string>): void {
  try {
    const arr = Array.from(ids);
    const trimmed = arr.length > MAX_IMPORTED_IDS ? arr.slice(arr.length - MAX_IMPORTED_IDS) : arr;
    localStorage.setItem(GTASKS_STORAGE_KEYS.IMPORTED_IDS, JSON.stringify(trimmed));
  } catch {
    /* ignore storage errors */
  }
}

function acquireSyncLock(owner: string): boolean {
  try {
    const now = Date.now();
    const raw = localStorage.getItem(GTASKS_STORAGE_KEYS.SYNC_LOCK);
    if (raw) {
      const parsed = JSON.parse(raw) as { owner?: string; expiresAt?: number };
      if (parsed?.expiresAt && parsed.expiresAt > now && parsed.owner !== owner) {
        return false;
      }
    }
    localStorage.setItem(
      GTASKS_STORAGE_KEYS.SYNC_LOCK,
      JSON.stringify({ owner, expiresAt: now + LOCK_TTL_MS })
    );
    // Re-read to reduce cross-window check-then-set TOCTOU collisions
    const verify = localStorage.getItem(GTASKS_STORAGE_KEYS.SYNC_LOCK);
    if (!verify) return false;
    const confirmed = JSON.parse(verify) as { owner?: string };
    return confirmed?.owner === owner;
  } catch {
    return true;
  }
}

function releaseSyncLock(owner: string): void {
  try {
    const raw = localStorage.getItem(GTASKS_STORAGE_KEYS.SYNC_LOCK);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { owner?: string };
    if (parsed?.owner === owner) {
      localStorage.removeItem(GTASKS_STORAGE_KEYS.SYNC_LOCK);
    }
  } catch {
    /* ignore storage errors */
  }
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isScopeOrPermissionError(status: number, bodyText: string): boolean {
  if (status !== 403) return false;
  const lower = bodyText.toLowerCase();
  return (
    lower.includes("access_token_scope_insufficient") ||
    lower.includes("insufficientpermissions") ||
    lower.includes("insufficient authentication scopes") ||
    lower.includes("insufficient permission")
  );
}

/**
 * Polls the user's primary Google Tasks list for `[W]`, `[W:TODO]`, or `[W:HABIT]` items,
 * creates them in W, and deletes each successfully imported task from Google Tasks.
 * Non-`[W]` tasks and malformed `[W]` tasks are never deleted.
 */
export async function syncGoogleTasksInbox(
  options: SyncGoogleTasksOptions = {}
): Promise<GoogleTasksSyncResult> {
  const empty: GoogleTasksSyncResult = {
    status: "skipped",
    importedTodos: 0,
    importedHabits: 0,
    updatedTodos: 0,
    updatedHabits: 0,
    deletedTodos: 0,
    deletedHabits: 0,
    deletedCount: 0,
    skippedMalformed: 0,
    errors: [],
  };

  if (options.enabled === false) return empty;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return empty;
  if (typeof localStorage === "undefined") return empty;
  if (localStorage.getItem("driveLinked") !== "true") return empty;

  const force = Boolean(options.force);
  if (!force && isGoogleTasksScopeMissing()) {
    return { ...empty, status: "scope_missing" };
  }

  const now = Date.now();
  const lastPoll = Number(localStorage.getItem(GTASKS_STORAGE_KEYS.LAST_POLL) || 0);
  if (!force && lastPoll > 0 && now - lastPoll < DEFAULT_POLL_INTERVAL_MS) {
    return empty;
  }

  if (inFlight) {
    return force ? { ...empty, errors: ["A Google Tasks sync is already running."] } : empty;
  }
  const lockOwner = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  if (!acquireSyncLock(lockOwner)) {
    return force ? { ...empty, errors: ["Another window is syncing Google Tasks. Try again."] } : empty;
  }

  inFlight = true;

  let importedTodos = 0;
  let importedHabits = 0;
  let updatedTodos = 0;
  let updatedHabits = 0;
  let deletedTodos = 0;
  let deletedHabits = 0;
  let deletedCount = 0;
  let skippedMalformed = 0;
  const errors: string[] = [];

  try {
    const { getValidAccessToken } = await import("./googleDriveService");
    const accessToken = await getValidAccessToken();
    if (!accessToken) {
      return { ...empty, status: "unauthenticated" };
    }
    localStorage.setItem(GTASKS_STORAGE_KEYS.LAST_POLL, String(Date.now()));

    // Paginate through all pages so [W:*] commands beyond task #100 are never dropped.
    const items: GoogleTaskItem[] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
      const listUrl =
        `${GTASKS_API_BASE}/lists/@default/tasks` +
        `?showCompleted=false&showHidden=false&maxResults=100${tokenParam}`;

      const listRes = await fetchWithTimeout(listUrl, {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (listRes.status === 401) {
        return { ...empty, status: "unauthenticated" };
      }

      if (!listRes.ok) {
        const errBody = await listRes.text().catch(() => "");
        if (isScopeOrPermissionError(listRes.status, errBody)) {
          localStorage.setItem(GTASKS_STORAGE_KEYS.SCOPE_MISSING, "true");
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("w:gtasks-scope-missing"));
          }
          return { ...empty, status: "scope_missing" };
        }
        if (listRes.status === 403 && errBody.toLowerCase().includes("service_disabled")) {
          return {
            ...empty,
            status: "error",
            errors: ["Google Tasks API is not enabled in your Google Cloud project."],
          };
        }
        return {
          ...empty,
          status: "error",
          errors: [`Google Tasks list request failed (HTTP ${listRes.status}).`],
        };
      }

      const pagePayload = (await listRes.json()) as { items?: GoogleTaskItem[]; nextPageToken?: string };
      if (Array.isArray(pagePayload.items)) {
        items.push(...pagePayload.items);
      }
      const nextToken = typeof pagePayload.nextPageToken === "string" ? pagePayload.nextPageToken.trim() : "";
      if (!nextToken || seenPageTokens.has(nextToken)) {
        break;
      }
      seenPageTokens.add(nextToken);
      pageToken = nextToken;
    }

    // Scope confirmed working
    clearGoogleTasksScopeMissing();

    const importedIds = readImportedIds();

    interface PendingEntry {
      taskId: string;
      dedupeKey: string;
      title: string;
      command: AssistantCommand;
    }

    const deleteQueue: PendingEntry[] = [];
    const updateQueue: PendingEntry[] = [];
    const createQueue: PendingEntry[] = [];

    for (const item of items) {
      if (!item || item.deleted || item.status === "completed") continue;
      const taskId = typeof item.id === "string" ? item.id.trim() : "";
      if (!taskId || !TASK_ID_RE.test(taskId)) continue;

      const parsed = parseAssistantTask({
        title: item.title,
        notes: item.notes,
        due: item.due,
      });

      if (parsed.status === "ignored") continue;

      if (parsed.status === "error") {
        skippedMalformed++;
        errors.push(`Skipped "${item.title || taskId}": ${parsed.reason}`);
        console.warn(`[GTasks Inbox] Skipped malformed task "${item.title}": ${parsed.reason}`);
        continue;
      }

      const dedupeKey = item.updated ? `${taskId}:${item.updated}` : taskId;
      const entry: PendingEntry = {
        taskId,
        dedupeKey,
        title: item.title || taskId,
        command: parsed.command,
      };

      if (entry.command.kind === "delete_todo" || entry.command.kind === "delete_habit") {
        deleteQueue.push(entry);
      } else if (entry.command.kind === "update_todo" || entry.command.kind === "update_habit") {
        updateQueue.push(entry);
      } else {
        createQueue.push(entry);
      }
    }

    // Execute in strict safe order: DELETE -> UPDATE -> CREATE
    const orderedQueue = [...deleteQueue, ...updateQueue, ...createQueue];

    let todoServiceMod: typeof import("../../features/todos/services/todoService") | null = null;
    let habitServiceMod: typeof import("../../features/habits/services/habitService") | null = null;

    const ensureTodoMod = async () => {
      if (!todoServiceMod) {
        todoServiceMod = await import("../../features/todos/services/todoService");
      }
      return todoServiceMod;
    };

    const ensureHabitMod = async () => {
      if (!habitServiceMod) {
        habitServiceMod = await import("../../features/habits/services/habitService");
      }
      return habitServiceMod;
    };

    let groupServiceMod: typeof import("../../features/habits/services/groupService") | null = null;
    let cachedGroups: Array<{ id: string; name: string }> | null = null;

    const resolveGroupId = async (rawGroup: string | null | undefined): Promise<string | null> => {
      if (!rawGroup || typeof rawGroup !== "string" || !rawGroup.trim()) return null;
      if (!groupServiceMod) {
        groupServiceMod = await import("../../features/habits/services/groupService");
      }
      const sanitized = groupServiceMod.sanitizeGroupName(rawGroup);
      if (!sanitized) return null;
      if (!cachedGroups) {
        cachedGroups = await groupServiceMod.getGroups();
      }
      const lower = sanitized.toLowerCase();
      const match = cachedGroups.find(
        (g) => g.id === rawGroup.trim() || groupServiceMod!.sanitizeGroupName(g.name).toLowerCase() === lower
      );
      if (match) return match.id;
      const created = await groupServiceMod.createGroup(sanitized, cachedGroups.length);
      cachedGroups.push({ id: created.id, name: created.name });
      return created.id;
    };

    const findSingleByTitle = <T extends { title: string }>(list: T[], matchTitle: string): T | "not_found" | "ambiguous" => {
      const needle = matchTitle.trim().toLowerCase();
      const matches = list.filter((x) => x.title.trim().toLowerCase() === needle);
      if (matches.length === 0) return "not_found";
      if (matches.length > 1) return "ambiguous";
      return matches[0];
    };

    for (const entry of orderedQueue) {
      const { taskId, dedupeKey, title, command } = entry;

      // If this exact revision was already processed in a prior cycle whose DELETE failed transiently,
      // skip re-executing it and retry deletion from Google Tasks only.
      const alreadyProcessed = importedIds.has(dedupeKey);
      if (!alreadyProcessed) {
        try {
          if (command.kind === "todo") {
            const mod = await ensureTodoMod();
            const resolvedGroup = command.todoData.group ? await resolveGroupId(command.todoData.group) : null;
            await mod.createTodo({ ...command.todoData, group: resolvedGroup });
            importedTodos++;
          } else if (command.kind === "habit") {
            const mod = await ensureHabitMod();
            const resolvedGroup = command.habitData.group ? await resolveGroupId(command.habitData.group) : null;
            await mod.createHabit({ ...command.habitData, group: resolvedGroup });
            importedHabits++;
          } else if (command.kind === "update_todo") {
            const mod = await ensureTodoMod();
            const activeTodos = await mod.getTodos();
            const target = findSingleByTitle(activeTodos, command.matchTitle);
            if (target === "not_found") {
              errors.push(`No active todo named "${command.matchTitle}" to update.`);
              continue;
            }
            if (target === "ambiguous") {
              errors.push(`Multiple active todos named "${command.matchTitle}"; update skipped.`);
              continue;
            }
            const nextFuture = command.updates.future !== undefined ? command.updates.future : target.future;
            const nextDeadline = command.updates.deadline !== undefined ? command.updates.deadline : target.deadline;
            if (nextFuture && nextDeadline && nextFuture > nextDeadline) {
              errors.push(`Start date (${nextFuture}) cannot be after deadline (${nextDeadline}) for "${command.matchTitle}".`);
              continue;
            }
            const finalUpdates = { ...command.updates };
            if (typeof finalUpdates.group === "string") {
              finalUpdates.group = await resolveGroupId(finalUpdates.group);
            }
            await mod.updateTodo(target.id, finalUpdates);
            updatedTodos++;
          } else if (command.kind === "update_habit") {
            const mod = await ensureHabitMod();
            const activeHabits = await mod.getHabits();
            const target = findSingleByTitle(activeHabits, command.matchTitle);
            if (target === "not_found") {
              errors.push(`No active habit named "${command.matchTitle}" to update.`);
              continue;
            }
            if (target === "ambiguous") {
              errors.push(`Multiple active habits named "${command.matchTitle}"; update skipped.`);
              continue;
            }
            const nextStart =
              command.updates.startDate !== undefined ? command.updates.startDate : target.startDate;
            const nextDuration =
              command.updates.duration !== undefined ? command.updates.duration : target.duration;
            if (
              nextStart &&
              nextDuration?.type === "endpoint" &&
              nextDuration.endDate &&
              nextStart > nextDuration.endDate
            ) {
              errors.push(
                `Habit startDate (${nextStart}) cannot be after endDate (${nextDuration.endDate}) for "${command.matchTitle}".`
              );
              continue;
            }
            const finalUpdates = { ...command.updates };
            if (typeof finalUpdates.group === "string") {
              finalUpdates.group = await resolveGroupId(finalUpdates.group);
            }
            await mod.updateHabit(target.id, finalUpdates);
            updatedHabits++;
          } else if (command.kind === "delete_todo") {
            const mod = await ensureTodoMod();
            const activeTodos = await mod.getTodos();
            const target = findSingleByTitle(activeTodos, command.matchTitle);
            if (target === "not_found") {
              errors.push(`No active todo named "${command.matchTitle}" to delete.`);
              continue;
            }
            if (target === "ambiguous") {
              errors.push(`Multiple active todos named "${command.matchTitle}"; delete skipped.`);
              continue;
            }
            await mod.deleteTodo(target.id);
            deletedTodos++;
          } else if (command.kind === "delete_habit") {
            const mod = await ensureHabitMod();
            const activeHabits = await mod.getHabits();
            const target = findSingleByTitle(activeHabits, command.matchTitle);
            if (target === "not_found") {
              errors.push(`No active habit named "${command.matchTitle}" to delete.`);
              continue;
            }
            if (target === "ambiguous") {
              errors.push(`Multiple active habits named "${command.matchTitle}"; delete skipped.`);
              continue;
            }
            await mod.deleteHabit(target.id);
            deletedHabits++;
          }

          importedIds.add(dedupeKey);
          // Persist immediately so a mid-loop crash cannot duplicate on retry
          writeImportedIds(importedIds);
        } catch (execErr) {
          const msg = execErr instanceof Error ? execErr.message : String(execErr);
          errors.push(`Failed to process "${title}": ${msg}`);
          console.error(`[GTasks Inbox] Failed to process task "${title}":`, execErr);
          // Never delete from Google Tasks if local mutation failed
          continue;
        }
      }

      // Delete the processed command task from Google Tasks so the default list stays clean
      try {
        const delUrl = `${GTASKS_API_BASE}/lists/@default/tasks/${encodeURIComponent(taskId)}`;
        const delRes = await fetchWithTimeout(delUrl, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (delRes.ok || delRes.status === 204 || delRes.status === 404) {
          deletedCount++;
        } else {
          const delErr = await delRes.text().catch(() => "");
          if (isScopeOrPermissionError(delRes.status, delErr)) {
            localStorage.setItem(GTASKS_STORAGE_KEYS.SCOPE_MISSING, "true");
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("w:gtasks-scope-missing"));
            }
          }
          errors.push(`Processed "${title}" but delete returned HTTP ${delRes.status}.`);
          console.warn(`[GTasks Inbox] Failed to delete task ${taskId}: HTTP ${delRes.status}`);
        }
      } catch (delErr) {
        const msg = delErr instanceof Error ? delErr.message : String(delErr);
        errors.push(`Processed "${title}" but delete failed: ${msg}`);
        console.warn(`[GTasks Inbox] Delete error for task ${taskId}:`, delErr);
      }
    }

    const totalActions =
      importedTodos + importedHabits + updatedTodos + updatedHabits + deletedTodos + deletedHabits;

    localStorage.setItem(GTASKS_STORAGE_KEYS.LAST_SYNC, String(Date.now()));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("w:gtasks-synced"));
      if (totalActions > 0) {
        window.dispatchEvent(
          new CustomEvent("w:gtasks-imported", {
            detail: {
              importedTodos,
              importedHabits,
              updatedTodos,
              updatedHabits,
              deletedTodos,
              deletedHabits,
              deletedCount,
            },
          })
        );
      }
      if (importedTodos > 0 || updatedTodos > 0) {
        if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
          import("@tauri-apps/api/event")
            .then(({ emit }) => emit("w:launch-sticky"))
            .catch(() => {});
        } else {
          window.dispatchEvent(new CustomEvent("w:launch-sticky"));
        }
      }
      if (importedHabits > 0 || updatedHabits > 0 || deletedHabits > 0) {
        if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
          import("@tauri-apps/api/event")
            .then(({ emit }) => emit("widget-habit-updated", { action: "sync", source: "gtasks" }))
            .catch(() => {});
        } else {
          window.dispatchEvent(new CustomEvent("w:data-synced"));
        }
      }
    }

    return {
      status: "ok",
      importedTodos,
      importedHabits,
      updatedTodos,
      updatedHabits,
      deletedTodos,
      deletedHabits,
      deletedCount,
      skippedMalformed,
      errors,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[GTasks Inbox] Sync cycle failed:", msg);
    return {
      status: "error",
      importedTodos,
      importedHabits,
      updatedTodos,
      updatedHabits,
      deletedTodos,
      deletedHabits,
      deletedCount,
      skippedMalformed,
      errors: [...errors, msg],
    };
  } finally {
    inFlight = false;
    releaseSyncLock(lockOwner);
  }
}
