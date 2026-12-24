import { describe, expect, it } from "vitest";
import { TimeBlock } from "../types";
import {
  computeEmptyVoidsAndFreeTime,
  findActiveBlockIndex,
  findOverlappingBlock,
  formatClockLabel,
  formatDuration,
  formatMinutes,
  getActiveStreetNpcs,
  getBlockDurationMinutes,
  getTimeOfDayTheme,
  getWakingWindow,
  mergeFloorIntoDayBlocks,
  resolveBlockEndMin,
  swapFloorOrder,
} from "./timetableUtils";

const SAMPLE_BLOCKS: TimeBlock[] = [
  { id: "b1", title: "Morning Walk", startMin: 420, endMin: 465, note: "", color: "#4ADE80" },
  { id: "b2", title: "Deep Work", startMin: 540, endMin: 690, note: "", color: "#5B8DEF" },
  { id: "b3", title: "Lunch", startMin: 720, endMin: 780, note: "", color: "#F59E0B" },
];

describe("timetableUtils", () => {
  it("formats minutes and durations accurately", () => {
    expect(formatMinutes(840)).toBe("14:00");
    expect(formatDuration(45)).toBe("45m");
    expect(formatDuration(150)).toBe("2h 30m");
  });

  it("finds active or next upcoming block for a given time", () => {
    expect(findActiveBlockIndex(SAMPLE_BLOCKS, 560)).toBe(1); // inside Deep Work
    expect(findActiveBlockIndex(SAMPLE_BLOCKS, 480)).toBe(1); // gap before Deep Work
    expect(findActiveBlockIndex(SAMPLE_BLOCKS, 1200)).toBe(2); // after last block
  });

  it("swaps two adjacent floors while preserving durations and gap", () => {
    const swapped = swapFloorOrder(SAMPLE_BLOCKS, 0, 1);
    expect(swapped.map((b) => b.id)).toEqual(["b2", "b1", "b3"]);
    expect(swapped[0].startMin).toBe(420);
    expect(swapped[0].endMin).toBe(570); // 150m preserved
    expect(swapped[1].startMin).toBe(645); // 75m gap preserved
    expect(swapped[1].endMin).toBe(690); // 45m preserved
  });

  it("returns distinct morning, afternoon, evening, and night themes", () => {
    expect(getTimeOfDayTheme(480).phase).toBe("morning");
    expect(getTimeOfDayTheme(840).phase).toBe("afternoon");
    expect(getTimeOfDayTheme(1110).phase).toBe("evening");
    expect(getTimeOfDayTheme(1350).phase).toBe("night");
    expect(getTimeOfDayTheme(1350).starsOpacity).toBeGreaterThan(0.5);
  });

  it("schedules different named citizens & props by time of day", () => {
    const morning = getActiveStreetNpcs(420);
    const afternoon = getActiveStreetNpcs(840);
    const evening = getActiveStreetNpcs(1110);
    const night = getActiveStreetNpcs(1350);

    expect(morning.some((n) => n.shape === "jogger" && n.citizenName === "MARCUS")).toBe(true);
    expect(afternoon.some((n) => n.shape === "duo")).toBe(true);
    expect(evening.some((n) => n.shape === "dogwalker")).toBe(true);
    expect(night.some((n) => n.shape === "coat")).toBe(true);
    expect(night.length).toBeLessThan(afternoon.length);
  });

  it("merges a single floor non-destructively into another day's schedule", () => {
    const merged = mergeFloorIntoDayBlocks(
      SAMPLE_BLOCKS,
      { title: "Hecking Time", startMin: 780, endMin: 870, note: "TryHackMe", color: "#E8736C" },
      "blk_wed_new"
    );
    expect(merged).toHaveLength(4);
    expect(merged.map((b) => b.title)).toEqual(["Morning Walk", "Deep Work", "Lunch", "Hecking Time"]);

    const updatedSameSlot = mergeFloorIntoDayBlocks(
      merged,
      { title: "hecking time", startMin: 780, endMin: 870, note: "Updated note", color: "#4ADE80" },
      "blk_ignored"
    );
    expect(updatedSameSlot).toHaveLength(4);
    expect(updatedSameSlot[3].id).toBe("blk_wed_new");
    expect(updatedSameSlot[3].note).toBe("Updated note");
  });

  it("handles custom overnight wake/bed windows, free time calculation, and overlap checks", () => {
    const win = getWakingWindow("10:00", "01:00");
    expect(win.wakeMin).toBe(600);
    expect(win.bedRelMin).toBe(1500); // 01:00 next morning
    expect(win.totalSpanMin).toBe(900); // 15h
    expect(formatClockLabel(1440)).toBe("00:00");
    expect(formatClockLabel(1500)).toBe("01:00");

    const dayBlocks: TimeBlock[] = [
      { id: "a", title: "Hecking Time", startMin: 780, endMin: 870, note: "", color: "#E8736C" }, // 13:00-14:30 (90m)
      { id: "b", title: "Late Reading", startMin: 15, endMin: 45, note: "", color: "#5B8DEF" }, // 00:15-00:45 (30m)
    ];

    const { voids, freeMinutes } = computeEmptyVoidsAndFreeTime(dayBlocks, win.wakeMin, win.bedRelMin);
    expect(freeMinutes).toBe(900 - 120); // 13h free
    expect(voids).toEqual([
      { relStart: 600, relEnd: 780 },
      { relStart: 870, relEnd: 1455 },
      { relStart: 1485, relEnd: 1500 },
    ]);

    expect(findOverlappingBlock(dayBlocks, 800, 900)?.id).toBe("a");
    expect(findOverlappingBlock(dayBlocks, 870, 930)).toBeNull(); // boundary-touching is free
  });

  it("handles overnight wake sorting, wrapping durations, swapping, and overlaps", () => {
    const overnight: TimeBlock[] = [
      { id: "late", title: "Midnight Lab", startMin: 1410, endMin: 30, note: "", color: "#5B8DEF" }, // 23:30-00:30 (60m)
      { id: "after", title: "Wind Down", startMin: 30, endMin: 60, note: "", color: "#4ADE80" }, // 00:30-01:00 (30m)
      { id: "day", title: "Focus", startMin: 780, endMin: 840, note: "", color: "#F59E0B" }, // 13:00-14:00 (60m)
    ];

    expect(getBlockDurationMinutes(overnight[0])).toBe(60);
    expect(getBlockDurationMinutes(overnight[1])).toBe(30);
    expect(resolveBlockEndMin(1410, 30, 600, 1500)).toEqual({ endMin: 30, isValid: true });
    expect(resolveBlockEndMin(840, 780, 600, 1500).isValid).toBe(false);

    // wakeMin = 10:00 (600) sorts [day, late, after]
    expect(findActiveBlockIndex(overnight, 1320, 600)).toBe(1); // 22:00 -> upcoming Midnight Lab
    expect(findActiveBlockIndex(overnight, 15, 600)).toBe(1); // 00:15 -> inside Midnight Lab
    expect(findActiveBlockIndex(overnight, 45, 600)).toBe(2); // 00:45 -> inside Wind Down

    // Swap late (idx 1) and after (idx 2) across midnight
    const swapped = swapFloorOrder(overnight, 1, 2, 600);
    expect(swapped.map((b) => b.id)).toEqual(["day", "after", "late"]);
    expect(swapped[1].startMin).toBe(1410);
    expect(swapped[1].endMin).toBe(1440); // 30m preserved ending at 24:00
    expect(swapped[2].startMin).toBe(0);
    expect(swapped[2].endMin).toBe(60); // 60m preserved 00:00-01:00

    // Overlap check across midnight wrap
    expect(findOverlappingBlock(overnight, 15, 45)?.id).toBe("late");
    expect(findOverlappingBlock(overnight, 1380, 1410)).toBeNull();
  });
});
