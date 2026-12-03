import { describe, it, expect, beforeEach, vi } from "vitest";
import { withTimeout } from "./tauri";

describe("tauri utilities - withTimeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("resolves immediately when the inner promise resolves before timeout", async () => {
    const result = await withTimeout(Promise.resolve("ok"), 1000, "fast-op");
    expect(result).toBe("ok");
  });

  it("propagates inner promise rejection before timeout", async () => {
    await expect(
      withTimeout(Promise.reject(new Error("boom")), 1000, "failing-op")
    ).rejects.toThrow("boom");
  });

  it("rejects with a labeled Timeout error when the inner promise stalls", async () => {
    const stalled = new Promise<string>(() => {});
    const pending = withTimeout(stalled, 2500, "secure_store_get");
    const assertion = expect(pending).rejects.toThrow(
      "[Timeout] secure_store_get exceeded 2500ms"
    );
    await vi.advanceTimersByTimeAsync(2500);
    await assertion;
    vi.useRealTimers();
  });
});
