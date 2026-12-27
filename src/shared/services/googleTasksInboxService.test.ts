import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const getValidAccessTokenMock = vi.fn<() => Promise<string | null>>();
const createTodoMock = vi.fn<(data: unknown) => Promise<string>>();
const getTodosMock = vi.fn<() => Promise<Array<{ id: string; title: string; future?: string | null; deadline?: string | null }>>>();
const updateTodoMock = vi.fn<(id: string, updates: unknown) => Promise<void>>();
const deleteTodoMock = vi.fn<(id: string) => Promise<void>>();
const createHabitMock = vi.fn<(data: unknown) => Promise<unknown>>();
const getHabitsMock = vi.fn<() => Promise<Array<{ id: string; title: string }>>>();
const updateHabitMock = vi.fn<(id: string, updates: unknown) => Promise<void>>();
const deleteHabitMock = vi.fn<(id: string) => Promise<void>>();

vi.mock("./googleDriveService", () => ({
  getValidAccessToken: () => getValidAccessTokenMock(),
}));

vi.mock("../../features/todos/services/todoService", () => ({
  createTodo: (data: unknown) => createTodoMock(data),
  getTodos: () => getTodosMock(),
  updateTodo: (id: string, updates: unknown) => updateTodoMock(id, updates),
  deleteTodo: (id: string) => deleteTodoMock(id),
}));

vi.mock("../../features/habits/services/habitService", () => ({
  createHabit: (data: unknown) => createHabitMock(data),
  getHabits: () => getHabitsMock(),
  updateHabit: (id: string, updates: unknown) => updateHabitMock(id, updates),
  deleteHabit: (id: string) => deleteHabitMock(id),
}));

import {
  GTASKS_STORAGE_KEYS,
  isGoogleTasksScopeMissing,
  syncGoogleTasksInbox,
} from "./googleTasksInboxService";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

