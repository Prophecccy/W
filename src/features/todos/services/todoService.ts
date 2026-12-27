import { db, auth, collection, doc, setDoc, getDoc, getDocs, query, where, orderBy, updateDoc, deleteDoc, limit, writeBatch } from "../../../shared/config/firebase";
import { sanitizeText } from "../../../shared/utils/security";
import { SubTodo, Todo } from "../types";
import {
  applySubTodoToggle,
  canCompleteParentTodo,
  createSubTodoItem,
  MAX_SUBTODOS,
  resolveSubTodoConfig,
  SubTodoToggleRejectionReason,
} from "../utils/subtodoUtils";
import { isTauri } from "../../../shared/utils/tauri";

function uid(): string {
  const u = auth.currentUser;
  if (!u) throw new Error("Not authenticated");
  return u.uid;
}

function todosRef() {
  return collection(db, "users", uid(), "todos");
}

function todoDoc(todoId: string) {
  return doc(db, "users", uid(), "todos", todoId);
}

async function notifyTodoUpdated() {
  if (isTauri()) {
    try {
      const { emit } = await import("@tauri-apps/api/event");
      await emit("widget-todo-updated");
    } catch (e) {
      console.warn("Failed to emit widget-todo-updated:", e);
    }
  }
}

function sanitizeSubTodos(subtodos: SubTodo[]): SubTodo[] {
  const seenIds = new Set<string>();
  const clean: SubTodo[] = [];
  for (let idx = 0; idx < subtodos.length && clean.length < MAX_SUBTODOS; idx++) {
    const item = subtodos[idx];
    if (!item || typeof item !== "object") continue;
    const title = sanitizeText(typeof item.title === "string" ? item.title : "", 200);
    if (!title) continue;
    let id =
      typeof item.id === "string" && item.id.trim().length > 0 && item.id.trim().length <= 128
        ? item.id.trim()
        : createSubTodoItem(title, clean.length).id;
    if (seenIds.has(id)) {
      id = createSubTodoItem(title, clean.length).id;
    }
    seenIds.add(id);
    const completed = Boolean(item.completed);
    const completedAt = completed
      ? typeof item.completedAt === "number" && Number.isFinite(item.completedAt)
        ? item.completedAt
        : Date.now()
      : null;
    const order =
      typeof item.order === "number" && Number.isFinite(item.order) ? item.order : clean.length;
    const sanitized: SubTodo = {
      id,
      title,
      completed,
      completedAt,
      order,
      ...(typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)
        ? { updatedAt: item.updatedAt }
        : {}),
    };
    clean.push(sanitized);
  }
  return clean;
}

function sanitizeNumberedConfig(raw: any): { current: number; target: number } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rawTarget = Number(raw.target);
  const target = Number.isFinite(rawTarget) ? Math.max(2, Math.min(999, Math.round(rawTarget))) : 5;
  const rawCurrent = Number(raw.current);
  const current = Number.isFinite(rawCurrent) ? Math.max(0, Math.min(target, Math.round(rawCurrent))) : 0;
  return { current, target };
}

// ─── CRUD ────────────────────────────────────────────────────────

export async function createTodo(
  todoData: Omit<Todo, "id" | "uid" | "createdAt" | "status" | "completedAt">
): Promise<string> {
  const newRef = doc(todosRef());
  const sanitizedTitle = sanitizeText(todoData.title, 200);
  const sanitizedDescription = todoData.description ? sanitizeText(todoData.description, 2000) : "";
  const sanitizedSubTodos = Array.isArray(todoData.subtodos)
    ? sanitizeSubTodos(todoData.subtodos)
    : undefined;
  const sanitizedNumbered =
    todoData.type === "numbered" && todoData.numbered
      ? sanitizeNumberedConfig(todoData.numbered)
      : undefined;
  const todo: Todo = {
    ...todoData,
    title: sanitizedTitle,
    description: sanitizedDescription,
    ...(sanitizedNumbered ? { numbered: sanitizedNumbered } : {}),
    ...(sanitizedSubTodos !== undefined ? { subtodos: sanitizedSubTodos } : {}),
    ...(todoData.type === "goal" || (sanitizedSubTodos && sanitizedSubTodos.length > 0)
      ? { subtodoConfig: resolveSubTodoConfig(todoData.subtodoConfig) }
      : {}),
    id: newRef.id,
    uid: uid(),
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    completedAt: null,
    order: todoData.order ?? Date.now(),
  };
  await setDoc(newRef, todo);

  // Log to undo history
  try {
    const { logAction } = await import("../../settings/services/undoService");
    await logAction("todo_create", `[ TODO CREATED ] - ${todo.title}`, { todoId: todo.id });
  } catch (err) {
    console.error("Failed to log todo_create:", err);
  }

  try {
    const { updateInteractionDate } = await import("../../freeze/services/freezeService");
    updateInteractionDate().catch(() => {});
  } catch (e) {}

  await notifyTodoUpdated();
  return todo.id;
}

