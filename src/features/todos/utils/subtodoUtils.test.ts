import { describe, expect, it } from "vitest";
import { SubTodo, SubTodoConfig, Todo } from "../types";
import {
  applySubTodoToggle,
  canCompleteParentTodo,
  canCompleteSubTodo,
  canUncheckSubTodo,
  getSubTodoProgress,
  resolveSubTodoConfig,
} from "./subtodoUtils";

function makeSubTodos(states: boolean[]): SubTodo[] {
  return states.map((completed, index) => ({
    id: `step-${index + 1}`,
    title: `Step ${index + 1}`,
    completed,
    completedAt: completed ? 1000 + index : null,
    order: index,
  }));
}

function makeGoalTodo(
  states: boolean[],
  config?: Partial<SubTodoConfig>
): Pick<Todo, "type" | "subtodos" | "subtodoConfig"> {
  return {
    type: "goal",
    subtodos: makeSubTodos(states),
    subtodoConfig: resolveSubTodoConfig(config),
  };
}

describe("subtodoUtils", () => {
  it("enforces sequential completion order when mode is sequential", () => {
    const subs = makeSubTodos([true, false, false]);
    const seqConfig = { mode: "sequential" as const };

    expect(canCompleteSubTodo(subs, "step-2", seqConfig)).toBe(true);
    expect(canCompleteSubTodo(subs, "step-3", seqConfig)).toBe(false);

    const lockedResult = applySubTodoToggle(
      makeGoalTodo([true, false, false], seqConfig),
      "step-3",
      5000
    );
    expect(lockedResult).toEqual({ ok: false, reason: "sequential_locked" });
  });

  it("allows completing any step in any order when mode is random", () => {
    const subs = makeSubTodos([false, false, false]);
    const randomConfig = { mode: "random" as const };

    expect(canCompleteSubTodo(subs, "step-3", randomConfig)).toBe(true);

    const res = applySubTodoToggle(
      makeGoalTodo([false, false, false], randomConfig),
      "step-3",
      5000
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.subtodos[2].completed).toBe(true);
      expect(res.subtodos[0].completed).toBe(false);
      expect(res.shouldCompleteParent).toBe(false);
    }
  });

  it("auto-completes parent on final sub-todo when autoCompleteParent is true", () => {
    const res = applySubTodoToggle(
      makeGoalTodo([true, true, false], {
        mode: "sequential",
        autoCompleteParent: true,
      }),
      "step-3",
      9000
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.shouldCompleteParent).toBe(true);
      expect(getSubTodoProgress(res.subtodos).allCompleted).toBe(true);
    }
  });

  it("does not auto-complete parent when autoCompleteParent is false", () => {
    const res = applySubTodoToggle(
      makeGoalTodo([true, true, false], {
        mode: "random",
        autoCompleteParent: false,
      }),
      "step-3",
      9000
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.shouldCompleteParent).toBe(false);
      expect(getSubTodoProgress(res.subtodos).allCompleted).toBe(true);
    }
  });

  it("cascade-unchecks subsequent steps in sequential cascade mode", () => {
    const res = applySubTodoToggle(
      makeGoalTodo([true, true, true], {
        mode: "sequential",
        sequentialUncheckMode: "cascade",
      }),
      "step-1",
      9000
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.toggledTo).toBe(false);
      expect(res.cascadeUncheckedCount).toBe(2);
      expect(res.subtodos.map((s) => s.completed)).toEqual([false, false, false]);
    }
  });

  it("blocks unchecking earlier steps while later steps are completed in strict sequential mode", () => {
    const subs = makeSubTodos([true, true, false]);
    const strictConfig = {
      mode: "sequential" as const,
      sequentialUncheckMode: "strict" as const,
    };

    expect(canUncheckSubTodo(subs, "step-1", strictConfig)).toBe(false);
    expect(canUncheckSubTodo(subs, "step-2", strictConfig)).toBe(true);

    const blocked = applySubTodoToggle(
      makeGoalTodo([true, true, false], strictConfig),
      "step-1"
    );
    expect(blocked).toEqual({ ok: false, reason: "strict_uncheck_locked" });
  });

  it("gates parent completion based on allowEarlyParentCompletion", () => {
    expect(
      canCompleteParentTodo(
        makeGoalTodo([true, false], { allowEarlyParentCompletion: false })
      )
    ).toBe(false);

    expect(
      canCompleteParentTodo(
        makeGoalTodo([true, true], { allowEarlyParentCompletion: false })
      )
    ).toBe(true);

    expect(
      canCompleteParentTodo(
        makeGoalTodo([false, false], { allowEarlyParentCompletion: true })
      )
    ).toBe(true);
  });

  it("stamps updatedAt and reports exact changedStepIds for per-step undo and LWW merge", () => {
    const checkRes = applySubTodoToggle(
      makeGoalTodo([false, false, false], { mode: "random" }),
      "step-2",
      7777
    );
    expect(checkRes.ok).toBe(true);
    if (checkRes.ok) {
      expect(checkRes.changedStepIds).toEqual(["step-2"]);
      expect(checkRes.prevCompleted).toBe(false);
      expect(checkRes.prevCompletedAtStep).toBeNull();
      expect(checkRes.subtodos[1].updatedAt).toBe(7777);
      expect(checkRes.subtodos[0].updatedAt).toBeUndefined();
    }

    const cascadeRes = applySubTodoToggle(
      makeGoalTodo([true, true, true], {
        mode: "sequential",
        sequentialUncheckMode: "cascade",
      }),
      "step-1",
      8888
    );
    expect(cascadeRes.ok).toBe(true);
    if (cascadeRes.ok) {
      expect(cascadeRes.changedStepIds).toEqual(["step-1", "step-2", "step-3"]);
      expect(cascadeRes.prevCompleted).toBe(true);
      expect(cascadeRes.prevCompletedAtStep).toBe(1000);
      expect(cascadeRes.subtodos.every((s) => s.updatedAt === 8888)).toBe(true);
    }
  });
});
