// ─── useLockdown Hook ────────────────────────────────────────────
// Listens for `lockdown-block` / `lockdown-unblock` / `lockdown-expired` events from Rust
// through a single ref-counted coordinator so Layout + LockdownPage never duplicate listeners or timers.

import { useState, useEffect, useCallback, useRef } from "react";
import { useAuthContext } from "../../auth/context";
import { db, doc, onSnapshot } from "../../../shared/config/firebase";
import {
  getLockdownState,
  activateLockdown,
  deactivateLockdown,
  resumeLockdownIfActive,
  updateSchedules,
  syncActiveLockdownState,
  handleLockdownExpired,
  getActiveSchedules,
} from "../services/lockdownService";
import { LockdownState, DEFAULT_LOCKDOWN_STATE, LockdownSchedule } from "../types";
import { isTauri } from "../../../shared/utils/tauri";

interface UseLockdownOptions {
  /** Set false in Layout shell so 1Hz timer ticks don't re-render the entire app every second. */
  trackTimer?: boolean;
}

interface UseLockdownReturn {
  state: LockdownState;
  isActive: boolean;
  isScheduleActive: boolean;
  timeRemaining: number | null;
  activate: (blocklist: string[], duration: number | null) => Promise<void>;
  deactivate: () => Promise<void>;
  reload: () => Promise<void>;
  loading: boolean;
  schedules: LockdownSchedule[];
  saveSchedules: (schedules: LockdownSchedule[]) => Promise<void>;
}

// ─── Shared Singleton Native Coordinator ──────────────────────────
// Ensures only ONE set of Tauri event listeners and ONE 15s sync interval run for the active user.

let coordinatorUid: string | null = null;
let coordinatorRefs = 0;
let coordinatorCleanup: (() => void) | null = null;
let overlayOpQueue: Promise<void> = Promise.resolve();

function startCoordinator(uid: string): () => void {
  if (coordinatorUid === uid && coordinatorCleanup) {
    coordinatorRefs += 1;
    return () => releaseCoordinator(uid);
  }

  if (coordinatorCleanup) {
    coordinatorCleanup();
    coordinatorCleanup = null;
  }

  coordinatorUid = uid;
  coordinatorRefs = 1;

  let active = true;
  const cleanups: Array<() => void> = [];

  resumeLockdownIfActive(uid).catch(console.error);
  const syncInterval = setInterval(() => {
    syncActiveLockdownState(uid).catch(console.error);
  }, 15_000);
  cleanups.push(() => clearInterval(syncInterval));

  if (isTauri()) {
    (async () => {
      try {
        const [{ listen }, { WebviewWindow }, { PhysicalPosition, PhysicalSize }] = await Promise.all([
          import("@tauri-apps/api/event"),
          import("@tauri-apps/api/webviewWindow"),
          import("@tauri-apps/api/dpi"),
        ]);

        if (!active) return;

        const queueOverlayOp = (fn: () => Promise<void>) => {
          overlayOpQueue = overlayOpQueue
            .then(async () => {
              if (!active) return;
              await fn();
            })
            .catch((err) => {
              console.error("[lockdown] Overlay op error:", err);
            });
        };

        const unsubBlock = await listen<{
          app_title: string;
          matched_rule: string;
          pid: number;
          hwnd?: number;
          is_browser?: boolean;
          x: number;
          y: number;
          width: number;
          height: number;
        }>("lockdown-block", (event) => {
          if (!active) return;
          const { x, y, width, height } = event.payload;
          queueOverlayOp(async () => {
            const overlay = await WebviewWindow.getByLabel("block-overlay");
            if (!overlay) {
              console.error("[lockdown] block-overlay window missing");
              return;
            }
            if (
              !Number.isFinite(x) ||
              !Number.isFinite(y) ||
              !Number.isFinite(width) ||
              !Number.isFinite(height)
            ) {
              console.warn("[lockdown] Ignoring invalid overlay geometry:", event.payload);
              return;
            }
            const safeW = Math.max(200, width);
            const safeH = Math.max(100, height);
            await overlay.setPosition(new PhysicalPosition(x, y));
            await overlay.setSize(new PhysicalSize(safeW, safeH));
            await overlay.show();
            await overlay.setFocus();
          });
        });

        const unsubUnblock = await listen("lockdown-unblock", () => {
          if (!active) return;
          queueOverlayOp(async () => {
            const overlay = await WebviewWindow.getByLabel("block-overlay");
            if (overlay) {
              await overlay.hide();
            }
          });
        });

        const unsubExpired = await listen("lockdown-expired", () => {
          if (!active) return;
          console.log("[lockdown] Received expired event from Rust. Re-syncing expiration / >24h re-arm.");
          handleLockdownExpired(uid).catch(console.error);
        });

        if (active) {
          cleanups.push(unsubBlock, unsubUnblock, unsubExpired);
        } else {
          unsubBlock();
          unsubUnblock();
          unsubExpired();
        }
      } catch (err) {
        console.error("[lockdown] Failed to setup listeners:", err);
      }
    })();
  }

  coordinatorCleanup = () => {
    active = false;
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      try {
        fn?.();
      } catch {
        /* ignore cleanup errors */
      }
    }
    coordinatorUid = null;
    coordinatorCleanup = null;
  };

  return () => releaseCoordinator(uid);
}