export async function restoreTodo(todo: Todo): Promise<void> {
  const restored: Todo = {
    ...todo,
    deleted: false,
    updatedAt: Date.now(),
  };
  await setDoc(todoDoc(todo.id), restored);
  await notifyTodoUpdated();
}

/** 
 * Fetches all active todos.
 * NOTE: Requires Firestore composite index: status ASC, order ASC
 */
export async function getTodos(): Promise<Todo[]> {
  if (!auth.currentUser) return [];
  const q = query(todosRef(), where("status", "==", "active"), orderBy("order", "asc"));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Todo));
}

/** 
 * Fetches completed todos.
 * NOTE: Requires Firestore composite index: status ASC, completedAt DESC
 */
export async function getCompletedTodos(): Promise<Todo[]> {
  if (!auth.currentUser) return [];
  const q = query(
    todosRef(),
    where("status", "==", "done"),
    orderBy("completedAt", "desc"),
    limit(50)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Todo));
}

export async function updateTodo(todoId: string, updates: Partial<Todo>): Promise<void> {
  // Enforce locked properties (uid, id, createdAt, etc. usually handled by omit at UI, but adding safe types here helps)
  const safeUpdates = { ...updates };
  delete safeUpdates.id;
  delete safeUpdates.uid;
  if (typeof safeUpdates.title === "string") {
    safeUpdates.title = sanitizeText(safeUpdates.title, 200);
  }
  if (typeof safeUpdates.description === "string") {
    safeUpdates.description = sanitizeText(safeUpdates.description, 2000);
  }
  if (safeUpdates.numbered !== undefined && safeUpdates.numbered !== null) {
    safeUpdates.numbered = sanitizeNumberedConfig(safeUpdates.numbered);
  }
  if (Array.isArray(safeUpdates.subtodos)) {
    safeUpdates.subtodos = sanitizeSubTodos(safeUpdates.subtodos);
  }
  if (safeUpdates.subtodoConfig) {
    safeUpdates.subtodoConfig = resolveSubTodoConfig(safeUpdates.subtodoConfig);
  }
  delete safeUpdates.type; // Type is locked per rules
  delete safeUpdates.createdAt;
  safeUpdates.updatedAt = Date.now();

  await updateDoc(todoDoc(todoId), safeUpdates);
  await notifyTodoUpdated();
}

export async function deleteTodo(todoId: string, skipLog = false): Promise<void> {
  if (!skipLog) {
    let finalTodo: Todo | null = null;
    try {
      const snap = await getDoc(todoDoc(todoId));
      if (snap.exists()) {
        finalTodo = { id: snap.id, ...snap.data() } as Todo;
      }
    } catch (err) {
      console.warn("Failed to fetch todo before deletion:", err);
    }

    if (finalTodo) {
      try {
        const { logAction } = await import("../../settings/services/undoService");
        await logAction("todo_delete", `[ TODO DELETED ] - ${finalTodo.title}`, {
          todoId: finalTodo.id,
          todoData: finalTodo,
        });
      } catch (err) {
        console.error("Failed to log todo_delete:", err);
      }
    }
  }

  await deleteDoc(todoDoc(todoId));
  await notifyTodoUpdated();
}

