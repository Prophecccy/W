import { memo, useEffect, useState, useRef, useCallback, useMemo, type PointerEvent } from 'react';
import { useWidgetData } from '../hooks/useWidgetData';
import { StatsDeck } from './StatsDeck/StatsDeck';
import { WidgetHabitList } from './HabitList/WidgetHabitList';
import {
  loadWidgetPosition,
  saveWidgetPosition,
  flushWidgetPosition,
  setFallbackPositionActive,
} from '../services/widgetPositionStore';
import { ShieldAlert } from 'lucide-react';
import { getLocalWallpaper } from '../../../shared/utils/storageUtils';
import { isTauri } from '../../../shared/utils/tauri';
import { SleepTube } from '../../dashboard/components/SleepTube';
import { ProgressCircle } from '../../../shared/components/ProgressCircle/ProgressCircle';
import { SkeletonCard } from '../../../shared/components/Skeleton/Skeleton';
import { processGap } from '../../strikes/services/gapProcessor';
import { getTotalInRange, getPeriodStart, isMultiDayMetric } from '../../../shared/utils/dateUtils';
import { initAudioOnUserGesture, playMechanicalClick } from '../../../shared/services/tactileAudioService';
import './WidgetApp.css';

// Pre-import for instant drag response (no async delay on first drag)
let _cachedInvoke: (<T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>) | null = null;
import('@tauri-apps/api/core')
  .then((m) => {
    _cachedInvoke = m.invoke;
  })
  .catch(() => {});

let _cachedGetCurrentWindow: (() => any) | null = null;
import("@tauri-apps/api/window")
  .then(m => { _cachedGetCurrentWindow = m.getCurrentWindow; })
  .catch(() => {});

async function safeInvoke(cmd: string, args?: any) {
  if (isTauri()) {
    try {
      if (_cachedInvoke) {
        return await _cachedInvoke(cmd, args);
      }
      const { invoke } = await import('@tauri-apps/api/core');
      _cachedInvoke = invoke;
      return await invoke(cmd, args);
    } catch (e) {
      console.error(`safeInvoke failed for ${cmd}:`, e);
    }
  }
}

function formatWidgetTime(): string {
  const now = new Date();
  const hrs = String(now.getHours()).padStart(2, '0');
  const mins = String(now.getMinutes()).padStart(2, '0');
  const secs = String(now.getSeconds()).padStart(2, '0');
  return `${hrs}:${mins}:${secs}`;
}