function releaseCoordinator(uid: string): void {
  if (coordinatorUid !== uid) return;
  coordinatorRefs = Math.max(0, coordinatorRefs - 1);
  if (coordinatorRefs === 0 && coordinatorCleanup) {
    coordinatorCleanup();
  }
}

export function useLockdown(options?: UseLockdownOptions): UseLockdownReturn {
  const trackTimer = options?.trackTimer ?? true;
  const { user } = useAuthContext();
  const userId = user?.uid ?? null;
  const [state, setState] = useState<LockdownState>({ ...DEFAULT_LOCKDOWN_STATE });
  const [timeRemaining, setTimeRemaining] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // ── Reactive DB listener on user.lockdown ──────────────────────
  useEffect(() => {
    if (!userId) {
      setState({ ...DEFAULT_LOCKDOWN_STATE });
      setLoading(false);
      return;
    }

    setLoading(true);
    const userRef = doc(db, "users", userId);
    const unsubscribe = onSnapshot(
      userRef,
      (snap) => {
        if (!isMountedRef.current) return;
        if (snap.exists()) {
          const data = snap.data();
          setState((data?.lockdown ?? { ...DEFAULT_LOCKDOWN_STATE }) as LockdownState);
        } else {
          setState({ ...DEFAULT_LOCKDOWN_STATE });
        }
        setLoading(false);
      },
      () => {
        if (isMountedRef.current) {
          setLoading(false);
        }
      }
    );

    return () => unsubscribe();
  }, [userId]);

  // ── Manual reload helper ───────────────────────────────────────
  const reload = useCallback(async () => {
    if (!userId) return;
    try {
      const lockdownState = await getLockdownState(userId);
      if (isMountedRef.current) {
        setState(lockdownState);
        setLoading(false);
      }
    } catch {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [userId]);

  // ── Actions ────────────────────────────────────────────────────
  const activateHandler = useCallback(
    async (blocklist: string[], duration: number | null) => {
      await activateLockdown(blocklist, duration);
      await reload();
    },
    [reload]
  );

  const deactivateLockdownHandler = useCallback(async () => {
    await deactivateLockdown(userId ?? undefined);
    setTimeRemaining(null);
    await reload();
  }, [userId, reload]);

  // ── Attach shared native coordinator ───────────────────────────
  useEffect(() => {
    if (!userId) return;
    return startCoordinator(userId);
  }, [userId]);

  // ── Countdown timer (only when trackTimer is enabled) ──────────
  const remainingSecondsRef = useRef<number | null | undefined>(undefined);
  const currentRemainingRef = useRef<number | null>(null);
  const lastTickRef = useRef<number>(Date.now());
  const lastSaveRef = useRef<number>(Date.now());

  useEffect(() => {
    remainingSecondsRef.current = state.remainingSeconds;
  }, [state.remainingSeconds]);

  useEffect(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    if (
      !trackTimer ||
      !state.active ||
      state.duration === null ||
      state.duration === undefined ||
      !Number.isFinite(state.duration) ||
      state.duration < 0
    ) {
      setTimeRemaining(null);
      return;
    }

    const computeInitial = (): number => {
      if (state.startedAt != null && state.duration !== null && state.duration !== undefined) {
        const elapsedSecs = Math.floor((Date.now() - state.startedAt) / 1000);
        return Math.max(0, state.duration * 60 - elapsedSecs);
      }
      return remainingSecondsRef.current ?? state.remainingSeconds ?? state.duration! * 60;
    };

    const initialSecs = computeInitial();
    setTimeRemaining(initialSecs);
    currentRemainingRef.current = initialSecs;

    lastTickRef.current = Date.now();
    lastSaveRef.current = Date.now();

    let cancelled = false;

    const tick = async () => {
      if (cancelled) return;
      const now = Date.now();
      const diff = now - lastTickRef.current;
      lastTickRef.current = now;

      if (currentRemainingRef.current === null) return;

      // Only negative wall-clock jumps are unambiguous tampering.
      // Positive jumps legitimately occur on OS sleep/hibernate or CPU stalls even while visible.
      const isNegativeJump = diff < -30000;
      const isPositiveJump = diff > 30000;
      const isTampering = isNegativeJump;

      if (isPositiveJump && !isNegativeJump) {
        // Keep counting monotonically instead of penalizing wake-from-sleep or jumping ahead
        currentRemainingRef.current = Math.max(0, currentRemainingRef.current - 1);
        setTimeRemaining(currentRemainingRef.current);
        return;
      }

      if (isTampering) {
        console.warn("[lockdown] System clock tampering detected!", diff);
        const penaltySecs = 15 * 60;
        const penaltyMins = penaltySecs / 60;
        const newSecs = currentRemainingRef.current + penaltySecs;
        currentRemainingRef.current = newSecs;
        setTimeRemaining(newSecs);

        window.dispatchEvent(
          new CustomEvent("w:toast", {
            detail: "⚠️ CLOCK TAMPERING DETECTED: +15 MIN PENANCE APPLIED.",
          })
        );

        const nextDuration =
          state.startedAt != null
            ? state.duration! + penaltyMins
            : Math.ceil(newSecs / 60);

        if (userId) {
          const { updateDoc } = await import("../../../shared/config/firebase");
          if (cancelled) return;
          const patch: Record<string, unknown> = {
            "lockdown.remainingSeconds": newSecs,
            "lockdown.duration": nextDuration,
          };
          if (state.startedAt == null) {
            patch["lockdown.startedAt"] = now;
          }
          await updateDoc(doc(db, "users", userId), patch).catch(console.error);
          if (cancelled) return;
        }

        if (isTauri()) {
          try {
            const { invoke } = await import("@tauri-apps/api/core");
            if (cancelled) return;
            invoke("update_lockdown_remaining", { remainingSecs: newSecs }).catch(console.error);
          } catch {}
        }
        return;
      }

      const elapsedSecs = document.hidden && diff > 0
        ? Math.max(1, Math.round(diff / 1000))
        : 1;

      const newSecs = Math.max(0, currentRemainingRef.current - elapsedSecs);
      currentRemainingRef.current = newSecs;
      setTimeRemaining(newSecs);

      if (newSecs <= 0) {
        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
        if (isTauri()) {
          console.log("[lockdown] Timer reached 0, syncing expiration.");
          syncActiveLockdownState(userId ?? undefined).catch(console.error);
        } else {
          deactivateLockdownHandler();
        }
        return;
      }

      if (now - lastSaveRef.current >= 10000 && userId) {
        lastSaveRef.current = now;
        const { updateDoc } = await import("../../../shared/config/firebase");
        if (cancelled) return;
        updateDoc(doc(db, "users", userId), {
          "lockdown.remainingSeconds": newSecs,
        }).catch(console.error);
      }
    };

    timerRef.current = setInterval(tick, 1000);

    return () => {
      cancelled = true;
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [trackTimer, state.active, state.duration, state.startedAt, userId, deactivateLockdownHandler]);

  const [isScheduleActive, setIsScheduleActive] = useState(() =>
    getActiveSchedules(state.schedules ?? []).length > 0
  );

  useEffect(() => {
    const evaluate = () => {
      if (!isMountedRef.current) return;
      setIsScheduleActive(getActiveSchedules(state.schedules ?? []).length > 0);
    };
    evaluate();
    const interval = setInterval(evaluate, 15_000);
    return () => clearInterval(interval);
  }, [state.schedules]);

  const saveSchedules = useCallback(
    async (nextSchedules: LockdownSchedule[]) => {
      // Optimistically reflect schedule update immediately in UI while persisting/syncing
      setState((prev) => ({ ...prev, schedules: nextSchedules }));
      await updateSchedules(nextSchedules);
      await reload();
    },
    [reload]
  );

  return {
    state,
    isActive: state.active,
    isScheduleActive,
    timeRemaining,
    activate: activateHandler,
    deactivate: deactivateLockdownHandler,
    reload,
    loading,
    schedules: state.schedules ?? [],
    saveSchedules,
  };
}