export async function completeTodo(todoId: string): Promise<void> {
  let title = "Todo";
  let numbered: any = null;
  const snap = await getDoc(todoDoc(todoId));
  if (snap.exists()) {
    const data = { id: snap.id, ...snap.data() } as Todo;
    if (!canCompleteParentTodo(data)) {
      throw new Error("Complete all sub-todos before completing this goal");
    }
    title = data.title;
    numbered = data.numbered || null;
  }

  const updates: any = {
    status: "done",
    completedAt: Date.now(),
    updatedAt: Date.now(),
  };

  if (numbered) {
    updates.numbered = {
      ...numbered,
      current: numbered.target,
    };
  }

  await updateDoc(todoDoc(todoId), updates);

  // Log to undo history
  try {
    const { logAction } = await import("../../settings/services/undoService");
    await logAction("todo_complete", `[ TODO COMPLETED ] - ${title}`, {
      todoId,
      prevNumbered: numbered,
    });
  } catch (err) {
    console.error("Failed to log todo_complete:", err);
  }

  await purgeOldCompletedTodos();
  try {
    const { updateInteractionDate } = await import("../../freeze/services/freezeService");
    updateInteractionDate().catch(() => {});
  } catch (e) {}
  await notifyTodoUpdated();
}

export type ToggleSubTodoServiceResult =
  | {
      ok: true;
      todo: Todo;
      autoCompleted: boolean;
      cascadeUncheckedCount: number;
    }
  | {
      ok: false;
      reason: SubTodoToggleRejectionReason | "already_done";
    };

const subTodoLocks = new Map<string, Promise<unknown>>();

