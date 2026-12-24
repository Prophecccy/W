export interface WidgetPosition {
  x: number;
  y: number;
  width: number;
  height: number;
  monitorName?: string;
  monitorIndex?: number;
  relativeX?: number; // offset from top-left of the monitor
  relativeY?: number;
  totalMonitorsWhenSaved?: number;
}

const POSITION_FILE = 'widget_position.json';

const DEFAULT_POSITION: WidgetPosition = {
  x: 100,
  y: 100,
  width: 460,
  height: 620,
};

const isTauri = typeof window !== 'undefined' && !!(window as any).__TAURI_INTERNALS__;

let saveTimeout: ReturnType<typeof setTimeout> | null = null;
let lastPendingPosition: WidgetPosition | null = null;
let isFallbackActive = false;
let lastKnownValidPosition: WidgetPosition | null = null;

/** Set whether the widget is currently displaying in temporary fallback mode on the primary monitor. */
export function setFallbackPositionActive(active: boolean) {
  isFallbackActive = active;
}

/** Check if the widget is currently in temporary fallback mode. */
export function isFallbackPositionActive(): boolean {
  return isFallbackActive;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sanitizeWidgetPosition(raw: any): WidgetPosition | null {
  if (!raw || typeof raw !== 'object' || !isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) {
    return null;
  }
  const width = isFiniteNumber(raw.width) && raw.width > 0 ? raw.width : DEFAULT_POSITION.width;
  const height = isFiniteNumber(raw.height) && raw.height > 0 ? raw.height : DEFAULT_POSITION.height;
  const sanitized: WidgetPosition = {
    ...DEFAULT_POSITION,
    ...raw,
    x: raw.x,
    y: raw.y,
    width,
    height,
  };
  if (sanitized.relativeX !== undefined && !isFiniteNumber(sanitized.relativeX)) {
    delete sanitized.relativeX;
  }
  if (sanitized.relativeY !== undefined && !isFiniteNumber(sanitized.relativeY)) {
    delete sanitized.relativeY;
  }
  return sanitized;
}

/** Helper to validate if a position represents an intentional user coordinate rather than OS startup cascade default */
function isIntentionalCoordinate(pos?: Partial<WidgetPosition> | null): boolean {
  if (!pos || !isFiniteNumber(pos.x) || !isFiniteNumber(pos.y)) return false;
  // Windows OS default cascade coordinates are (64, 64)
  if (pos.x === 64 && pos.y === 64) return false;
  return true;
}

export async function loadWidgetPosition(): Promise<WidgetPosition> {
  // 1. First read from synchronous localStorage (fastest & matches Sticky Notes resilience)
  let localSaved: WidgetPosition | null = null;
  try {
    const raw = localStorage.getItem(POSITION_FILE);
    if (raw) {
      localSaved = sanitizeWidgetPosition(JSON.parse(raw));
    }
  } catch (e) {
    console.error('Failed to load widget position from localStorage:', e);
  }

  if (!isTauri) {
    if (localSaved) {
      lastKnownValidPosition = localSaved;
      return localSaved;
    }
    return DEFAULT_POSITION;
  }

  // 2. In Tauri, also read from AppData filesystem
  let diskSaved: WidgetPosition | null = null;
  try {
    const { exists, readTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    if (await exists(POSITION_FILE, { baseDir: BaseDirectory.AppData })) {
      const contents = await readTextFile(POSITION_FILE, { baseDir: BaseDirectory.AppData });
      diskSaved = sanitizeWidgetPosition(JSON.parse(contents));
    }
  } catch (e) {
    console.error('Failed to load widget position from disk:', e);
  }

  // 3. Coordinate reconciliation:
  // If disk contains (64, 64) OS default or uninitialized coords but localStorage has an intentional user placement,
  // recover the user placement from localStorage!
  let resolved: WidgetPosition = DEFAULT_POSITION;
  if (diskSaved && isIntentionalCoordinate(diskSaved)) {
    resolved = diskSaved;
  } else if (localSaved && isIntentionalCoordinate(localSaved)) {
    resolved = localSaved;
  } else if (diskSaved) {
    resolved = diskSaved;
  } else if (localSaved) {
    resolved = localSaved;
  }

  // Mirror resolved position to both caches
  lastKnownValidPosition = resolved;
  try {
    localStorage.setItem(POSITION_FILE, JSON.stringify(resolved));
  } catch {}

  return resolved;
}

export async function saveWidgetPosition(pos: WidgetPosition, immediate = false): Promise<void> {
  // If in fallback mode on primary monitor, do NOT overwrite the saved secondary monitor target
  if (isFallbackActive) {
    return;
  }

  const sanitized = sanitizeWidgetPosition(pos);
  if (!sanitized) {
    console.warn('[widgetPositionStore] Rejected non-finite widget position:', pos);
    return;
  }

  // Reject accidental saves of (64, 64) Windows default cascade if a valid position is already known
  if (!isIntentionalCoordinate(sanitized) && lastKnownValidPosition && isIntentionalCoordinate(lastKnownValidPosition)) {
    console.warn('[widgetPositionStore] Rejected attempt to overwrite user position with OS default (64, 64)');
    return;
  }

  lastPendingPosition = sanitized;
  lastKnownValidPosition = sanitized;

  // Immediately mirror to localStorage synchronously (ensures zero data loss across restarts)
  try {
    localStorage.setItem(POSITION_FILE, JSON.stringify(sanitized));
  } catch (e) {
    console.error('Failed to save widget position to localStorage:', e);
  }

  if (immediate) {
    if (saveTimeout) {
      clearTimeout(saveTimeout);
      saveTimeout = null;
    }
    await flushWidgetPosition(sanitized);
    return;
  }

  // Debounce: write after 500ms of no movement
  if (saveTimeout) clearTimeout(saveTimeout);
  saveTimeout = setTimeout(async () => {
    saveTimeout = null;
    await flushWidgetPosition(sanitized);
  }, 500);
}

/** Immediately write position to disk, bypassing the debounce.
 *  Call on drag-end and before the window/process is destroyed. */
export async function flushWidgetPosition(pos?: WidgetPosition): Promise<void> {
  // Cancel any pending debounced write
  if (saveTimeout) { clearTimeout(saveTimeout); saveTimeout = null; }

  const candidate = pos ?? lastPendingPosition;
  if (!candidate) return;
  const toSave = sanitizeWidgetPosition(candidate);
  if (!toSave) return;

  // Always keep localStorage up to date
  try {
    localStorage.setItem(POSITION_FILE, JSON.stringify(toSave));
  } catch {}

  if (!isTauri) {
    if (lastPendingPosition === candidate) {
      lastPendingPosition = null;
    }
    return;
  }

  try {
    const { writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    await writeTextFile(POSITION_FILE, JSON.stringify(toSave), { baseDir: BaseDirectory.AppData });
    if (lastPendingPosition === candidate) {
      lastPendingPosition = null;
    }
  } catch (e) {
    console.error('Failed to flush widget position:', e);
  }
}

export async function resetWidgetPosition(): Promise<WidgetPosition> {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }
  lastPendingPosition = null;
  isFallbackActive = false;
  lastKnownValidPosition = DEFAULT_POSITION;
  try {
    localStorage.setItem(POSITION_FILE, JSON.stringify(DEFAULT_POSITION));
  } catch (e) {
    console.error('Failed to reset widget position in localStorage:', e);
  }

  if (!isTauri) {
    return DEFAULT_POSITION;
  }

  try {
    const { exists, writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    if (await exists(POSITION_FILE, { baseDir: BaseDirectory.AppData })) {
      await writeTextFile(POSITION_FILE, JSON.stringify(DEFAULT_POSITION), { baseDir: BaseDirectory.AppData });
    }
  } catch (e) {
    console.error('Failed to reset widget position:', e);
  }
  return DEFAULT_POSITION;
}
