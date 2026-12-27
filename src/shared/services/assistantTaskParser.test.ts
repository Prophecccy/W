import { describe, expect, it } from "vitest";
import { parseAssistantTask } from "./assistantTaskParser";

describe("assistantTaskParser", () => {
  it("ignores regular tasks without a [W] prefix", () => {
    expect(parseAssistantTask({ title: "Buy milk" })).toEqual({ status: "ignored" });
    expect(parseAssistantTask({ title: "Check [W] later" })).toEqual({ status: "ignored" });
    expect(parseAssistantTask({ title: "" })).toEqual({ status: "ignored" });
  });

  it("parses a [W:TODO] task using key-value notes and Google Tasks due date", () => {
    const res = parseAssistantTask({
      title: "[W:TODO] Renew domain",
      due: "2026-12-30T00:00:00.000Z",
      notes: [
        "description: Check registrar card before expiry",
        "color: crimson",
        "start: 2026-12-28",
        "postDeadline: disappear",
      ].join("\n"),
    });

    expect(res.status).toBe("ok");
    if (res.status !== "ok" || res.command.kind !== "todo") return;
    expect(res.command.todoData.title).toBe("Renew domain");
    expect(res.command.todoData.description).toBe("Check registrar card before expiry");
    expect(res.command.todoData.color).toBe("#DC143C");
    expect(res.command.todoData.future).toBe("2026-12-28");
    expect(res.command.todoData.deadline).toBe("2026-12-30");
    expect(res.command.todoData.postDeadlineAction).toBe("disappear");
    expect(res.command.todoData.stickyPosition?.x).toBeGreaterThanOrEqual(100);
    expect(res.command.todoData.stickyPosition?.y).toBeGreaterThanOrEqual(100);
  });

  it("parses a goal todo with subtodos and random mode", () => {
    const res = parseAssistantTask({
      title: "[w] Ship release",
      notes: [
        "color: #f0a",
        "mode: random",
        "subtodos: Run tests | Bump version | Push tag",
      ].join("\n"),
    });

    expect(res.status).toBe("ok");
    if (res.status !== "ok" || res.command.kind !== "todo") return;
    expect(res.command.todoData.type).toBe("goal");
    expect(res.command.todoData.color).toBe("#FF00AA");
    expect(res.command.todoData.subtodoConfig?.mode).toBe("random");
    expect(res.command.todoData.subtodos?.map((s) => s.title)).toEqual([
      "Run tests",
      "Bump version",
      "Push tag",
    ]);
  });

  it("parses an interval metric [W:HABIT] from key-value notes", () => {
    const res = parseAssistantTask({
      title: "[W:HABIT] Full mobility routine",
      notes: [
        "period: interval",
        "every: 3",
        "start: 2026-12-28",
        "type: metric",
        "unit: minutes",
        "target: 20",
        "description: Hips and shoulders",
      ].join("\n"),
    });

    expect(res.status).toBe("ok");
    if (res.status !== "ok" || res.command.kind !== "habit") return;
    expect(res.command.habitData.period).toBe("interval");
    expect(res.command.habitData.intervalDays).toBe(3);
    expect(res.command.habitData.startDate).toBe("2026-12-28");
    expect(res.command.habitData.type).toBe("metric");
    expect(res.command.habitData.metric).toEqual({
      unit: "minutes",
      targetValue: 20,
      originalTarget: 20,
    });
    expect(res.command.habitData.description).toBe("Hips and shoulders");
  });

  it("parses a specific_days habit from fenced JSON notes", () => {
    const res = parseAssistantTask({
      title: "[W] Strength training",
      notes: "```json\n" + JSON.stringify({
        kind: "habit",
        period: "specific_days",
        days: ["mon", "wed", "fri"],
        color: "#4ADE80",
      }) + "\n```",
    });

    expect(res.status).toBe("ok");
    if (res.status !== "ok" || res.command.kind !== "habit") return;
    expect(res.command.habitData.period).toBe("specific_days");
    expect(res.command.habitData.daysOfWeek).toEqual([1, 3, 5]);
    expect(res.command.habitData.frequency).toBe(3);
    expect(res.command.habitData.color).toBe("#4ADE80");
  });

  it("supports arbitrary named colors, hex codes, and defaults to #5B8DEF", () => {
    const emerald = parseAssistantTask({ title: "[W:TODO] Learn flags", notes: "color: emerald" });
    expect(emerald.status).toBe("ok");
    if (emerald.status === "ok" && emerald.command.kind === "todo") {
      expect(emerald.command.todoData.color).toBe("#10B981");
    }

    const customHex = parseAssistantTask({ title: "[W:HABIT] Hydrate", notes: "color: #7c3aed" });
    expect(customHex.status).toBe("ok");
    if (customHex.status === "ok" && customHex.command.kind === "habit") {
      expect(customHex.command.habitData.color).toBe("#7C3AED");
    }

    const defaultColor = parseAssistantTask({ title: "[W:TODO] Plain task" });
    expect(defaultColor.status).toBe("ok");
    if (defaultColor.status === "ok" && defaultColor.command.kind === "todo") {
      expect(defaultColor.command.todoData.color).toBe("#5B8DEF");
    }
  });

  it("rejects malformed JSON, invalid dates, missing specific_days, and start > deadline", () => {
    expect(
      parseAssistantTask({ title: "[W:TODO] Broken", notes: "{ bad json" }).status
    ).toBe("error");

    expect(
      parseAssistantTask({
        title: "[W:TODO] Backwards",
        notes: "start: 2026-12-30\ndeadline: 2026-12-20",
      }).status
    ).toBe("error");

    expect(
      parseAssistantTask({
        title: "[W:HABIT] No days",
        notes: "period: specific_days",
      }).status
    ).toBe("error");
  });

  it("sanitizes dangerous HTML payloads from external titles and descriptions", () => {
    const res = parseAssistantTask({
      title: "[W:TODO] Clean <script>alert(1)</script> inbox",
      notes: "description: Hello <img src=x onerror=alert(1)> world",
    });

    expect(res.status).toBe("ok");
    if (res.status !== "ok" || res.command.kind !== "todo") return;
    expect(res.command.todoData.title).not.toContain("<script>");
    expect(res.command.todoData.description).not.toContain("onerror");
  });

  it("parses [W:UPDATE:TODO] with partial color/deadline changes and date clearing", () => {
    const res = parseAssistantTask({
      title: "[W:UPDATE:TODO] Play Clash of Clans",
      due: "2026-12-29T00:00:00.000Z",
      notes: "color: #ffff00\nstart: none",
    });

    expect(res.status).toBe("ok");
    if (res.status !== "ok" || res.command.kind !== "update_todo") return;
    expect(res.command.matchTitle).toBe("Play Clash of Clans");
    expect(res.command.updates).toEqual({
      color: "#FFFF00",
      future: null,
      deadline: "2026-12-29",
    });

    expect(
      parseAssistantTask({ title: "[W:UPDATE:TODO] Empty update" }).status
    ).toBe("error");
  });

  it("parses [W:UPDATE:HABIT] editable fields and [W:DELETE:*] commands", () => {
    const upd = parseAssistantTask({
      title: "[W:UPDATE:HABIT] Stretch",
      notes: "newTitle: Daily Stretch\ncolor: emerald\nend: 2027-01-15",
    });
    expect(upd.status).toBe("ok");
    if (upd.status === "ok" && upd.command.kind === "update_habit") {
      expect(upd.command.matchTitle).toBe("Stretch");
      expect(upd.command.updates.title).toBe("Daily Stretch");
      expect(upd.command.updates.color).toBe("#10B981");
      expect(upd.command.updates.duration).toEqual({
        type: "endpoint",
        endDate: "2027-01-15",
        completionCount: null,
      });
    }

    expect(parseAssistantTask({ title: "[W:DELETE:TODO] Play Clash of Clans" })).toEqual({
      status: "ok",
      command: { kind: "delete_todo", matchTitle: "Play Clash of Clans" },
    });

    expect(parseAssistantTask({ title: "[W:DELETE:HABIT] Stretch" })).toEqual({
      status: "ok",
      command: { kind: "delete_habit", matchTitle: "Stretch" },
    });

    expect(parseAssistantTask({ title: "[W:DELETE:TODO]" }).status).toBe("error");
  });

  it("rejects invalid colors, invalid postDeadline, out-of-range numbered targets, >50 sub-todos, and backwards habit dates", () => {
    expect(parseAssistantTask({ title: "[W:TODO] Bad color", notes: "color: bluue" }).status).toBe("error");
    expect(parseAssistantTask({ title: "[W:UPDATE:TODO] Bad color", notes: "color: #12345" }).status).toBe("error");
    expect(parseAssistantTask({ title: "[W:TODO] Bad post", notes: "postDeadline: explode" }).status).toBe("error");
    expect(parseAssistantTask({ title: "[W:TODO] Tiny target", notes: "type: numbered\ntarget: 1" }).status).toBe("error");
    expect(parseAssistantTask({ title: "[W:TODO] Huge target", notes: "type: numbered\ntarget: 1000" }).status).toBe("error");
    expect(
      parseAssistantTask({
        title: "[W:TODO] Too many steps",
        notes: "subtodos: " + Array.from({ length: 51 }, (_, i) => `s${i}`).join(" | "),
      }).status
    ).toBe("error");
    expect(
      parseAssistantTask({
        title: "[W:HABIT] Backwards dates",
        notes: "start: 2027-02-01\nend: 2027-01-01",
      }).status
    ).toBe("error");
  });

  it("omits type when updating subtodos on an existing todo", () => {
    const res = parseAssistantTask({
      title: "[W:UPDATE:TODO] Existing task",
      notes: "subtodos: Step A | Step B",
    });
    expect(res.status).toBe("ok");
    if (res.status === "ok" && res.command.kind === "update_todo") {
      expect(res.command.updates.type).toBeUndefined();
      expect(res.command.updates.subtodos?.map((s) => s.title)).toEqual(["Step A", "Step B"]);
    }
  });
});