function withSubTodoLock<T>(todoId: string, fn: () => Promise<T>): Promise<T> {
  const prev = subTodoLocks.get(todoId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  // Swallow rejection on the internal cleanup chain so rejected operations never trigger UnhandledPromiseRejection.
  const cleanup = next.then(
    () => undefined,
    () => undefined
  ).then(() => {
    if (subTodoLocks.get(todoId) === cleanup) {
      subTodoLocks.delete(todoId);
    }
  });
  subTodoLocks.set(todoId, cleanup);
  return next;
}

/**
 * Toggles a sub-todo item inside a todo while enforcing sequential/random
 * and parent auto-completion rules. Serialized per todoId.
 */
export async function toggleSubTodo(
  todoId: string,
  subtodoId: string
): Promise<ToggleSubTodoServiceResult> {
  return withSubTodoLock(todoId, async () => {
    const snap = await getDoc(todoDoc(todoId));
    if (!snap.exists()) {
      return { ok: false, reason: "not_found" };
    }

    const currentTodo = { id: snap.id, ...snap.data() } as Todo;
    if (currentTodo.status === "done") {
      return { ok: false, reason: "already_done" };
    }

    const now = Date.now();
    const result = applySubTodoToggle(currentTodo, subtodoId, now);

    if (!result.ok) {
      return { ok: false, reason: result.reason };
    }

    const prevSubtodos = currentTodo.subtodos || [];
    const prevStatus = currentTodo.status;
    const prevCompletedAt = currentTodo.completedAt;

    const updates: Partial<Todo> = {
      subtodos: result.subtodos,
      updatedAt: now,
    };

    if (result.shouldCompleteParent) {
      updates.status = "done";
      updates.completedAt = now;
    }

    await updateDoc(todoDoc(todoId), updates);

    const updatedTodo: Todo = {
      ...currentTodo,
      ...updates,
    };

    try {
      const { logAction } = await import("../../settings/services/undoService");
      const targetStep = prevSubtodos.find((s) => s.id === subtodoId);
      const label = result.toggledTo ? "STEP COMPLETED" : "STEP UNCHECKED";
      await logAction(
        "todo_subtodo_toggle",
        `[ ${label} ] - ${currentTodo.title}${targetStep ? `: ${targetStep.title}` : ""}`,
        {
          todoId,
          subtodoId,
          changedStepIds: result.changedStepIds,
          prevCompleted: result.prevCompleted,
          prevCompletedAtStep: result.prevCompletedAtStep,
          prevSubtodos,
          prevStatus,
          prevCompletedAt,
        }
      );
    } catch (err) {
      console.error("Failed to log todo_subtodo_toggle:", err);
    }

    if (result.shouldCompleteParent) {
      await purgeOldCompletedTodos();
    }

    try {
      const { updateInteractionDate } = await import("../../freeze/services/freezeService");
      updateInteractionDate().catch(() => {});
    } catch {}

    await notifyTodoUpdated();
    return {
      ok: true,
      todo: updatedTodo,
      autoCompleted: result.shouldCompleteParent,
      cascadeUncheckedCount: result.cascadeUncheckedCount,
    };
  });
}

// ─── Numbered logic ──────────────────────────────────────────────

export async function incrementNumberedTodo(todoId: string, currentTodo: Todo): Promise<void> {
  if (currentTodo.type !== "numbered" || !currentTodo.numbered) {
    throw new Error("Target todo is not a numbered todo");
  }

  return withSubTodoLock(todoId, async () => {
    const snap = await getDoc(todoDoc(todoId));
    const freshData = snap.exists() ? ({ id: snap.id, ...snap.data() } as Todo) : null;
    const prevValue =
      freshData?.numbered && typeof freshData.numbered.current === "number"
        ? freshData.numbered.current
        : Math.max(0, currentTodo.numbered!.current - 1);
    const target =
      freshData?.numbered && typeof freshData.numbered.target === "number"
        ? freshData.numbered.target
        : currentTodo.numbered!.target;
    const nextCurrent = Math.max(0, Math.min(target, Math.round(currentTodo.numbered!.current)));

    await updateDoc(todoDoc(todoId), {
      "numbered.current": nextCurrent,
      updatedAt: Date.now(),
    });

    // Log to undo history
    try {
      const { logAction } = await import("../../settings/services/undoService");
      await logAction("todo_increment", `[ TODO INCREMENTED ] - ${currentTodo.title}`, {
        todoId,
        prevValue,
      });
    } catch (err) {
      console.error("Failed to log todo_increment:", err);
    }

    try {
      const { updateInteractionDate } = await import("../../freeze/services/freezeService");
      updateInteractionDate().catch(() => {});
    } catch {}

    await notifyTodoUpdated();
  });
}

/**
 * Serialized atomic increment (+1) reading fresh DB state under the per-todo lock.
 * Prevents double-click races on sticky notes and cards from dropping counts.
 */
export async function stepIncrementNumberedTodo(
  todoId: string
): Promise<{ todo: Todo; completed: boolean } | null> {
  return withSubTodoLock(todoId, async () => {
    const snap = await getDoc(todoDoc(todoId));
    if (!snap.exists()) return null;
    const currentTodo = { id: snap.id, ...snap.data() } as Todo;
    if (currentTodo.status === "done" || currentTodo.type !== "numbered" || !currentTodo.numbered) {
      return null;
    }

    const prevNumbered = { ...currentTodo.numbered };
    const nextCurrent = prevNumbered.current + 1;
    const now = Date.now();

    if (nextCurrent >= prevNumbered.target) {
      await updateDoc(todoDoc(todoId), {
        "numbered.current": prevNumbered.target,
        status: "done",
        completedAt: now,
        updatedAt: now,
      });

      try {
        const { logAction } = await import("../../settings/services/undoService");
        await logAction("todo_complete", `[ TODO COMPLETED ] - ${currentTodo.title}`, {
          todoId,
          prevNumbered,
        });
      } catch (err) {
        console.error("Failed to log todo_complete:", err);
      }

      await purgeOldCompletedTodos();
      try {
        const { updateInteractionDate } = await import("../../freeze/services/freezeService");
        updateInteractionDate().catch(() => {});
      } catch {}
      await notifyTodoUpdated();
      return {
        todo: {
          ...currentTodo,
          numbered: { ...prevNumbered, current: prevNumbered.target },
          status: "done",
          completedAt: now,
          updatedAt: now,
        },
        completed: true,
      };
    }

    await updateDoc(todoDoc(todoId), {
      "numbered.current": nextCurrent,
      updatedAt: now,
    });

    try {
      const { logAction } = await import("../../settings/services/undoService");
      await logAction("todo_increment", `[ TODO INCREMENTED ] - ${currentTodo.title}`, {
        todoId,
        prevValue: prevNumbered.current,
      });
    } catch (err) {
      console.error("Failed to log todo_increment:", err);
    }

    try {
      const { updateInteractionDate } = await import("../../freeze/services/freezeService");
      updateInteractionDate().catch(() => {});
    } catch {}
    await notifyTodoUpdated();

    return {
      todo: {
        ...currentTodo,
        numbered: { ...prevNumbered, current: nextCurrent },
        updatedAt: now,
      },
      completed: false,
    };
  });
}

export async function completeNumberedTodoFull(todoId: string, currentTodo: Todo): Promise<void> {
  if (currentTodo.type !== "numbered" || !currentTodo.numbered) {
    throw new Error("Target todo is not a numbered todo");
  }

  const prevNumbered = { ...currentTodo.numbered };

  await updateDoc(todoDoc(todoId), {
    "numbered.current": currentTodo.numbered.target,
    status: "done",
    completedAt: Date.now(),
    updatedAt: Date.now(),
  });

  // Log to undo history
  try {
    const { logAction } = await import("../../settings/services/undoService");
    await logAction("todo_complete", `[ TODO COMPLETED ] - ${currentTodo.title}`, {
      todoId,
      prevNumbered,
    });
  } catch (err) {
    console.error("Failed to log todo_complete:", err);
  }

  await purgeOldCompletedTodos();
  try {
    const { updateInteractionDate } = await import("../../freeze/services/freezeService");
    updateInteractionDate().catch(() => {});
  } catch (e) {}
  await notifyTodoUpdated();
}

export async function purgeOldCompletedTodos(): Promise<void> {
  if (!auth.currentUser) return;
  try {
    const q = query(
      todosRef(),
      where("status", "==", "done"),
      orderBy("completedAt", "desc"),
      limit(100)
    );
    const snap = await getDocs(q);
    if (snap.size > 50) {
      const docsToDelete = snap.docs.slice(50);
      const batch = writeBatch(db);
      for (const d of docsToDelete) {
        batch.delete(d.ref);
      }
      await batch.commit();
    }
  } catch (err) {
    console.error("Failed to purge old completed todos:", err);
  }
}

// ─── Pending Completions for Transactional Safety ──────────────────
let pendingCompletions: Array<{ todoId: string; numbered?: any }> = [];

export function addPendingCompletion(todoId: string, numbered?: any) {
  if (!pendingCompletions.some(c => c.todoId === todoId)) {
    pendingCompletions.push({ todoId, numbered });
  }
}

export function removePendingCompletion(todoId: string) {
  pendingCompletions = pendingCompletions.filter(c => c.todoId !== todoId);
}

export function clearPendingCompletions() {
  pendingCompletions = [];
}

export async function flushPendingCompletions() {
  if (pendingCompletions.length === 0) return;
  const completionsToFlush = [...pendingCompletions];
  pendingCompletions = [];

  const failed: Array<{ todoId: string; numbered?: any }> = [];

  const promises = completionsToFlush.map(async (c) => {
    try {
      if (c.numbered) {
        const snap = await getDoc(todoDoc(c.todoId));
        if (!snap.exists()) return;
        const data = { id: snap.id, ...snap.data() } as Todo;
        await completeNumberedTodoFull(c.todoId, {
          ...data,
          type: "numbered",
          title: data.title || "Todo",
          numbered: c.numbered,
        });
      } else {
        await completeTodo(c.todoId);
      }
    } catch (err) {
      console.error("Failed to flush pending completion on close:", err);
      failed.push(c);
    }
  });
  await Promise.all(promises);

  for (const item of failed) {
    if (!pendingCompletions.some((p) => p.todoId === item.todoId)) {
      pendingCompletions.push(item);
    }
  }
}
