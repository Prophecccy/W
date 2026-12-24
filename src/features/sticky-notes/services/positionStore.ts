// ─── Types ──────────────────────────────────────────────────────

export interface StickyPlacement {
  x: number;
  y: number;
  monitorName?: string;
  monitorIndex?: number;
  relativeX?: number; // offset from top-left of the monitor where it was placed
  relativeY?: number;
  totalMonitorsWhenSaved?: number;
}

export interface PositionMap {
  [todoId: string]: { x: number; y: number };
}

export interface PlacementMap {
  [todoId: string]: StickyPlacement;
}

const STORAGE_KEY_POS = "w_sticky_positions";
const STORAGE_KEY_PLACEMENTS = "w_sticky_placements";

// ─── Local Storage (Persistent Local Placements) ─────────────────
// Local-only persistence: remembers note placements and monitor context
// across PC restarts without sending coordinates to cloud.

function isFiniteCoord(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function sanitizePlacement(raw: any): StickyPlacement | null {
  if (!raw || typeof raw !== "object" || !isFiniteCoord(raw.x) || !isFiniteCoord(raw.y)) {
    return null;
  }
  const placement: StickyPlacement = { ...raw, x: raw.x, y: raw.y };
  if (placement.relativeX !== undefined && !isFiniteCoord(placement.relativeX)) {
    delete placement.relativeX;
  }
  if (placement.relativeY !== undefined && !isFiniteCoord(placement.relativeY)) {
    delete placement.relativeY;
  }
  return placement;
}

export function loadPlacementsLocal(): PlacementMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PLACEMENTS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const clean: PlacementMap = {};
        for (const [id, entry] of Object.entries(parsed)) {
          const valid = sanitizePlacement(entry);
          if (valid) clean[id] = valid;
        }
        return clean;
      }
    }
  } catch (e) {
    console.error("Failed to load sticky placements locally:", e);
  }

  // Fallback to legacy positions if placements not yet saved
  const legacy = loadPositions();
  const converted: PlacementMap = {};
  for (const [id, pos] of Object.entries(legacy)) {
    converted[id] = { x: pos.x, y: pos.y };
  }
  return converted;
}

export function savePlacementsLocal(placements: PlacementMap): void {
  try {
    const cleanPlacements: PlacementMap = {};
    const posMap: PositionMap = {};
    for (const [id, p] of Object.entries(placements)) {
      const valid = sanitizePlacement(p);
      if (valid) {
        cleanPlacements[id] = valid;
        posMap[id] = { x: valid.x, y: valid.y };
      }
    }
    localStorage.setItem(STORAGE_KEY_PLACEMENTS, JSON.stringify(cleanPlacements));
    // Also mirror to legacy key for backwards compatibility
    localStorage.setItem(STORAGE_KEY_POS, JSON.stringify(posMap));
  } catch (e) {
    console.error("Failed to save sticky placements locally:", e);
  }
}

export function saveStickyPlacementLocal(todoId: string, placement: StickyPlacement): void {
  const valid = sanitizePlacement(placement);
  if (!valid) return;
  const placements = loadPlacementsLocal();
  placements[todoId] = valid;
  savePlacementsLocal(placements);
}

export function loadPositions(): PositionMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_POS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const clean: PositionMap = {};
      for (const [id, entry] of Object.entries(parsed)) {
        if (entry && typeof entry === "object" && isFiniteCoord((entry as any).x) && isFiniteCoord((entry as any).y)) {
          clean[id] = { x: (entry as any).x, y: (entry as any).y };
        }
      }
      return clean;
    }
    return {};
  } catch {
    return {};
  }
}

export function savePositionsLocal(positions: PositionMap): void {
  try {
    const clean: PositionMap = {};
    for (const [id, entry] of Object.entries(positions)) {
      if (entry && isFiniteCoord(entry.x) && isFiniteCoord(entry.y)) {
        clean[id] = { x: entry.x, y: entry.y };
      }
    }
    localStorage.setItem(STORAGE_KEY_POS, JSON.stringify(clean));
  } catch (e) {
    console.error("Failed to save sticky positions locally:", e);
  }
}

export function savePositionLocal(todoId: string, pos: { x: number; y: number }): void {
  if (!isFiniteCoord(pos.x) || !isFiniteCoord(pos.y)) return;
  const existing = loadPlacementsLocal()[todoId];
  saveStickyPlacementLocal(todoId, {
    ...(existing ?? {}),
    x: pos.x,
    y: pos.y,
  });
}

export function removePositionLocal(todoId: string): void {
  const placements = loadPlacementsLocal();
  delete placements[todoId];
  savePlacementsLocal(placements);

  const positions = loadPositions();
  delete positions[todoId];
  savePositionsLocal(positions);
}

// ─── Local-only coordinate management ───────────────────────────
// Cloud coordinate syncing disabled per architectural standard:
// physical screen coordinates are machine-specific and are preserved
// exclusively on local storage across PC shutdowns.

export function syncPositionToFirestore(_todoId: string, _pos: { x: number; y: number }): void {
  // Local-only persistence: intentional no-op to prevent cloud overwriting local monitor coordinates
}

export async function flushPendingSyncs(): Promise<void> {
  // Placements are saved synchronously to localStorage immediately upon drag release
}