describe("googleTasksInboxService", () => {
  const originalFetch = globalThis.fetch;
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    localStorage.setItem("driveLinked", "true");
    getValidAccessTokenMock.mockResolvedValue("mock-access-token");
    createTodoMock.mockResolvedValue("todo-1");
    getTodosMock.mockResolvedValue([]);
    updateTodoMock.mockResolvedValue(undefined);
    deleteTodoMock.mockResolvedValue(undefined);
    createHabitMock.mockResolvedValue({ id: "habit-1" });
    getHabitsMock.mockResolvedValue([]);
    updateHabitMock.mockResolvedValue(undefined);
    deleteHabitMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("imports [W:TODO] and [W:HABIT], ignores normal tasks, skips malformed tasks, and deletes only imported items", async () => {
    const deletedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "DELETE") {
        deletedUrls.push(url);
        return new Response(null, { status: 204 });
      }
      return new Response(
        JSON.stringify({
          items: [
            { id: "normal_1", title: "Buy groceries", notes: "milk, eggs" },
            { id: "bad_1", title: "[W:TODO] Broken JSON", notes: "{not valid" },
            {
              id: "todo_1",
              title: "[W:TODO] Renew passport",
              due: "2026-12-30T00:00:00.000Z",
              notes: "color: crimson\ndescription: Bring old passport",
            },
            {
              id: "habit_1",
              title: "[W:HABIT] Stretch",
              notes: "period: interval\nevery: 2",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const result = await syncGoogleTasksInbox({ enabled: true, force: true });

    expect(result.status).toBe("ok");
    expect(result.importedTodos).toBe(1);
    expect(result.importedHabits).toBe(1);
    expect(result.deletedCount).toBe(2);
    expect(result.skippedMalformed).toBe(1);
    expect(createTodoMock).toHaveBeenCalledTimes(1);
    expect(createHabitMock).toHaveBeenCalledTimes(1);
    expect(deletedUrls).toEqual([
      "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/todo_1",
      "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/habit_1",
    ]);
  });

  it("retries DELETE without duplicating creation when a previous delete failed transiently", async () => {
    let deleteAttempts = 0;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        deleteAttempts++;
        return new Response(null, { status: deleteAttempts === 1 ? 500 : 204 });
      }
      return new Response(
        JSON.stringify({
          items: [{ id: "retry_task_1", title: "[W:TODO] Retry me" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const first = await syncGoogleTasksInbox({ enabled: true, force: true });
    expect(first.importedTodos).toBe(1);
    expect(first.deletedCount).toBe(0);
    expect(createTodoMock).toHaveBeenCalledTimes(1);

    // Move last poll back so second run isn't throttled
    localStorage.setItem(GTASKS_STORAGE_KEYS.LAST_POLL, "0");

    const second = await syncGoogleTasksInbox({ enabled: true, force: true });
    expect(second.importedTodos).toBe(0);
    expect(second.deletedCount).toBe(1);
    expect(createTodoMock).toHaveBeenCalledTimes(1);
  });

  it("does not delete a task if local creation fails", async () => {
    createTodoMock.mockRejectedValueOnce(new Error("IndexedDB write failed"));
    const deleteSpy = vi.fn();
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        deleteSpy();
        return new Response(null, { status: 204 });
      }
      return new Response(
        JSON.stringify({
          items: [{ id: "fail_create_1", title: "[W:TODO] Keep safe" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const result = await syncGoogleTasksInbox({ enabled: true, force: true });
    expect(result.importedTodos).toBe(0);
    expect(result.deletedCount).toBe(0);
    expect(result.errors.length).toBe(1);
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("sets scope_missing flag and pauses polling on HTTP 403 insufficient scope", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: "Request had insufficient authentication scopes.",
            status: "PERMISSION_DENIED",
            details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
          },
        }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;
    globalThis.fetch = fetchMock;

    const first = await syncGoogleTasksInbox({ enabled: true, force: true });
    expect(first.status).toBe("scope_missing");
    expect(isGoogleTasksScopeMissing()).toBe(true);

    localStorage.setItem(GTASKS_STORAGE_KEYS.LAST_POLL, "0");
    const second = await syncGoogleTasksInbox({ enabled: true, force: false });
    expect(second.status).toBe("scope_missing");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("skips completely when disabled", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const res = await syncGoogleTasksInbox({ enabled: false, force: true });
    expect(res.status).toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("executes DELETE -> UPDATE -> CREATE in order and leaves unmatched commands untouched in Google Tasks", async () => {
    const callOrder: string[] = [];
    const deletedUrls: string[] = [];

    getTodosMock.mockResolvedValue([
      { id: "existing_1", title: "Play Clash of Clans", future: "2026-12-27", deadline: "2026-12-27" },
      { id: "existing_2", title: "Old Task", future: null, deadline: null },
    ]);
    deleteTodoMock.mockImplementation(async (id: string) => {
      callOrder.push(`delete:${id}`);
    });
    updateTodoMock.mockImplementation(async (id: string) => {
      callOrder.push(`update:${id}`);
    });
    createTodoMock.mockImplementation(async () => {
      callOrder.push("create:new");
      return "new_1";
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "DELETE") {
        deletedUrls.push(url);
        return new Response(null, { status: 204 });
      }
      return new Response(
        JSON.stringify({
          items: [
            // Intentionally ordered CREATE -> UPDATE -> DELETE -> UNMATCHED to verify reordering
            { id: "cmd_create", title: "[W:TODO] Old Task", notes: "color: emerald" },
            { id: "cmd_update", title: "[W:UPDATE:TODO] Play Clash of Clans", notes: "color: #FFFF00\ndeadline: 2026-12-29" },
            { id: "cmd_delete", title: "[W:DELETE:TODO] Old Task" },
            { id: "cmd_missing", title: "[W:DELETE:TODO] Does Not Exist" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const res = await syncGoogleTasksInbox({ enabled: true, force: true });

    expect(callOrder).toEqual(["delete:existing_2", "update:existing_1", "create:new"]);
    expect(res.deletedTodos).toBe(1);
    expect(res.updatedTodos).toBe(1);
    expect(res.importedTodos).toBe(1);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain("Does Not Exist");
    expect(deletedUrls).toEqual([
      "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/cmd_delete",
      "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/cmd_update",
      "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/cmd_create",
    ]);
  });

  it("treats a newer item.updated revision of the same taskId as a fresh command", async () => {
    let updatedStamp = "2026-12-27T10:00:00.000Z";
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return new Response(null, { status: 500 });
      }
      return new Response(
        JSON.stringify({
          items: [{ id: "same_id", updated: updatedStamp, title: "[W:TODO] Revised task" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    await syncGoogleTasksInbox({ enabled: true, force: true });
    expect(createTodoMock).toHaveBeenCalledTimes(1);

    localStorage.setItem(GTASKS_STORAGE_KEYS.LAST_POLL, "0");
    await syncGoogleTasksInbox({ enabled: true, force: true });
    expect(createTodoMock).toHaveBeenCalledTimes(1); // same revision deduped

    updatedStamp = "2026-12-27T10:05:00.000Z";
    localStorage.setItem(GTASKS_STORAGE_KEYS.LAST_POLL, "0");
    await syncGoogleTasksInbox({ enabled: true, force: true });
    expect(createTodoMock).toHaveBeenCalledTimes(2); // newer revision processed
  });

  it("follows nextPageToken pagination and allows force: true immediately after a prior poll", async () => {
    localStorage.setItem(GTASKS_STORAGE_KEYS.LAST_POLL, String(Date.now()));
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (url.includes("pageToken=page_2")) {
        return new Response(
          JSON.stringify({
            items: [{ id: "page2_todo", title: "[W:TODO] From page 2" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          items: [{ id: "page1_normal", title: "Normal task" }],
          nextPageToken: "page_2",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;
    globalThis.fetch = fetchMock;

    const res = await syncGoogleTasksInbox({ enabled: true, force: true });
    expect(res.status).toBe("ok");
    expect(res.importedTodos).toBe(1);
    expect(createTodoMock).toHaveBeenCalledTimes(1);
  });
});
