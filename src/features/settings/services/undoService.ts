import { db, auth, collection, doc, addDoc, getDocs, deleteDoc, query, where, orderBy, limit, getDoc, writeBatch } from "../../../shared/config/firebase";
import { UndoAction, UndoActionType } from "./undoTypes";
import { uncompleteHabit, completeHabit } from "../../habits/services/logService";
import { deleteTodo } from "../../todos/services/todoService";
import { getToday } from "../../../shared/utils/dateUtils";

// ─── Helpers ────────────────────────────────────────────────────

function uid(): string {
  const u = auth.currentUser;
  if (!u) throw new Error("Not authenticated");
  return u.uid;
}

function undoRef() {
  return collection(db, "users", uid(), "undoHistory");
}

// ─── Log an action ──────────────────────────────────────────────

export async function logAction(
  type: UndoActionType,
  description: string,
  reverseData: Record<string, unknown>
): Promise<string> {
  const enrichedReverseData: Record<string, unknown> = { ...reverseData };
  if (
    (type === "habit_complete" || type === "habit_uncomplete") &&
    typeof enrichedReverseData.date !== "string"
  ) {
    const resetTime =
      typeof enrichedReverseData.resetTime === "string"
        ? enrichedReverseData.resetTime
        : undefined;
    enrichedReverseData.date = getToday(undefined, resetTime);
  }

  const action: Omit<UndoAction, "id"> = {
    uid: uid(),
    type,
    description,
    timestamp: Date.now(),
    reverseData: enrichedReverseData,
  };
  const ref = await addDoc(undoRef(), action);
  return ref.id;
}

// ─── Get history ────────────────────────────────────────────────

export async function getHistory(days: number = 7): Promise<UndoAction[]> {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const q = query(
    undoRef(),
    where("timestamp", ">=", cutoff),
    orderBy("timestamp", "desc"),
    limit(100)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as UndoAction));
}

