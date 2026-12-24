import { db, auth, collection, doc, setDoc, getDoc, getDocs, query, where, orderBy, updateDoc, deleteDoc, limit, writeBatch } from "../../../shared/config/firebase";
import { sanitizeText } from "../../../shared/utils/security";
import { SubTodo, Todo } from "../types";
import {
  applySubTodoToggle,
  canCompleteParentTodo,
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
  return subtodos
    .map((item, idx) => ({
      id: typeof item.id === "string" && item.id.trim() ? item.id : `st_${Date.now()}_${idx}`,
      title: sanitizeText(item.title || "", 200),
      completed: Boolean(item.completed),
      completedAt: item.completed ? item.completedAt ?? Date.now() : null,
      order: typeof item.order === "number" ? item.order : idx,
    }))
    .filter((item) => item.title.length > 0);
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
  const todo: Todo = {
    ...todoData,
    title: sanitizedTitle,
    description: sanitizedDescription,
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
  const cleanup = next.finally(() => {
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

  await updateDoc(todoDoc(todoId), {
    "numbered.current": currentTodo.numbered.current,
    updatedAt: Date.now(),
  });

  // Log to undo history
  try {
    const { logAction } = await import("../../settings/services/undoService");
    await logAction("todo_increment", `[ TODO INCREMENTED ] - ${currentTodo.title}`, {
      todoId,
      prevValue: Math.max(0, currentTodo.numbered.current - 1),
    });
  } catch (err) {
    console.error("Failed to log todo_increment:", err);
  }

  try {
    const { updateInteractionDate } = await import("../../freeze/services/freezeService");
    updateInteractionDate().catch(() => {});
  } catch {}

  await notifyTodoUpdated();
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
