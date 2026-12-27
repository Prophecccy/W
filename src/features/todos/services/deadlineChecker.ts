import { Todo } from "../types";
import { addStrike } from "../../strikes/services/strikeService";
import { updateTodo, purgeOldCompletedTodos } from "./todoService";
import { getToday } from "../../../shared/utils/dateUtils";
import { getFreezeState, isDateInFreezeRange } from "../../freeze/services/freezeService";

export interface DeadlineCheckResult {
  strikesAdded: number;
  updatedTodos: Todo[];
}

/**
 * Checks for past-due deadline todos and applies strikes without mutating caller objects.
 * Returns both the strike count and updated shallow copies for multi-day gap processing.
 */
export async function checkDeadlinesDetailed(
  todos: Todo[],
  userResetTime?: string,
  today: string = getToday(undefined, userResetTime)
): Promise<DeadlineCheckResult> {
  let strikesAdded = 0;

  let freezeState;
  try {
    freezeState = await getFreezeState();
  } catch (err) {
    console.warn("[deadlineChecker] Failed to fetch freeze state, aborting deadline check:", err);
    return { strikesAdded: 0, updatedTodos: todos };
  }

  const updatedTodos: Todo[] = [];

  for (const originalTodo of todos) {
    let todo: Todo = originalTodo;
    const wasActiveOnDay =
      todo.status === "active" ||
      (todo.status === "done" &&
        todo.completedAt &&
        getToday(new Date(todo.completedAt), userResetTime) >= today);
    if (
      !wasActiveOnDay ||
      (todo.future && todo.future > today) ||
      !todo.deadline ||
      !/^\d{4}-\d{2}-\d{2}$/.test(todo.deadline) ||
      todo.strikeIssued
    ) {
      updatedTodos.push(todo);
      continue;
    }

    // String comparison works strictly for YYYY-MM-DD
    if (todo.deadline < today) {
      // Skip applying strikes or clearing deadlines if the deadline date is within a freeze range.
      if (isDateInFreezeRange(freezeState, todo.deadline)) {
        await updateTodo(todo.id, { deadline: today });
        todo = { ...todo, deadline: today };
        updatedTodos.push(todo);
        continue;
      }
      try {
        // Apply strike FIRST so strikeIssued is only recorded after addStrike succeeds
        const strikeResult = await addStrike(todo.id, todo.title, "missed", today);
        if (strikeResult.added) {
          strikesAdded++;
        }

        const completedTimestamp = new Date(today + "T12:00:00").getTime();
        if (todo.postDeadlineAction === "disappear") {
          const updates: Partial<Todo> = { strikeIssued: true };
          let nextTodo: Todo = { ...todo, strikeIssued: true };
          let transitionedToDone = false;
          if (todo.status !== "done") {
            updates.status = "done";
            nextTodo.status = "done";
            if (!todo.completedAt) {
              updates.completedAt = completedTimestamp;
              nextTodo.completedAt = completedTimestamp;
            }
            if (todo.type === "numbered" && todo.numbered) {
              const completedNumbered = {
                ...todo.numbered,
                current: todo.numbered.target,
              };
              updates.numbered = completedNumbered;
              nextTodo.numbered = completedNumbered;
            }
            transitionedToDone = true;
          }
          await updateTodo(todo.id, updates);
          todo = nextTodo;
          if (transitionedToDone) {
            await purgeOldCompletedTodos();
          }
        } else {
          // Keep: keep on board (active + keeps deadline), mark strikeIssued to prevent duplicate strikes
          await updateTodo(todo.id, { strikeIssued: true });
          todo = { ...todo, strikeIssued: true };
        }
      } catch (e) {
        console.error("Failed to process missed todo:", todo.title, e);
      }
    }

    updatedTodos.push(todo);
  }

  return { strikesAdded, updatedTodos };
}

export async function checkDeadlines(
  todos: Todo[],
  userResetTime?: string,
  today: string = getToday(undefined, userResetTime)
): Promise<number> {
  const { strikesAdded } = await checkDeadlinesDetailed(todos, userResetTime, today);
  return strikesAdded;
}
