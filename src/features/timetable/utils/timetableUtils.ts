import {
  StreetNpcSpec,
  TimeBlock,
  TimeOfDayTheme,
} from "../types";

export function formatMinutes(totalMin: number): string {
  const rounded = Math.round(totalMin);
  if (rounded === 1440) return "24:00";
  const wrapped = ((rounded % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function formatClockLabel(relMin: number): string {
  const wrapped = ((Math.round(relMin) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function parseTimeToMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return Math.max(0, Math.min(1440, h * 60 + m));
}

export function formatDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe < 60) return `${safe}m`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function getSortedBlocks(blocks: TimeBlock[]): TimeBlock[] {
  return [...blocks].sort((a, b) => a.startMin - b.startMin);
}

export function getBlockDurationMinutes(
  block: Pick<TimeBlock, "startMin" | "endMin">
): number {
  const s = block.startMin;
  const e = block.endMin;
  if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
  if (e === 1440 && s >= 0 && s < 1440) return 1440 - s;
  if (e > s) return e - s;
  if (e < s && e >= 0 && e < 1440 && s >= 0 && s < 1440) {
    return e + 1440 - s;
  }
  return 0;
}

export function isMinuteInBlock(
  block: Pick<TimeBlock, "startMin" | "endMin">,
  wallMinutes: number
): boolean {
  const m = ((Math.round(wallMinutes) % 1440) + 1440) % 1440;
  if (block.endMin === 1440) return m >= block.startMin;
  if (block.endMin > block.startMin) return m >= block.startMin && m < block.endMin;
  if (block.endMin < block.startMin) return m >= block.startMin || m < block.endMin;
  return false;
}

function toWallIntervals(startMin: number, endMin: number): Array<[number, number]> {
  const s = Math.max(0, Math.min(1440, startMin));
  const e = endMin === 1440 ? 1440 : Math.max(0, Math.min(1440, endMin));
  if (e > s) return [[s, e]];
  if (e < s) {
    const out: Array<[number, number]> = [[s, 1440]];
    if (e > 0) out.push([0, e]);
    return out;
  }
  return [];
}

/**
 * Resolves a user-entered END time relative to START and wakeMin.
 * Supports overnight ranges (e.g. 23:30 -> 00:30) when valid within the waking window.
 */
export function resolveBlockEndMin(
  startMin: number,
  parsedEndMin: number,
  wakeMin = 0,
  bedRelMin = 1440
): { endMin: number; isValid: boolean } {
  if (parsedEndMin === 0 && startMin > 0) {
    return { endMin: 1440, isValid: 1440 - startMin >= 15 };
  }
  if (parsedEndMin > startMin) {
    return { endMin: parsedEndMin, isValid: parsedEndMin - startMin >= 15 };
  }
  if (parsedEndMin < startMin && parsedEndMin > 0 && bedRelMin > 1440) {
    const relStart = toBuildingRelMin(startMin, wakeMin);
    const relEnd = toBuildingRelMin(parsedEndMin, wakeMin);
    if (relEnd > relStart && relEnd <= bedRelMin) {
      return { endMin: parsedEndMin, isValid: relEnd - relStart >= 15 };
    }
  }
  return { endMin: parsedEndMin, isValid: false };
}

export function findActiveBlockIndex(
  blocks: TimeBlock[],
  minutes: number,
  wakeMin = 0
): number {
  const sorted = getSortedBlocksForWake(blocks, wakeMin);
  if (sorted.length === 0) return 0;
  const relNow = toBuildingRelMin(((minutes % 1440) + 1440) % 1440, wakeMin);
  const activeIdx = sorted.findIndex((b) => {
    const relStart = toBuildingRelMin(b.startMin, wakeMin);
    const dur = getBlockDurationMinutes(b);
    const relEnd = relStart + dur;
    return relNow >= relStart && relNow < relEnd;
  });
  if (activeIdx !== -1) return activeIdx;
  const nextIdx = sorted.findIndex(
    (b) => toBuildingRelMin(b.startMin, wakeMin) >= relNow
  );
  return nextIdx !== -1 ? nextIdx : sorted.length - 1;
}

/**
 * Swaps two adjacent floors in wake-window chronological order while preserving each floor's duration.
 */
export function swapFloorOrder(
  blocks: TimeBlock[],
  fromIndex: number,
  toIndex: number,
  wakeMin = 0
): TimeBlock[] {
  const sorted = getSortedBlocksForWake(blocks, wakeMin);
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= sorted.length ||
    toIndex >= sorted.length ||
    fromIndex === toIndex
  ) {
    return sorted;
  }

  const lowIdx = Math.min(fromIndex, toIndex);
  const highIdx = Math.max(fromIndex, toIndex);
  const lower = { ...sorted[lowIdx] };
  const upper = { ...sorted[highIdx] };

  const lowerRelStart = toBuildingRelMin(lower.startMin, wakeMin);
  const upperRelStart = toBuildingRelMin(upper.startMin, wakeMin);
  const lowerDur = Math.max(15, getBlockDurationMinutes(lower));
  const upperDur = Math.max(15, getBlockDurationMinutes(upper));
  const gapBetween = Math.max(0, upperRelStart - (lowerRelStart + lowerDur));

  const toWallStart = (rel: number) => ((rel % 1440) + 1440) % 1440;
  const toWallEnd = (relStart: number, relEnd: number) => {
    const wallStart = toWallStart(relStart);
    const dur = relEnd - relStart;
    if (relEnd === 1440 && wallStart > 0 && wallStart + dur === 1440) return 1440;
    return ((relEnd % 1440) + 1440) % 1440 || 1440;
  };

  // Put upper into the lower slot, and lower into the upper slot
  const newUpperRelStart = lowerRelStart;
  const newUpperRelEnd = newUpperRelStart + upperDur;
  const newLowerRelStart = newUpperRelEnd + gapBetween;
  const newLowerRelEnd = newLowerRelStart + lowerDur;

  upper.startMin = toWallStart(newUpperRelStart);
  upper.endMin = toWallEnd(newUpperRelStart, newUpperRelEnd);
  lower.startMin = toWallStart(newLowerRelStart);
  lower.endMin = toWallEnd(newLowerRelStart, newLowerRelEnd);

  return getSortedBlocksForWake(
    sorted.map((b, idx) => {
      if (idx === lowIdx) return upper;
      if (idx === highIdx) return lower;
      return b;
    }),
    wakeMin
  );
}

/**
 * Evaluates sky & atmosphere theme based on time of day (in minutes 0..1440).
 */
export function getTimeOfDayTheme(minutes: number): TimeOfDayTheme {
  const m = ((minutes % 1440) + 1440) % 1440;

  // Morning (06:00 - 11:59): Crisp bright morning sky
  if (m >= 360 && m < 720) {
    return {
      phase: "morning",
      label: "MORNING",
      skyGradient:
        "linear-gradient(180deg, #1b365d 0%, #2d5584 48%, #476f95 100%)",
      horizonGlow:
        "linear-gradient(to top, rgba(251, 191, 36, 0.16), rgba(91, 141, 239, 0.12) 48%, transparent)",
      starsOpacity: 0.08,
      ambientOverlay: "rgba(186, 230, 253, 0.05)",
      streetLampOpacity: 0.25,
    };
  }

  // Afternoon (12:00 - 16:59): Even brighter clear daylight
  if (m >= 720 && m < 1020) {
    return {
      phase: "afternoon",
      label: "AFTERNOON",
      skyGradient:
        "linear-gradient(180deg, #214a7a 0%, #376ca0 52%, #598bb8 100%)",
      horizonGlow:
        "linear-gradient(to top, rgba(147, 197, 253, 0.22), rgba(91, 141, 239, 0.12) 52%, transparent)",
      starsOpacity: 0,
      ambientOverlay: "rgba(224, 242, 254, 0.07)",
      streetLampOpacity: 0.15,
    };
  }

  // Evening (17:00 - 19:59): Dimmer twilight with warm orange/amber tint
  if (m >= 1020 && m < 1200) {
    return {
      phase: "evening",
      label: "EVENING",
      skyGradient:
        "linear-gradient(180deg, #141224 0%, #2b1d2e 48%, #5e2c24 85%, #8a4224 100%)",
      horizonGlow:
        "linear-gradient(to top, rgba(249, 115, 22, 0.34), rgba(245, 158, 11, 0.14) 48%, transparent)",
      starsOpacity: 0.35,
      ambientOverlay: "rgba(251, 146, 60, 0.08)",
      streetLampOpacity: 0.85,
    };
  }

  // Night (20:00 - 05:59): Dark obsidian sky with stars
  return {
    phase: "night",
    label: "NIGHT",
    skyGradient:
      "linear-gradient(180deg, #05060a 0%, #090c14 55%, #0e1320 100%)",
    horizonGlow:
      "linear-gradient(to top, rgba(8, 11, 18, 0.92), rgba(91, 141, 239, 0.09) 45%, transparent)",
    starsOpacity: 0.85,
    ambientOverlay: "rgba(10, 14, 24, 0.2)",
    streetLampOpacity: 1,
  };
}

/**
 * Returns rich RDR2 / GTA-style named citizen NPCs scheduled by time of day.
 * Each citizen transitions routines, outfits/props, and street behaviors across the day.
 */
export function getActiveStreetNpcs(minutes: number): StreetNpcSpec[] {
  const m = ((minutes % 1440) + 1440) % 1440;

  // Early Morning (05:30 - 08:59): Runners, dog walkers, early commuters, coffee runs
  if (m >= 330 && m < 540) {
    return [
      { id: "marcus_am", citizenName: "MARCUS", routineLabel: "MORNING RUN", shape: "jogger", startX: 220, speed: 0.92, dir: 1, bias: "hurry", scale: 1.02 },
      { id: "elena_am", citizenName: "ELENA", routineLabel: "HEADING TO WORK", shape: "backpack", startX: 680, speed: 0.62, dir: 1, bias: "lobby_visit", scale: 0.96 },
      { id: "arthur_am", citizenName: "ARTHUR", routineLabel: "WALKING DOG", shape: "dogwalker", startX: 1740, speed: 0.44, dir: -1, bias: "lamp_pause", scale: 1.0 },
      { id: "maya_am", citizenName: "MAYA", routineLabel: "MORNING COFFEE", shape: "coffee", startX: 1180, speed: 0.5, dir: -1, bias: "window_shop", scale: 0.95 },
      { id: "kenji_am", citizenName: "KENJI", routineLabel: "OPENING SHOP", shape: "commuter", startX: 2150, speed: 0.56, dir: -1, bias: "window_shop", scale: 0.98 },
      { id: "sora_am", citizenName: "SORA", routineLabel: "MORNING CLASS", shape: "hoodie", startX: 420, speed: 0.64, dir: 1, bias: "stroll", scale: 0.94 },
    ];
  }

  // Late Morning & Afternoon (09:00 - 16:59): Shoppers, freelancers, guitarists, lunch crowds
  if (m >= 540 && m < 1020) {
    return [
      { id: "marcus_day", citizenName: "MARCUS", routineLabel: "COFFEE BREAK", shape: "coffee", startX: 340, speed: 0.48, dir: 1, bias: "window_shop", scale: 1.02 },
      { id: "elena_day", citizenName: "ELENA", routineLabel: "CHECKING MESSAGES", shape: "phone", startX: 1420, speed: 0.42, dir: -1, bias: "lobby_visit", scale: 0.96 },
      { id: "arthur_maya_day", citizenName: "ARTHUR & MAYA", routineLabel: "AFTERNOON STROLL", shape: "duo", startX: 880, speed: 0.36, dir: 1, bias: "window_shop", scale: 1.0 },
      { id: "kenji_day", citizenName: "KENJI", routineLabel: "GIG PREP", shape: "guitar", startX: 1960, speed: 0.46, dir: -1, bias: "stroll", scale: 0.98 },
      { id: "sora_day", citizenName: "SORA", routineLabel: "BROWSING SHOPS", shape: "backpack", startX: 1620, speed: 0.54, dir: -1, bias: "window_shop", scale: 0.94 },
      { id: "claire_day", citizenName: "CLAIRE", routineLabel: "GROCERY ERRAND", shape: "groceries", startX: 560, speed: 0.4, dir: 1, bias: "stroll", scale: 0.97 },
      { id: "dev_day", citizenName: "DEVON", routineLabel: "CLIENT CALL", shape: "commuter", startX: 2320, speed: 0.6, dir: -1, bias: "hurry", scale: 1.01 },
    ];
  }

  // Evening (17:00 - 20:59): Rush home, dog walk, dinner duos, rain/evening umbrella, groceries
  if (m >= 1020 && m < 1260) {
    return [
      { id: "marcus_eve", citizenName: "MARCUS", routineLabel: "EVENING DOG WALK", shape: "dogwalker", startX: 380, speed: 0.45, dir: 1, bias: "lamp_pause", scale: 1.02 },
      { id: "arthur_maya_eve", citizenName: "ARTHUR & MAYA", routineLabel: "DINNER OUT", shape: "duo", startX: 1580, speed: 0.34, dir: -1, bias: "window_shop", scale: 1.0 },
      { id: "elena_eve", citizenName: "ELENA", routineLabel: "HEADING HOME", shape: "coat", startX: 1220, speed: 0.52, dir: -1, bias: "lobby_visit", scale: 0.96 },
      { id: "claire_eve", citizenName: "CLAIRE", routineLabel: "CARRYING DINNER", shape: "groceries", startX: 740, speed: 0.41, dir: 1, bias: "window_shop", scale: 0.97 },
      { id: "sora_eve", citizenName: "SORA", routineLabel: "TEXTING FRIENDS", shape: "phone", startX: 2040, speed: 0.44, dir: -1, bias: "lamp_pause", scale: 0.94 },
      { id: "noah_eve", citizenName: "NOAH", routineLabel: "EVENING WALK", shape: "umbrella", startX: 140, speed: 0.46, dir: 1, bias: "stroll", scale: 1.0 },
      { id: "kenji_eve", citizenName: "KENJI", routineLabel: "SOUNDCHECK", shape: "guitar", startX: 2380, speed: 0.5, dir: -1, bias: "window_shop", scale: 0.98 },
    ];
  }

  // Late Night (21:00 - 05:29): Quiet night owls, lone coat walkers, late shift, night phone glow
  return [
    { id: "elena_night", citizenName: "ELENA", routineLabel: "LATE NIGHT WALK", shape: "coat", startX: 460, speed: 0.35, dir: 1, bias: "lamp_pause", scale: 0.96 },
    { id: "kenji_night", citizenName: "KENJI", routineLabel: "AFTER GIG HOME", shape: "guitar", startX: 1920, speed: 0.38, dir: -1, bias: "stroll", scale: 0.98 },
    { id: "sora_night", citizenName: "SORA", routineLabel: "MIDNIGHT SNACK RUN", shape: "hoodie", startX: 1080, speed: 0.44, dir: 1, bias: "window_shop", scale: 0.94 },
    { id: "noah_night", citizenName: "NOAH", routineLabel: "NIGHT SHIFT", shape: "phone", startX: 2290, speed: 0.4, dir: -1, bias: "stroll", scale: 1.0 },
  ];
}

export function getWakingWindow(
  wakeUpTime = "07:00",
  bedTime = "23:00"
): { wakeMin: number; bedRelMin: number; totalSpanMin: number } {
  const wakeMin = parseTimeToMinutes(wakeUpTime || "07:00") % 1440;
  const bedRaw = parseTimeToMinutes(bedTime || "23:00") % 1440;
  const bedRelMin = bedRaw <= wakeMin ? bedRaw + 1440 : bedRaw;
  return {
    wakeMin,
    bedRelMin,
    totalSpanMin: Math.max(60, bedRelMin - wakeMin),
  };
}

export function toBuildingRelMin(wallMin: number, wakeMin: number): number {
  return wallMin < wakeMin ? wallMin + 1440 : wallMin;
}

export function getSortedBlocksForWake(blocks: TimeBlock[], wakeMin: number): TimeBlock[] {
  return [...blocks].sort(
    (a, b) => toBuildingRelMin(a.startMin, wakeMin) - toBuildingRelMin(b.startMin, wakeMin)
  );
}

export function findOverlappingBlock(
  blocks: TimeBlock[],
  startMin: number,
  endMin: number,
  excludeBlockId?: string
): TimeBlock | null {
  const candidateIntervals = toWallIntervals(startMin, endMin);
  if (candidateIntervals.length === 0) return null;

  for (const b of blocks) {
    if (excludeBlockId && b.id === excludeBlockId) continue;
    const blockIntervals = toWallIntervals(b.startMin, b.endMin);
    for (const [cs, ce] of candidateIntervals) {
      for (const [bs, be] of blockIntervals) {
        if (bs < ce && be > cs) {
          return b;
        }
      }
    }
  }
  return null;
}

export function computeEmptyVoidsAndFreeTime(
  blocks: TimeBlock[],
  wakeMin: number,
  bedRelMin: number
): {
  voids: Array<{ relStart: number; relEnd: number }>;
  freeMinutes: number;
} {
  const spans = blocks
    .map((b) => {
      const s = toBuildingRelMin(b.startMin, wakeMin);
      const e = s + getBlockDurationMinutes(b);
      return {
        relStart: Math.max(wakeMin, Math.min(bedRelMin, s)),
        relEnd: Math.max(wakeMin, Math.min(bedRelMin, e)),
      };
    })
    .filter((s) => s.relEnd > s.relStart)
    .sort((a, b) => a.relStart - b.relStart);

  const voids: Array<{ relStart: number; relEnd: number }> = [];
  let cursor = wakeMin;
  let scheduled = 0;

  for (const sp of spans) {
    if (sp.relStart > cursor) {
      voids.push({ relStart: cursor, relEnd: sp.relStart });
    }
    if (sp.relEnd > cursor) {
      scheduled += sp.relEnd - Math.max(cursor, sp.relStart);
      cursor = sp.relEnd;
    }
  }
  if (cursor < bedRelMin) {
    voids.push({ relStart: cursor, relEnd: bedRelMin });
  }

  return {
    voids,
    freeMinutes: Math.max(0, (bedRelMin - wakeMin) - scheduled),
  };
}

/**
 * Non-destructively merges a single floor into an existing day's schedule.
 * Updates an existing matching slot (same startMin, endMin, and title) or appends a new floor.
 */
export function mergeFloorIntoDayBlocks(
  existingBlocks: TimeBlock[],
  floor: Omit<TimeBlock, "id">,
  newId: string
): TimeBlock[] {
  const normTitle = floor.title.trim().toLowerCase();
  const matchIdx = existingBlocks.findIndex(
    (b) =>
      b.startMin === floor.startMin &&
      b.endMin === floor.endMin &&
      b.title.trim().toLowerCase() === normTitle
  );

  if (matchIdx !== -1) {
    return getSortedBlocks(
      existingBlocks.map((b, idx) => (idx === matchIdx ? { ...b, ...floor } : b))
    );
  }

  return getSortedBlocks([...existingBlocks, { id: newId, ...floor }]);
}
