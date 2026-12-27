import { describe, expect, it } from "vitest";
import { mergeCollection } from "./localDb";

describe("mergeCollection per-subtodo LWW", () => {
  it("merges concurrent completion toggles on different sub-todos without losing either", () => {
    const local = {
      "goal-1": {
        id: "goal-1",
        type: "goal",
        status: "active",
        updatedAt: 1000,
        subtodoConfig: { mode: "random", autoCompleteParent: false },
        subtodos: [
          { id: "s1", title: "Step 1", completed: true, completedAt: 1000, updatedAt: 1000, order: 0 },
          { id: "s2", title: "Step 2", completed: false, completedAt: null, updatedAt: 100, order: 1 },
        ],
      },
    };
    const remote = {
      "goal-1": {
        id: "goal-1",
        type: "goal",
        status: "active",
        updatedAt: 1200,
        subtodoConfig: { mode: "random", autoCompleteParent: false },
        subtodos: [
          { id: "s1", title: "Step 1", completed: false, completedAt: null, updatedAt: 100, order: 0 },
          { id: "s2", title: "Step 2", completed: true, completedAt: 1200, updatedAt: 1200, order: 1 },
        ],
      },
    };

    const merged = mergeCollection(local, remote);
    expect(merged["goal-1"].subtodos.map((s: any) => s.completed)).toEqual([true, true]);
    expect(merged["goal-1"].status).toBe("active");
    expect(merged["goal-1"].updatedAt).toBe(1200);
  });

  it("auto-completes an active goal when merged toggles finish all steps and autoCompleteParent is enabled", () => {
    const local = {
      "goal-2": {
        id: "goal-2",
        type: "goal",
        status: "active",
        updatedAt: 2000,
        subtodoConfig: { mode: "random", autoCompleteParent: true },
        subtodos: [
          { id: "s1", title: "A", completed: true, completedAt: 2000, updatedAt: 2000, order: 0 },
          { id: "s2", title: "B", completed: false, completedAt: null, order: 1 },
        ],
      },
    };
    const remote = {
      "goal-2": {
        id: "goal-2",
        type: "goal",
        status: "active",
        updatedAt: 2500,
        subtodoConfig: { mode: "random", autoCompleteParent: true },
        subtodos: [
          { id: "s1", title: "A", completed: false, completedAt: null, order: 0 },
          { id: "s2", title: "B", completed: true, completedAt: 2500, updatedAt: 2500, order: 1 },
        ],
      },
    };

    const merged = mergeCollection(local, remote);
    expect(merged["goal-2"].subtodos.every((s: any) => s.completed)).toBe(true);
    expect(merged["goal-2"].status).toBe("done");
    expect(merged["goal-2"].completedAt).toBe(2500);
  });

  it("does not resurrect a sub-todo deleted on the newer document", () => {
    const local = {
      "goal-3": {
        id: "goal-3",
        type: "goal",
        status: "active",
        updatedAt: 1000,
        subtodos: [
          { id: "s1", title: "Keep", completed: true, completedAt: 1000, updatedAt: 1000, order: 0 },
          { id: "s2", title: "Deleted", completed: true, completedAt: 900, updatedAt: 900, order: 1 },
        ],
      },
    };
    const remote = {
      "goal-3": {
        id: "goal-3",
        type: "goal",
        status: "active",
        updatedAt: 2000,
        subtodos: [
          { id: "s1", title: "Keep (Renamed)", completed: false, completedAt: null, updatedAt: 500, order: 0 },
        ],
      },
    };

    const merged = mergeCollection(local, remote);
    expect(merged["goal-3"].subtodos).toHaveLength(1);
    expect(merged["goal-3"].subtodos[0].title).toBe("Keep (Renamed)");
    expect(merged["goal-3"].subtodos[0].completed).toBe(true);
  });

  it("allows a newer cascade uncheck to win over an older checked state", () => {
    const local = {
      "goal-4": {
        id: "goal-4",
        type: "goal",
        status: "active",
        updatedAt: 1500,
        subtodos: [
          { id: "s1", title: "Step 1", completed: false, completedAt: null, updatedAt: 1500, order: 0 },
          { id: "s2", title: "Step 2", completed: false, completedAt: null, updatedAt: 1500, order: 1 },
        ],
      },
    };
    const remote = {
      "goal-4": {
        id: "goal-4",
        type: "goal",
        status: "active",
        updatedAt: 1800,
        subtodos: [
          { id: "s1", title: "Step 1", completed: true, completedAt: 1000, updatedAt: 1000, order: 0 },
          { id: "s2", title: "Step 2", completed: true, completedAt: 1100, updatedAt: 1100, order: 1 },
        ],
      },
    };

    const merged = mergeCollection(local, remote);
    expect(merged["goal-4"].subtodos.map((s: any) => s.completed)).toEqual([false, false]);
  });
});