export async function undoAction(actionId: string): Promise<void> {
  const actionRef = doc(db, "users", uid(), "undoHistory", actionId);
  const snap = await getDoc(actionRef);
  if (!snap.exists()) throw new Error("Action not found or expired");
  const action = { id: snap.id, ...snap.data() } as UndoAction;

  // Execute the reverse operation based on action type
  let mutated = false;
  switch (action.type) {
    case "habit_complete": {
      const habitId = action.reverseData.habitId as string;
      const resetTime =
        typeof action.reverseData.resetTime === "string"
          ? action.reverseData.resetTime
          : undefined;
      const actionDate =
        typeof action.reverseData.date === "string"
          ? action.reverseData.date
          : undefined;
      if (!habitId) throw new Error("Missing habitId in undo payload");
      if (actionDate && actionDate !== getToday(undefined, resetTime)) {
        throw new Error(
          `Cannot safely undo habit completion from ${actionDate} (logService.uncompleteHabit targets current day only).`
        );
      }
      const result = await uncompleteHabit(habitId, resetTime, true);
      if (result === null) {
        throw new Error("Habit completion no longer exists to undo");
      }
      mutated = true;
      break;
    }
    case "habit_uncomplete": {
      const habitId = action.reverseData.habitId as string;
      const value = (action.reverseData.value as number) ?? 1;
      const target = action.reverseData.target as number | undefined;
      const resetTime =
        typeof action.reverseData.resetTime === "string"
          ? action.reverseData.resetTime
          : undefined;
      const actionDate =
        typeof action.reverseData.date === "string"
          ? action.reverseData.date
          : undefined;
      if (!habitId) throw new Error("Missing habitId in undo payload");
      if (actionDate && actionDate !== getToday(undefined, resetTime)) {
        throw new Error(
          `Cannot safely redo habit completion from ${actionDate} (logService.completeHabit targets current day only).`
        );
      }
      await completeHabit(habitId, value, target, "", resetTime, true);
      mutated = true;
      break;
    }
    case "todo_create": {
      const todoId = action.reverseData.todoId as string;
      if (!todoId) throw new Error("Missing todoId in undo payload");
      const todoSnap = await getDoc(doc(db, "users", uid(), "todos", todoId));
      if (!todoSnap.exists()) {
        throw new Error("Todo no longer exists");
      }
      await deleteTodo(todoId, true);
      mutated = true;
      break;
    }
    case "todo_complete": {
      // Reverse: mark todo back as active (guard doc existence to avoid ghost resurrection)
      const { updateTodo } = await import("../../todos/services/todoService");
      const todoId = action.reverseData.todoId as string;
      if (!todoId) throw new Error("Missing todoId in undo payload");
      const todoSnap = await getDoc(doc(db, "users", uid(), "todos", todoId));
      if (!todoSnap.exists()) {
        throw new Error("Todo no longer exists");
      }
      const prevNumbered = action.reverseData.prevNumbered as any;
      const updates: any = { status: "active", completedAt: null, updatedAt: Date.now() };
      if (prevNumbered != null) {
        updates.numbered = prevNumbered;
      }
      await updateTodo(todoId, updates);
      mutated = true;
      break;
    }
    case "todo_delete": {
      // Reverse: re-create the todo exactly as it was (preserving ID and metadata)
      const { restoreTodo } = await import("../../todos/services/todoService");
      const todoData = action.reverseData.todoData as any;
      if (!todoData || !todoData.id) {
        throw new Error("Missing todo snapshot to restore");
      }
      await restoreTodo(todoData);
      mutated = true;
      break;
    }
    case "todo_increment": {
      const { updateTodo } = await import("../../todos/services/todoService");
      const todoId = action.reverseData.todoId as string;
      const prevValue = action.reverseData.prevValue as number;
      if (!todoId || typeof prevValue !== "number" || !Number.isFinite(prevValue)) {
        throw new Error("Invalid todo increment undo payload");
      }
      const todoSnap = await getDoc(doc(db, "users", uid(), "todos", todoId));
      if (!todoSnap.exists()) {
        throw new Error("Todo no longer exists");
      }
      await updateTodo(todoId, {
        "numbered.current": prevValue
      } as any);
      mutated = true;
      break;
    }
    case "todo_subtodo_toggle": {
      const { updateTodo } = await import("../../todos/services/todoService");
      const todoId = action.reverseData.todoId as string;
      if (!todoId) throw new Error("Missing todoId in undo payload");
      const todoSnap = await getDoc(doc(db, "users", uid(), "todos", todoId));
      if (!todoSnap.exists()) {
        throw new Error("Todo no longer exists");
      }
      const currentTodo = todoSnap.data() as any;
      const currentSubtodos = Array.isArray(currentTodo?.subtodos) ? currentTodo.subtodos : [];

      const subtodoId =
        typeof action.reverseData.subtodoId === "string"
          ? action.reverseData.subtodoId
          : undefined;
      const prevSubtodos = Array.isArray(action.reverseData.prevSubtodos)
        ? (action.reverseData.prevSubtodos as any[])
        : null;
      const prevStatus = (action.reverseData.prevStatus as "active" | "done") ?? "active";
      const prevCompletedAt = (action.reverseData.prevCompletedAt as number | null) ?? null;

      let nextSubtodos: any[];
      if (subtodoId) {
        const targetIds = new Set<string>([subtodoId]);
        if (Array.isArray(action.reverseData.changedStepIds)) {
          for (const id of action.reverseData.changedStepIds) {
            if (typeof id === "string") targetIds.add(id);
          }
        }
        const prevById = new Map<string, any>();
        if (prevSubtodos) {
          for (const s of prevSubtodos) {
            if (s && typeof s.id === "string") prevById.set(s.id, s);
          }
        }
        let matched = false;
        nextSubtodos = currentSubtodos.map((s: any) => {
          if (!s || !targetIds.has(s.id)) return s;
          matched = true;
          const prevStep = prevById.get(s.id);
          if (prevStep) {
            return {
              ...s,
              completed: Boolean(prevStep.completed),
              completedAt: prevStep.completedAt ?? null,
            };
          }
          if (s.id === subtodoId && typeof action.reverseData.prevCompleted === "boolean") {
            return {
              ...s,
              completed: action.reverseData.prevCompleted,
              completedAt: (action.reverseData.prevCompletedAtStep as number | null) ?? null,
            };
          }
          return s;
        });
        if (!matched) {
          throw new Error("Target sub-todo step no longer exists");
        }
      } else if (prevSubtodos) {
        // Fallback when older undo records lack subtodoId: merge completion flags by ID
        // so unrelated added/edited steps are preserved.
        const prevById = new Map<string, any>();
        for (const s of prevSubtodos) {
          if (s && typeof s.id === "string") prevById.set(s.id, s);
        }
        let changedAny = false;
        nextSubtodos = currentSubtodos.map((s: any) => {
          const prevStep = s && typeof s.id === "string" ? prevById.get(s.id) : undefined;
          if (!prevStep) return s;
          if (s.completed !== prevStep.completed || s.completedAt !== prevStep.completedAt) {
            changedAny = true;
            return {
              ...s,
              completed: Boolean(prevStep.completed),
              completedAt: prevStep.completedAt ?? null,
            };
          }
          return s;
        });
        if (!changedAny && currentTodo.status === prevStatus) {
          throw new Error("Sub-todo state has no remaining changes to undo");
        }
      } else {
        throw new Error("Missing sub-todo undo payload");
      }

      const updates: any = { subtodos: nextSubtodos };
      if (currentTodo.status !== prevStatus) {
        updates.status = prevStatus;
        updates.completedAt = prevCompletedAt;
      }
      await updateTodo(todoId, updates);
      mutated = true;
      break;
    }
    case "strike_added": {
      // Strikes are generally not reversible from undo history,
      // but we log them for visibility. Show as non-undoable.
      throw new Error("Strike additions cannot be undone from history");
    }
  }

  // Remove the undo entry only after a successful mutation
  if (mutated) {
    await deleteDoc(doc(db, "users", uid(), "undoHistory", actionId));
  }
}

// ─── Purge old entries (7-day retention) ─────────────────────────

export async function purgeOldEntries(): Promise<number> {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const q = query(
    undoRef(),
    where("timestamp", "<", cutoff),
    limit(50)
  );
  const snap = await getDocs(q);
  if (snap.empty) return 0;

  const batch = writeBatch(db);
  snap.docs.forEach((d) => {
    batch.delete(d.ref);
  });
  await batch.commit();
  return snap.docs.length;
}
