import {
  DEFAULT_SUBTODO_CONFIG,
  SubTodo,
  SubTodoConfig,
  Todo,
} from "../types";

export interface SubTodoProgress {
  completedCount: number;
  totalCount: number;
  percent: number;
  allCompleted: boolean;
  nextPendingId: string | null;
}

export type SubTodoToggleRejectionReason =
  | "not_found"
  | "sequential_locked"
  | "strict_uncheck_locked";

export const MAX_SUBTODOS = 50;

export type SubTodoToggleResult =
  | {
      ok: true;
      subtodos: SubTodo[];
      toggledTo: boolean;
      shouldCompleteParent: boolean;
      cascadeUncheckedCount: number;
      changedStepIds: string[];
      prevCompleted: boolean;
      prevCompletedAtStep: number | null;
    }
  | {
      ok: false;
      reason: SubTodoToggleRejectionReason;
    };

/**
 * Resolves a todo's sub-todo configuration with safe defaults.
 */
export function resolveSubTodoConfig(
  config?: Partial<SubTodoConfig> | null
): SubTodoConfig {
  return {
    mode: config?.mode === "random" ? "random" : DEFAULT_SUBTODO_CONFIG.mode,
    autoCompleteParent:
      config?.autoCompleteParent ?? DEFAULT_SUBTODO_CONFIG.autoCompleteParent,
    allowEarlyParentCompletion:
      config?.allowEarlyParentCompletion ??
      DEFAULT_SUBTODO_CONFIG.allowEarlyParentCompletion,
    sequentialUncheckMode:
      config?.sequentialUncheckMode === "strict"
        ? "strict"
        : DEFAULT_SUBTODO_CONFIG.sequentialUncheckMode,
  };
}

/**
 * Returns true if a todo carries sub-todo items or is a goal todo.
 */
export function hasSubTodos(todo: Pick<Todo, "type" | "subtodos">): boolean {
  return (
    todo.type === "goal" ||
    (Array.isArray(todo.subtodos) && todo.subtodos.length > 0)
  );
}

/**
 * Returns a copy of sub-todos sorted by ascending order.
 */
export function sortSubTodos(subtodos: SubTodo[] = []): SubTodo[] {
  return [...subtodos].sort((a, b) => a.order - b.order);
}

/**
 * Computes completion progress metrics for a list of sub-todos.
 */
export function getSubTodoProgress(subtodos: SubTodo[] = []): SubTodoProgress {
  const ordered = sortSubTodos(subtodos);
  const totalCount = ordered.length;
  const completedCount = ordered.filter((s) => s.completed).length;
  const percent =
    totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
  const allCompleted = totalCount > 0 && completedCount === totalCount;
  const nextPending = ordered.find((s) => !s.completed);

  return {
    completedCount,
    totalCount,
    percent,
    allCompleted,
    nextPendingId: nextPending ? nextPending.id : null,
  };
}

/**
 * Checks whether an incomplete sub-todo is allowed to be completed right now.
 */
export function canCompleteSubTodo(
  subtodos: SubTodo[],
  subtodoId: string,
  config?: Partial<SubTodoConfig> | null
): boolean {
  const ordered = sortSubTodos(subtodos);
  const index = ordered.findIndex((s) => s.id === subtodoId);
  if (index === -1) return false;

  const resolved = resolveSubTodoConfig(config);
  if (resolved.mode === "random") return true;

  for (let i = 0; i < index; i++) {
    if (!ordered[i].completed) return false;
  }
  return true;
}

/**
 * Checks whether a completed sub-todo is allowed to be unchecked right now.
 */
export function canUncheckSubTodo(
  subtodos: SubTodo[],
  subtodoId: string,
  config?: Partial<SubTodoConfig> | null
): boolean {
  const ordered = sortSubTodos(subtodos);
  const index = ordered.findIndex((s) => s.id === subtodoId);
  if (index === -1) return false;

  const resolved = resolveSubTodoConfig(config);
  if (resolved.mode === "random") return true;
  if (resolved.sequentialUncheckMode === "cascade") return true;

  // Strict sequential uncheck: cannot uncheck if any later step is still completed
  for (let i = index + 1; i < ordered.length; i++) {
    if (ordered[i].completed) return false;
  }
  return true;
}

/**
 * Applies a sub-todo toggle while enforcing sequential/random rules and uncheck policy.
 */
export function applySubTodoToggle(
  todo: Pick<Todo, "subtodos" | "subtodoConfig">,
  subtodoId: string,
  now: number = Date.now()
): SubTodoToggleResult {
  const ordered = sortSubTodos(todo.subtodos || []);
  const index = ordered.findIndex((s) => s.id === subtodoId);
  if (index === -1) {
    return { ok: false, reason: "not_found" };
  }

  const target = ordered[index];
  const config = resolveSubTodoConfig(todo.subtodoConfig);

  if (!target.completed) {
    if (!canCompleteSubTodo(ordered, subtodoId, config)) {
      return { ok: false, reason: "sequential_locked" };
    }

    const updated = ordered.map((item, idx) =>
      idx === index ? { ...item, completed: true, completedAt: now, updatedAt: now } : item
    );
    const { allCompleted } = getSubTodoProgress(updated);

    return {
      ok: true,
      subtodos: updated,
      toggledTo: true,
      shouldCompleteParent: config.autoCompleteParent && allCompleted,
      cascadeUncheckedCount: 0,
      changedStepIds: [target.id],
      prevCompleted: false,
      prevCompletedAtStep: target.completedAt ?? null,
    };
  }

  // Unchecking a currently completed sub-todo
  if (!canUncheckSubTodo(ordered, subtodoId, config)) {
    return { ok: false, reason: "strict_uncheck_locked" };
  }

  let cascadeUncheckedCount = 0;
  const changedStepIds: string[] = [target.id];
  const shouldCascade =
    config.mode === "sequential" && config.sequentialUncheckMode === "cascade";

  const updated = ordered.map((item, idx) => {
    if (idx === index) {
      return { ...item, completed: false, completedAt: null, updatedAt: now };
    }
    if (shouldCascade && idx > index && item.completed) {
      cascadeUncheckedCount++;
      changedStepIds.push(item.id);
      return { ...item, completed: false, completedAt: null, updatedAt: now };
    }
    return item;
  });

  return {
    ok: true,
    subtodos: updated,
    toggledTo: false,
    shouldCompleteParent: false,
    cascadeUncheckedCount,
    changedStepIds,
    prevCompleted: true,
    prevCompletedAtStep: target.completedAt ?? null,
  };
}

/**
 * Checks whether the parent todo is eligible for manual hold-to-complete.
 */
export function canCompleteParentTodo(
  todo: Pick<Todo, "type" | "subtodos" | "subtodoConfig">
): boolean {
  const subtodos = todo.subtodos || [];
  if (subtodos.length === 0) return true;

  const config = resolveSubTodoConfig(todo.subtodoConfig);
  if (config.allowEarlyParentCompletion) return true;

  return getSubTodoProgress(subtodos).allCompleted;
}

/**
 * Creates a new SubTodo item with a stable unique ID.
 */
export function createSubTodoItem(title: string, order: number): SubTodo {
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `st_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

  return {
    id,
    title,
    completed: false,
    completedAt: null,
    order,
  };
}