/** Isolates 1Hz clock ticks so the rest of WidgetApp never re-renders every second. */
const WidgetClock = memo(function WidgetClock() {
  const [timeString, setTimeString] = useState(formatWidgetTime);

  useEffect(() => {
    const syncTime = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setTimeString(formatWidgetTime());
    };
    const handleVisibility = () => {
      if (document.hidden) {
        document.body.classList.add('window-hidden');
      } else {
        document.body.classList.remove('window-hidden');
        setTimeString(formatWidgetTime());
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    const timer = setInterval(syncTime, 1000);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  return <span className="widget-app__clock t-data">{timeString}</span>;
});

export function WidgetApp() {
  const {
    today,
    todayLog,
    periodLogs,
    userDoc,
    loading,
    scheduledHabits,
    completedCount,
    totalScheduled,
    scheduledLimiters,
    completeHabit,
    undoHabit,
    hideHabit,
    restoreHiddenHabits,
    hiddenHabitIds,
    habits,
    globalStreak,
    weeklyCompletions,
  } = useWidgetData();

  const strikeSystemEnabled = userDoc?.settings?.strikeSystemEnabled ?? true;
  const strikeCount = userDoc?.strikes?.current ?? 0;
  const isLocked = strikeSystemEnabled && strikeCount >= 5;
  const isFrozen = userDoc?.freeze?.active === true;

  // ─── Audio Unlock & Window State ─────────────────────────
  const [isPositionInitialized, setIsPositionInitialized] = useState(false);
  const userManualHeightRef = useRef<number | null>(null);
  const isAutoResizingRef = useRef(false);
  const timeoutIdsRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timeoutIdsRef.current.delete(id);
      fn();
    }, ms);
    timeoutIdsRef.current.add(id);
    return id;
  }, []);

  useEffect(() => {
    const ids = timeoutIdsRef.current;
    return () => {
      ids.forEach((id) => clearTimeout(id));
      ids.clear();
    };
  }, []);

  useEffect(() => {
    initAudioOnUserGesture();
  }, []);

  // ─── Background Lockdown Scheduler ─────────────────────────
  // Lockdown monitor polling is centralized in Layout (main window) so the widget
  // does not require lockdown monitor IPC privileges.

  // ─── Background Gap/Strikes Processor ──────────────────────
  const gapProcessorStarted = useRef(false);
  useEffect(() => {
    if (loading || !userDoc?.uid || !userDoc?.lastActiveDate) return;

    const lastActive = userDoc.lastActiveDate;
    if (lastActive < today && !gapProcessorStarted.current) {
      gapProcessorStarted.current = true;
      console.log(`[Widget] Detected gap (lastActiveDate: ${lastActive}, today: ${today}). Running gap processor...`);
      
      processGap(lastActive, today)
        .then((result) => {
          console.log('[Widget] Gap processor completed:', result);
          gapProcessorStarted.current = false;
        })
        .catch((err) => {
          console.error('[Widget] Gap processor failed:', err);
          gapProcessorStarted.current = false;
        });
    }
  }, [loading, userDoc?.uid, userDoc?.lastActiveDate, today]);



  // ─── Manual Drag State ───────────────────────────────────
  // ALL drag state lives in refs — zero React state updates during drag.
  // The actual window move is handled natively by Rust (move_widget_by)
  // because startDragging() relies on WM_NCLBUTTONDOWN which fails on
  // focusable:false / WS_EX_NOACTIVATE HWND_BOTTOM desktop windows.
  const lastMonitorNameRef = useRef<string | null>(null);
  const currentSizeRef = useRef({ width: 460, height: 620 });
  const isUserDraggingRef = useRef(false);
  const isProgrammaticMovingRef = useRef(false);
  const dragSessionRef = useRef<{
    pointerId: number;
    targetEl: HTMLElement | null;
    lastScreenX: number;
    lastScreenY: number;
    accPhysX: number;
    accPhysY: number;
    pendingDx: number;
    pendingDy: number;
    rafId: number | null;
    didMove: boolean;
  } | null>(null);

  const persistCurrentWidgetPosition = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const winMod = await import("@tauri-apps/api/window");
      if (!_cachedGetCurrentWindow) {
        _cachedGetCurrentWindow = winMod.getCurrentWindow;
      }
      const win = _cachedGetCurrentWindow();
      const pos = await win.outerPosition();
      setFallbackPositionActive(false);

      let monName: string | undefined = undefined;
      let relX = pos.x;
      let relY = pos.y;
      let monLen = 1;

      try {
        const monitors = await winMod.availableMonitors();
        monLen = monitors.length;
        const mon =
          (await winMod.monitorFromPoint(pos.x, pos.y).catch(() => null)) ||
          monitors.find(
            (m: any) =>
              pos.x >= m.position.x &&
              pos.x < m.position.x + m.size.width &&
              pos.y >= m.position.y &&
              pos.y < m.position.y + m.size.height
          ) ||
          monitors[0];
        if (mon) {
          monName = mon.name || undefined;
          lastMonitorNameRef.current = mon.name || null;
          relX = pos.x - mon.position.x;
          relY = pos.y - mon.position.y;
        }
      } catch {}

      await saveWidgetPosition(
        {
          x: pos.x,
          y: pos.y,
          width: currentSizeRef.current.width,
          height: currentSizeRef.current.height,
          monitorName: monName,
          relativeX: relX,
          relativeY: relY,
          totalMonitorsWhenSaved: monLen,
        },
        true
      );
    } catch (err) {
      console.warn("[WidgetApp] Failed to persist widget position after drag:", err);
    }
  }, []);

  const finishWidgetDrag = useCallback((pointerId?: number) => {
    const session = dragSessionRef.current;
    if (!session) return;
    if (pointerId !== undefined && session.pointerId !== pointerId) return;

    if (session.rafId !== null) {
      window.cancelAnimationFrame(session.rafId);
      session.rafId = null;
    }

    const residualDx = Math.max(-4000, Math.min(4000, session.pendingDx));
    const residualDy = Math.max(-4000, Math.min(4000, session.pendingDy));
    session.pendingDx = 0;
    session.pendingDy = 0;
    const didMove = session.didMove;

    try {
      if (session.targetEl && session.targetEl.hasPointerCapture(session.pointerId)) {
        session.targetEl.releasePointerCapture(session.pointerId);
      }
    } catch {}

    dragSessionRef.current = null;

    if (!isTauri()) {
      isUserDraggingRef.current = false;
      return;
    }

    const flushPromise =
      residualDx !== 0 || residualDy !== 0
        ? safeInvoke("move_widget_by", { dx: residualDx, dy: residualDy })
        : Promise.resolve();

    void flushPromise
      .then(async () => {
        if (didMove) {
          await persistCurrentWidgetPosition();
        }
        await safeInvoke("pin_widget_bottom");
      })
      .finally(() => {
        if (!dragSessionRef.current) {
          isUserDraggingRef.current = false;
        }
      });
  }, [persistCurrentWidgetPosition]);

  useEffect(() => {
    return () => {
      const session = dragSessionRef.current;
      if (session?.rafId !== null && session?.rafId !== undefined) {
        window.cancelAnimationFrame(session.rafId);
      }
      dragSessionRef.current = null;
      isUserDraggingRef.current = false;
    };
  }, []);

  const handlePointerDown = useCallback((e: PointerEvent<HTMLDivElement>) => {
    // Skip interactive children — but NOT the scroll container or lockout shield itself
    if (
      e.target instanceof Element &&
      e.target.closest(".widget-habit-card, button, a, input, textarea, [data-no-drag]")
    ) {
      return;
    }

    // Only primary button (left click)
    if (e.button !== 0) return;
    e.preventDefault();

    isUserDraggingRef.current = true;
    dragSessionRef.current = {
      pointerId: e.pointerId,
      targetEl: e.currentTarget,
      lastScreenX: e.screenX,
      lastScreenY: e.screenY,
      accPhysX: 0,
      accPhysY: 0,
      pendingDx: 0,
      pendingDy: 0,
      rafId: null,
      didMove: false,
    };

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  }, []);

  const handlePointerMove = useCallback((e: PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;

    const deltaCssX = e.screenX - session.lastScreenX;
    const deltaCssY = e.screenY - session.lastScreenY;
    session.lastScreenX = e.screenX;
    session.lastScreenY = e.screenY;

    if (deltaCssX === 0 && deltaCssY === 0) return;
    if (Math.abs(deltaCssX) > 1500 || Math.abs(deltaCssY) > 1500) return;

    const dpr = window.devicePixelRatio || 1;
    session.accPhysX += deltaCssX * dpr;
    session.accPhysY += deltaCssY * dpr;

    const stepX = Math.trunc(session.accPhysX);
    const stepY = Math.trunc(session.accPhysY);
    if (stepX === 0 && stepY === 0) return;

    session.accPhysX -= stepX;
    session.accPhysY -= stepY;
    session.pendingDx += stepX;
    session.pendingDy += stepY;
    session.didMove = true;

    if (session.rafId === null) {
      session.rafId = window.requestAnimationFrame(() => {
        const current = dragSessionRef.current;
        if (!current) return;
        current.rafId = null;

        const dx = Math.max(-4000, Math.min(4000, current.pendingDx));
        const dy = Math.max(-4000, Math.min(4000, current.pendingDy));
        current.pendingDx = 0;
        current.pendingDy = 0;

        if ((dx !== 0 || dy !== 0) && isTauri()) {
          void safeInvoke("move_widget_by", { dx, dy });
        }
      });
    }
  }, []);

  const handlePointerUp = useCallback((e: PointerEvent<HTMLDivElement>) => {
    finishWidgetDrag(e.pointerId);
  }, [finishWidgetDrag]);



  // ─── Wallpaper ───────────────────────────────────────────
  const [wallpaperUrl, setWallpaperUrl] = useState<string | null>(null);
  const [previewDim, setPreviewDim] = useState<number | null>(null);
  const [previewBlur, setPreviewBlur] = useState<number | null>(null);

  useEffect(() => {
    async function applyWallpaper() {
      try {
        const widgetUrl = await getLocalWallpaper("widget");
        setWallpaperUrl(widgetUrl || null);
      } catch {
        setWallpaperUrl(null);
      }
    }

    applyWallpaper();
    
    const channel = new BroadcastChannel('w_channel');
    channel.onmessage = (e) => {
      if (e.data.type === 'WALLPAPER_CHANGED') {
        applyWallpaper();
      } else if (e.data.type === 'WIDGET_AESTHETICS_PREVIEW') {
        setPreviewDim(e.data.dimIntensity);
        setPreviewBlur(e.data.blurIntensity);
      } else if (e.data.type === 'CLEAR_AESTHETICS_PREVIEW') {
        setPreviewDim(null);
        setPreviewBlur(null);
      }
    };
    
    window.addEventListener("wallpaper-changed", applyWallpaper);
    return () => {
      channel.close();
      window.removeEventListener("wallpaper-changed", applyWallpaper);
    };
  }, []);
  const dimIntensity = previewDim !== null ? previewDim : (userDoc?.aesthetics?.widget?.dimIntensity ?? 0.7);
  const blurIntensity = previewBlur !== null ? previewBlur : (userDoc?.aesthetics?.widget?.blurIntensity ?? 0);
  const accentColor = userDoc?.aesthetics?.widget?.accentColor ?? userDoc?.aesthetics?.desktop?.accentColor ?? '#5B8DEF';
  const cropX = userDoc?.aesthetics?.widget?.cropX ?? 50;
  const cropY = userDoc?.aesthetics?.widget?.cropY ?? 50;

  // Apply accent color to widget
  useEffect(() => {
    document.documentElement.style.setProperty('--accent', accentColor);
    const parsedRgb = parseColorToRgb(accentColor);
    if (parsedRgb) {
      document.documentElement.style.setProperty('--accent-rgb', parsedRgb);
    }
  }, [accentColor]);

  // Listen for live preview from main settings window on mount (single listener to avoid leaks)
  useEffect(() => {
    let active = true;
    let unsubPromise: Promise<() => void> | null = null;

    const setupListener = async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        if (!active) return () => {};
        const unlisten = await listen<string>('color-preview', (event) => {
          if (!active) return;
          const color = event.payload;
          document.documentElement.style.setProperty('--accent', color);
          const parsedRgb = parseColorToRgb(color);
          if (parsedRgb) {
            document.documentElement.style.setProperty('--accent-rgb', parsedRgb);
          }
        });
        return unlisten;
      } catch {
        return () => {};
      }
    };
    unsubPromise = setupListener();

    return () => {
      active = false;
      if (unsubPromise) {
        unsubPromise.then((unsub) => unsub()).catch(() => {});
      }
    };
  }, []);

  // Trigger a re-render to recalculate widget height when active undo windows expire
  const [heightTrigger, setHeightTrigger] = useState(0);
  useEffect(() => {
    let active = true;
    let minRemaining = Infinity;

    const allHabits = [...scheduledHabits, ...scheduledLimiters];
    allHabits.forEach(habit => {
      const entry = todayLog?.habits?.[habit.id];
      const completions = entry?.completions || [];
      if (completions.length > 0) {
        const latest = completions[completions.length - 1];
        const ageMs = Date.now() - latest.timestamp;
        if (ageMs < 8000) {
          const remaining = 8000 - ageMs;
          if (remaining < minRemaining) minRemaining = remaining;
        }
      }
    });

    if (minRemaining !== Infinity && minRemaining > 0) {
      const timer = setTimeout(() => {
        if (active) setHeightTrigger(prev => prev + 1);
      }, minRemaining);
      return () => clearTimeout(timer);
    }
  }, [scheduledHabits, scheduledLimiters, todayLog, heightTrigger]);

  // ─── Precise height memoization for auto-scaling ──────────
  const targetLogicalHeight = useMemo(() => {
    // CSS Pixel-Matched Metrics
    const HEADER_H     = 44;  // .widget-app__header height + padding (actual DOM: 42.4px)
    const PANEL_GAP    = 12;  // .widget-app__right-panel gaps
    const STATS_DECK_H = 78;  // Actual height of stats deck (actual DOM: 78.8px)
    const CLOCK_H      = 72;  // .widget-app__clock-container height
    const INSET        = 32;  // Window content padding (16px top + 16px bottom = 32px)
    const EMPTY_H      = 60;  // Height of empty habits state
    const CARD_GAP     = 12;  // Card margin-bottom

    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;

    // Helper to calculate height of a single habit card
    const getHabitCardHeight = (habit: any) => {
      let cardHeight = 52; // Default height

      const entry = todayLog?.habits?.[habit.id];
      const completions = entry?.completions || [];
      
      let justCompleted = false;
      if (completions.length > 0) {
        const latest = completions[completions.length - 1];
        const ageMs = Date.now() - latest.timestamp;
        if (ageMs < 8000) justCompleted = true;
      }

      const interactedToday = completions.length > 0 || (entry?.value ?? 0) > 0;

      if (isMultiDayMetric(habit)) {
        const target = habit.metric?.targetValue ?? 0;
        const start = getPeriodStart(habit, today, weeklyResetDay);
        const periodCompleted = target > 0 ? getTotalInRange(periodLogs, habit.id, start) >= target : false;
        
        // If interacted today but period is not fully completed, show "✓ DONE TODAY" second line (+15px)
        const isCompletedToday = periodCompleted && interactedToday;
        const doneToday = interactedToday && !periodCompleted;
        const isCompleted = isCompletedToday || justCompleted;
        const isDoneToday = doneToday && !isCompleted;

        if (isDoneToday) {
          cardHeight += 15;
        }
      }
      return cardHeight;
    };

    const MAX_VISIBLE_WIDGET_HABITS = 8;
    const allHabitItems = [...scheduledHabits, ...(scheduledLimiters || [])];

    let habitAreaHeight = 0;
    if (allHabitItems.length === 0) {
      habitAreaHeight = EMPTY_H;
    } else {
      // Show at most 8 habits simultaneously; remaining habits are accessed via scrolling
      const visibleItems = allHabitItems.slice(0, MAX_VISIBLE_WIDGET_HABITS);
      visibleItems.forEach(habit => {
        habitAreaHeight += getHabitCardHeight(habit) + CARD_GAP;
      });

      // If any of the visible habits are limiters, account for the limiter section title
      const hasVisibleLimiter = visibleItems.some(item => scheduledLimiters?.some(l => l.id === item.id));
      if (hasVisibleLimiter) {
        habitAreaHeight += 24;
      }
    }

    // Calculate Right Panel: 4 components with 3 vertical gaps
    const targetLogicalRightPanel = HEADER_H + habitAreaHeight + STATS_DECK_H + CLOCK_H + (3 * PANEL_GAP);
    
    // Left Panel: Dedicated SleepTube rail (~180px)
    const targetLogicalLeftPanel = 180;

    // Outer window logical height is the maximum panel height + vertical padding/inset
    const targetLogical = Math.max(targetLogicalRightPanel, targetLogicalLeftPanel) + INSET;
    
    // Apply an additional 24px rendering safety buffer
    const targetLogicalWithBuffer = targetLogical + 24;

    return Math.max(400, Math.min(820, targetLogicalWithBuffer));
  }, [scheduledHabits, scheduledLimiters, habits, todayLog, periodLogs, today, userDoc?.settings?.weeklyResetDay, heightTrigger]);

  // ─── Auto-resize window height to fit habit count ─────────
  useEffect(() => {
    async function resizeToContent() {
      if (!isPositionInitialized) return;
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const { PhysicalSize } = await import("@tauri-apps/api/dpi");
        const win = getCurrentWindow() as any;
        const scaleFactor = await win.scaleFactor();
        const CANONICAL_LOGICAL_WIDTH = 460;
        const targetPhysicalWidth = Math.round(CANONICAL_LOGICAL_WIDTH * scaleFactor);
        const targetPhysical = Math.round(targetLogicalHeight * scaleFactor);

        // If manual height was previously saved or set larger than the max 8-habit threshold, reset it
        if (userManualHeightRef.current !== null && userManualHeightRef.current > targetPhysical) {
          userManualHeightRef.current = null;
        }
        if (userManualHeightRef.current !== null) return; // Respect manual resize adjustments

        const currentSize = await win.innerSize();
        if (
          Math.abs(currentSize.width - targetPhysicalWidth) > 2 ||
          Math.abs(currentSize.height - targetPhysical) > 2
        ) {
          isAutoResizingRef.current = true;
          await win.setSize(new PhysicalSize(targetPhysicalWidth, targetPhysical));
          currentSizeRef.current = { width: targetPhysicalWidth, height: targetPhysical };
          scheduleTimeout(() => {
            isAutoResizingRef.current = false;
          }, 150);
          // Auto-resizing size to fit habit content does NOT overwrite saved window coordinates!
        } else {
          currentSizeRef.current.width = targetPhysicalWidth;
        }
      } catch {
        // Not in Tauri context
      }
    }

    if (!loading && isPositionInitialized) {
      resizeToContent();
    }
  }, [targetLogicalHeight, loading, isPositionInitialized]);

  // ─── Restore & persist widget position ───────────────────
  useEffect(() => {
    let cleanup = false;
    let unsubsPromise: Promise<(() => void)[]> | null = null;

    async function initPosition() {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const { PhysicalPosition, PhysicalSize } = await import("@tauri-apps/api/dpi");
        const win = getCurrentWindow() as any;
        const saved = await loadWidgetPosition();
        const CANONICAL_LOGICAL_WIDTH = 460;
        let resolvedScaleFactor = await win.scaleFactor();

        // Multi-Monitor Safe Placement & Fallback Detection
        let displayX = saved.x;
        let displayY = saved.y;

        try {
          const { availableMonitors, primaryMonitor } = await import("@tauri-apps/api/window");
          const monitors = await availableMonitors();
          const primary = (await primaryMonitor().catch(() => null)) || monitors[0];

          const targetMonitor = saved.monitorName
            ? monitors.find((m: any) => m.name === saved.monitorName)
            : monitors.find((m: any) =>
                saved.x >= m.position.x && saved.x < (m.position.x + m.size.width - 100) &&
                saved.y >= m.position.y && saved.y < (m.position.y + m.size.height - 100)
              );

          if (targetMonitor) {
            if (typeof targetMonitor.scaleFactor === "number" && targetMonitor.scaleFactor > 0) {
              resolvedScaleFactor = targetMonitor.scaleFactor;
            }
            // Target monitor is connected! Re-anchor using relative offsets when available
            // so monitor re-enumeration across PC restarts never offsets the widget.
            setFallbackPositionActive(false);
            if (typeof saved.relativeX === "number" && typeof saved.relativeY === "number") {
              displayX = Math.max(
                targetMonitor.position.x,
                Math.min(
                  targetMonitor.position.x + saved.relativeX,
                  targetMonitor.position.x + targetMonitor.size.width - 100
                )
              );
              displayY = Math.max(
                targetMonitor.position.y,
                Math.min(
                  targetMonitor.position.y + saved.relativeY,
                  targetMonitor.position.y + targetMonitor.size.height - 100
                )
              );
            }
          } else if (monitors.length > 0 && primary) {
            if (typeof primary.scaleFactor === "number" && primary.scaleFactor > 0) {
              resolvedScaleFactor = primary.scaleFactor;
            }
            // Target monitor is disconnected! Fall back to primary monitor WITHOUT overwriting saved target
            console.warn("[Widget Monitor Guard] Target monitor disconnected! Showing temporary fallback on primary screen.");
            setFallbackPositionActive(true);
            const fallbackWidth = Math.round(CANONICAL_LOGICAL_WIDTH * resolvedScaleFactor);
            displayX = Math.max(primary.position.x + 20, Math.min(
              primary.position.x + (saved.relativeX ?? (primary.size.width - fallbackWidth - 40)),
              primary.position.x + primary.size.width - fallbackWidth - 20
            ));
            displayY = Math.max(primary.position.y + 20, Math.min(
              primary.position.y + (saved.relativeY ?? 40),
              primary.position.y + primary.size.height - saved.height - 20
            ));
          }
        } catch (e) {
          console.warn("[Widget Monitor Guard] Monitor fetch failed:", e);
        }

        try {
          const currentMon = await win.currentMonitor();
          if (currentMon) {
            lastMonitorNameRef.current = currentMon.name;
          }
        } catch {}

        isAutoResizingRef.current = true;
        isProgrammaticMovingRef.current = true;
        await win.setPosition(new PhysicalPosition(displayX, displayY));

        // Re-read scaleFactor AFTER setPosition so cross-monitor WM_DPICHANGED is settled,
        // and enforce canonical 460px logical width so the widget never shrinks or bloats.
        const postMoveScale = (await win.scaleFactor().catch(() => resolvedScaleFactor)) || resolvedScaleFactor;
        const canonicalPhysicalWidth = Math.round(CANONICAL_LOGICAL_WIDTH * postMoveScale);
        if (Math.abs(saved.width - canonicalPhysicalWidth) > 2) {
          saved.width = canonicalPhysicalWidth;
          void saveWidgetPosition(saved, true);
        }
        currentSizeRef.current = { width: canonicalPhysicalWidth, height: saved.height };

        await win.setSize(new PhysicalSize(canonicalPhysicalWidth, saved.height));
        // Ensure window is revealed only after exact position & size have been applied
        try {
          await win.show();
        } catch {}
        scheduleTimeout(() => {
          isAutoResizingRef.current = false;
          isProgrammaticMovingRef.current = false;
        }, 700);

        setIsPositionInitialized(true);

        let throttleTimer: ReturnType<typeof setTimeout> | null = null;
        const lastPendingPositionRef = { x: displayX, y: displayY };

        // ── Listen for monitor hardware reconnects ──
        const { listen } = await import("@tauri-apps/api/event");
        const unlistenMon = await listen("w://monitors-changed", async () => {
          if (cleanup) return;
          console.log("[WidgetApp] Received w://monitors-changed! Re-evaluating target monitor placement...");
          try {
            const { availableMonitors, primaryMonitor } = await import("@tauri-apps/api/window");
            const monitors = await availableMonitors();
            const primary = (await primaryMonitor().catch(() => null)) || monitors[0];
            const latestSaved = await loadWidgetPosition();
            const targetMon = latestSaved.monitorName
              ? monitors.find((m: any) => m.name === latestSaved.monitorName)
              : monitors.find((m: any) =>
                  latestSaved.x >= m.position.x && latestSaved.x < (m.position.x + m.size.width - 100) &&
                  latestSaved.y >= m.position.y && latestSaved.y < (m.position.y + m.size.height - 100)
                );

            if (targetMon) {
              const targetX =
                typeof latestSaved.relativeX === "number"
                  ? targetMon.position.x + latestSaved.relativeX
                  : latestSaved.x;
              const targetY =
                typeof latestSaved.relativeY === "number"
                  ? targetMon.position.y + latestSaved.relativeY
                  : latestSaved.y;
              setFallbackPositionActive(false);
              isProgrammaticMovingRef.current = true;
              await win.setPosition(new PhysicalPosition(targetX, targetY));
              scheduleTimeout(() => {
                isProgrammaticMovingRef.current = false;
              }, 500);
            } else if (primary) {
              setFallbackPositionActive(true);
              const fbScale = (typeof primary.scaleFactor === "number" && primary.scaleFactor > 0) ? primary.scaleFactor : 1;
              const fbWidth = Math.round(CANONICAL_LOGICAL_WIDTH * fbScale);
              const fbX = Math.max(primary.position.x + 20, Math.min(
                primary.position.x + (latestSaved.relativeX ?? (primary.size.width - fbWidth - 40)),
                primary.position.x + primary.size.width - fbWidth - 20
              ));
              const fbY = Math.max(primary.position.y + 20, Math.min(
                primary.position.y + (latestSaved.relativeY ?? 40),
                primary.position.y + primary.size.height - latestSaved.height - 20
              ));
              isProgrammaticMovingRef.current = true;
              await win.setPosition(new PhysicalPosition(fbX, fbY));
              scheduleTimeout(() => {
                isProgrammaticMovingRef.current = false;
              }, 500);
            }
          } catch (err) {
            console.error("[WidgetApp] Error handling monitors-changed:", err);
          }
        });

        const unlistenM = await win.onMoved(async (pos: any) => {
          if (cleanup) return;
          // Ignore movement events during programmatic moves or active delta dragging
          // (finishWidgetDrag persists authoritative position immediately on release).
          if (isProgrammaticMovingRef.current || isUserDraggingRef.current || dragSessionRef.current) return;

          // Reject Windows default startup cascade coordinate (64, 64) if user didn't initiate a drag
          if (pos.payload.x === 64 && pos.payload.y === 64) {
            return;
          }

          lastPendingPositionRef.x = pos.payload.x;
          lastPendingPositionRef.y = pos.payload.y;

          if (throttleTimer) return;

          throttleTimer = scheduleTimeout(async () => {
            throttleTimer = null;
            if (cleanup) return;
            if (isProgrammaticMovingRef.current || isUserDraggingRef.current || dragSessionRef.current) return;

            // User actively moved the widget: if they moved it while in fallback mode,
            // this establishes a new intentional placement.
            setFallbackPositionActive(false);

            const latestX = lastPendingPositionRef.x;
            const latestY = lastPendingPositionRef.y;
            let monName: string | undefined = undefined;
            let relX = latestX;
            let relY = latestY;
            let monLen = 1;

            try {
              const { availableMonitors, monitorFromPoint } = await import("@tauri-apps/api/window");
              const monitors = await availableMonitors();
              monLen = monitors.length;
              const mon =
                (await monitorFromPoint(latestX, latestY).catch(() => null)) ||
                monitors.find(
                  (m: any) =>
                    latestX >= m.position.x &&
                    latestX < m.position.x + m.size.width &&
                    latestY >= m.position.y &&
                    latestY < m.position.y + m.size.height
                ) ||
                monitors[0];
              if (mon) {
                monName = mon.name || undefined;
                relX = latestX - mon.position.x;
                relY = latestY - mon.position.y;
              }
            } catch {}

            saveWidgetPosition({
              x: latestX,
              y: latestY,
              width: currentSizeRef.current.width,
              height: currentSizeRef.current.height,
              monitorName: monName,
              relativeX: relX,
              relativeY: relY,
              totalMonitorsWhenSaved: monLen,
            });
          }, 500); // 500ms throttle — saves position without heavy IPC during drag
        });

        const unlistenR = await win.onResized(async (size: any) => {
          if (cleanup) return;
          if (isAutoResizingRef.current || isProgrammaticMovingRef.current) return; // Skip programmatic/DPI resize

          const scale = (await win.scaleFactor().catch(() => 1)) || 1;
          const canonicalWidth = Math.round(460 * scale);
          // User manually resized height: record manual height and keep canonical 460px logical width
          userManualHeightRef.current = size.payload.height;
          currentSizeRef.current = { width: canonicalWidth, height: size.payload.height };

          const pos = await win.outerPosition();
          let monName: string | undefined = undefined;
          let relX = pos.x;
          let relY = pos.y;
          let monLen = 1;

          try {
            const { availableMonitors, monitorFromPoint } = await import("@tauri-apps/api/window");
            const monitors = await availableMonitors();
            monLen = monitors.length;
            const mon = await monitorFromPoint(pos.x, pos.y);
            if (mon) {
              monName = mon.name || undefined;
              relX = pos.x - mon.position.x;
              relY = pos.y - mon.position.y;
            }
          } catch {}

          saveWidgetPosition({
            x: pos.x,
            y: pos.y,
            width: canonicalWidth,
            height: size.payload.height,
            monitorName: monName,
            relativeX: relX,
            relativeY: relY,
            totalMonitorsWhenSaved: monLen,
          });
        });

        let scaleReloadTimer: ReturnType<typeof setTimeout> | null = null;
        const unlistenS = await win.onScaleChanged(async () => {
          if (cleanup) return;
          // Debounce: wait 2s after last scale change before reloading
          // to avoid mid-drag reload when crossing between monitors
          if (scaleReloadTimer) clearTimeout(scaleReloadTimer);
          scaleReloadTimer = scheduleTimeout(() => {
            console.log("[WidgetApp] Scale factor settled. Reloading...");
            window.location.reload();
          }, 2000);
        });

        return [unlistenMon, unlistenM, unlistenR, unlistenS];
      } catch {
        setIsPositionInitialized(true);
        return [];
      }
    }

    unsubsPromise = initPosition();

    return () => {
      cleanup = true;
      if (unsubsPromise) {
        unsubsPromise.then((unsubs) => unsubs.forEach((unsub) => unsub())).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    safeInvoke('embed_widget_in_desktop').catch((e) => {
      console.warn('Widget pin failed:', e);
    });
  }, []);

  // ─── Flush position to disk before process death ────────
  useEffect(() => {
    const handleBeforeUnload = () => {
      // Grab current window position and flush synchronously-ish.
      // We use the pending position tracked inside the store module
      // so we don't need an async call that can't complete in time.
      flushWidgetPosition();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  const handleCreateTodoClick = useCallback(async (e: React.PointerEvent) => {
    e.stopPropagation();
    playMechanicalClick(); // Prevent widget drag behavior on button press
    console.log("Widget: handleCreateTodoClick triggered!");
    try {
       const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");

       const todoCreator = await WebviewWindow.getByLabel("todo-creator");
       console.log("Widget: Found todoCreator by label:", todoCreator);
       if (todoCreator) {
         console.log("Widget: Showing existing todoCreator window...");
         const resShow = await todoCreator.show();
         console.log("Widget: show() result:", resShow);
         const resFocus = await todoCreator.setFocus();
         console.log("Widget: setFocus() result:", resFocus);
       } else {
         console.log("Widget: todoCreator not found, instantiating new WebviewWindow...");
         const newTodoCreator = new WebviewWindow("todo-creator", {
           url: "/todo-creator",
           decorations: false,
           transparent: true,
           shadow: false,
           center: true,
           width: 640,
           height: 560,
           resizable: false,
           alwaysOnTop: true,
           skipTaskbar: true,
           title: "Todo Creator",
           visible: false,
         });
         console.log("Widget: newTodoCreator created:", newTodoCreator);
       }
    } catch (err) {
       console.error("Failed to trigger new todo from widget:", err);
    }
  }, []);



  if (loading) {
    return (
      <div className="widget-app widget-app--loading">
        <div style={{ width: '100%', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <SkeletonCard rows={2} height={58} />
          <SkeletonCard rows={2} height={58} />
          <SkeletonCard rows={1} height={46} />
        </div>
      </div>
    );
  }

  const hasOverflowHabits = scheduledHabits.length + scheduledLimiters.length > 8;

  return (
    <div
      className={`widget-app ${isFrozen ? 'widget-app--frozen' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={handlePointerUp}
      style={wallpaperUrl ? {
        backgroundImage: `url(${wallpaperUrl})`,
        backgroundSize: 'cover',
        backgroundPosition: `${cropX}% ${cropY}%`,
        backgroundColor: 'transparent',
      } : {
        backgroundColor: '#000000',
      }}
    >
      {wallpaperUrl && (
        <div
          className="widget-app__dim-overlay"
          style={{ 
            backgroundColor: `rgba(0, 0, 0, ${dimIntensity})`,
            backdropFilter: blurIntensity > 0 ? `blur(${blurIntensity}px)` : 'none',
            WebkitBackdropFilter: blurIntensity > 0 ? `blur(${blurIntensity}px)` : 'none',
          }}
        />
      )}

      <div className="widget-app__content" inert={isLocked ? true : undefined}>
        <div className="widget-app__left-panel">
          <div className="widget-app__left-tube-container">
            <SleepTube 
              isWidget
              settings={userDoc?.settings ? {
                wakeUpTime: userDoc.settings.wakeUpTime || "07:00",
                bedTime: userDoc.settings.bedTime || "23:00"
              } : undefined} 
            />
          </div>
        </div>

        <div className="widget-app__right-panel">
          <div className="widget-app__header">
            <div className="widget-app__header-left">
              <span className="widget-app__logo">[ W ]</span>
              <span className="widget-app__protocols-title">[ ACTIVE PROTOCOLS ]</span>
              <div 
                className="widget-app__header-progress" 
                title={`${completedCount}/${totalScheduled} Completed`}
              >
                <ProgressCircle 
                  completedCount={completedCount}
                  totalScheduled={totalScheduled}
                  tiny
                  size={16}
                />
              </div>
            </div>
            <button
              type="button"
              className="widget-app__add-todo t-meta"
              onPointerDown={handleCreateTodoClick}
              disabled={isLocked}
              title={isLocked ? "Resolve your 5/5 strike lockout to add new todos" : "Open quick todo creator"}
              aria-label={isLocked ? "Add todo disabled during strike lockout" : "Add todo"}
              style={isLocked ? { opacity: 0.35, cursor: 'not-allowed' } : undefined}
            >
              [ + TODO ]
            </button>
          </div>

          <div className={`widget-app__habits-scroll ${hasOverflowHabits ? 'scroll-fade-y' : ''}`}>
            <WidgetHabitList
              today={today}
              scheduledHabits={scheduledHabits}
              scheduledLimiters={scheduledLimiters}
              todayLog={todayLog}
              periodLogs={periodLogs}
              weeklyResetDay={userDoc?.settings?.weeklyResetDay ?? 1}
              onComplete={completeHabit}
              onUndo={undoHabit}
              onHideHabit={hideHabit}
              onRestoreHidden={restoreHiddenHabits}
              hiddenCount={hiddenHabitIds.length}
              isFrozen={isFrozen}
              isLocked={isLocked}
            />
          </div>

          <div className="widget-app__stats-section">
            <StatsDeck
              completedCount={completedCount}
              totalScheduled={totalScheduled}
              strikeCount={strikeCount}
              strikeSystemEnabled={strikeSystemEnabled}
              globalStreak={globalStreak}
              weeklyCompletions={weeklyCompletions}
            />
          </div>

          <div className="widget-app__clock-container">
            <WidgetClock />
          </div>
        </div>
      </div>

      {isLocked && (
        <div className="widget-app__lockout">
          <div className="widget-app__lockout-vignette" />
          <div className="widget-app__lockout-body">
            <div className="widget-app__lockout-icon-ring">
              <ShieldAlert size={34} strokeWidth={2} />
            </div>
            <div className="widget-app__lockout-title t-display">
              [ SYSTEM LOCKED ]
            </div>
            <div className="widget-app__lockout-status t-label">
              5/5 STRIKES ACCRUED
            </div>
            <div className="widget-app__lockout-desc t-meta">
              ALL HABIT TRACKING IS SUSPENDED UNTIL YOU RESOLVE THIS LOCKOUT.
            </div>
            <button
              type="button"
              className="widget-app__lockout-btn t-label"
              onClick={async (e) => {
                e.stopPropagation();
                playMechanicalClick();
                try {
                  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
                  const main = await WebviewWindow.getByLabel('main');
                  if (main) {
                    await main.show();
                    await main.setFocus();
                  } else {
                    const newMain = new WebviewWindow('main', {
                      url: '/',
                      decorations: false,
                      title: 'W Command Center',
                      width: 1024,
                      height: 768,
                      minWidth: 800,
                      minHeight: 600,
                    });
                    await newMain.show();
                    await newMain.setFocus();
                  }
                } catch (err) {
                  console.error('Failed to restore or recreate main window:', err);
                }
              }}
            >
              [ RESOLVE LOCKOUT ]
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function parseColorToRgb(color: string): string | null {
  if (!color) return null;
  const trimmed = color.trim().toLowerCase();
  
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return !isNaN(r) && !isNaN(g) && !isNaN(b) ? `${r}, ${g}, ${b}` : null;
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return !isNaN(r) && !isNaN(g) && !isNaN(b) ? `${r}, ${g}, ${b}` : null;
    }
  }

  if (trimmed.startsWith('rgb')) {
    const matches = trimmed.match(/rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (matches && matches.length >= 4) {
      return `${matches[1]}, ${matches[2]}, ${matches[3]}`;
    }
  }

  if (trimmed.startsWith('hsl')) {
    const matches = trimmed.match(/hsla?\((\d+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%/);
    if (matches && matches.length >= 4) {
      const h = parseInt(matches[1], 10) / 360;
      const s = parseFloat(matches[2]) / 100;
      const l = parseFloat(matches[3]) / 100;
      
      let r = l, g = l, b = l;
      if (s !== 0) {
        const hue2rgb = (p: number, q: number, t: number) => {
          if (t < 0) t += 1;
          if (t > 1) t -= 1;
          if (t < 1/6) return p + (q - p) * 6 * t;
          if (t < 1/2) return q;
          if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
          return p;
        };
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        r = hue2rgb(p, q, h + 1/3);
        g = hue2rgb(p, q, h);
        b = hue2rgb(p, q, h - 1/3);
      }
      return `${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}`;
    }
  }

  return null;
}
