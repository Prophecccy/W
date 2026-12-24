import { Todo } from "../types";
import { addStrike } from "../../strikes/services/strikeService";
import { updateTodo, purgeOldCompletedTodos } from "./todoService";
import { getToday } from "../../../shared/utils/dateUtils";
import { getFreezeState, isDateInFreezeRange } from "../../freeze/services/freezeService";

/**
 * Checks for past-due deadline todos and applies strikes.
 * Modifies the todo to clear the deadline so it doesn't repeatedly apply strikes,
 * OR we can rely on checking strike history. To be safe, checking strike history
 * prevents duplicate strikes, but for now we will clear the deadline so it falls back to standard todo.
 */
export async function checkDeadlines(
  todos: Todo[],
  userResetTime?: string,
  today: string = getToday(undefined, userResetTime)
): Promise<number> {
  let strikesAdded = 0;
  
  let freezeState;
  try {
    freezeState = await getFreezeState();
  } catch (err) {
    console.warn("[deadlineChecker] Failed to fetch freeze state, aborting deadline check:", err);
    return 0;
  }
  
  for (const todo of todos) {
    const wasActiveOnDay = todo.status === "active" || (todo.status === "done" && todo.completedAt && getToday(new Date(todo.completedAt), userResetTime) >= today);
    if (!wasActiveOnDay) continue;
    if (todo.future && todo.future > today) continue; // Skip future (hidden) todos
    if (!todo.deadline) continue;
    if (todo.strikeIssued) continue; // Skip if a strike has already been issued for this todo

    // String comparison works for YYYY-MM-DD
    if (todo.deadline < today) {
      // BUG 6: Skip applying strikes or clearing deadlines if the deadline date is within a freeze range.
      // Update the deadline to today (first active day) to clear the permanent overdue state.
      if (isDateInFreezeRange(freezeState, todo.deadline)) {
        await updateTodo(todo.id, { deadline: today });
        todo.deadline = today;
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
          const updates: any = { strikeIssued: true };
          let transitionedToDone = false;
          if (todo.status !== "done") {
            updates.status = "done";
            if (!todo.completedAt) {
              updates.completedAt = completedTimestamp;
            }
            if (todo.type === "numbered" && todo.numbered) {
              updates.numbered = {
                ...todo.numbered,
                current: todo.numbered.target
              };
            }
            transitionedToDone = true;
          }
          await updateTodo(todo.id, updates);
          todo.strikeIssued = true;
          if (transitionedToDone) {
            todo.status = "done";
            if (!todo.completedAt) {
              todo.completedAt = completedTimestamp;
            }
            if (todo.type === "numbered" && todo.numbered) {
              todo.numbered = {
                ...todo.numbered,
                current: todo.numbered.target
              };
            }
            await purgeOldCompletedTodos();
          }
        } else {
          // Keep: keep on board (active + keeps deadline), mark strikeIssued to prevent duplicate strikes
          await updateTodo(todo.id, { strikeIssued: true });
          todo.strikeIssued = true;
        }
      } catch (e) {
        console.error("Failed to process missed todo:", todo.title, e);
      }
    }
  }

  return strikesAdded;
}
