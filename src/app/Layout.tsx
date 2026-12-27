import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useLocation, useNavigate, useOutlet } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Sidebar } from "../shared/components/Sidebar/Sidebar";
import { Topbar } from "../shared/components/Topbar/Topbar";
import { MobileNav } from "../shared/components/MobileNav/MobileNav";
import { CommandPalette } from "../shared/components/CommandPalette/CommandPalette";
import { LockoutOverlay } from "../features/strikes/components/LockoutOverlay";
import { PunishmentModal } from "../features/strikes/components/PunishmentModal";
import { StrikeWarningToast } from "../features/strikes/components/StrikeWarningToast";
import { WelcomeBack } from "../features/freeze/components/WelcomeBack";
import { useStrikes } from "../features/strikes/hooks/useStrikes";
import { applyPunishment } from "../features/strikes/services/punishmentService";
import { processGap, GapProcessorResult } from "../features/strikes/services/gapProcessor";
import { PunishmentChoice } from "../features/strikes/types";
import { useKeyboardShortcuts } from "../shared/hooks/useKeyboardShortcuts";

import { useAuthContext } from "../features/auth/context";
import { OnboardingFlow } from "../features/auth/components/OnboardingFlow";
import { VaultUnlockModal } from "../features/auth/components/VaultUnlockModal";
import { persistVaultDek } from "../shared/utils/noteCrypto";
import { getStoredVaultEnvelope } from "../shared/utils/encryptionPolicy";
import type { VaultEnvelopeV1 } from "../shared/utils/vaultCrypto";
import { UserProvider, useUserStore } from "../shared/stores/userStore";
import { db, collection, query, where, onSnapshot } from "../shared/config/firebase";
import { User } from "../shared/types";
import { Habit } from "../features/habits/types";
import { Todo } from "../features/todos/types";
import { getHabits } from "../features/habits/services/habitService";
import { isHabitWithinActiveWindow } from "../features/habits/utils/scheduleEngine";

import { completeHabit } from "../features/habits/services/logService";
import { getToday, getMsUntilBackup } from "../shared/utils/dateUtils";
import { isTauri } from "../shared/utils/tauri";
import { useNotifications } from "../shared/hooks/useNotifications";
import { getLocalWallpaper } from "../shared/utils/storageUtils";
import { UpdateHUD } from "../features/updater/components/UpdateHUD";
import { initUpdater } from "../features/updater/hooks/useUpdateManager";
import { useToast } from "../shared/components/Toast/Toast";
import { useLockdown } from "../features/lockdown/hooks/useLockdown";
import { useDeviceContext } from "../shared/hooks/useDeviceContext";
import { MobileLayout } from "../mobile/layout/MobileLayout";
import "./Layout.css";

// Freeze the matched child route element on mount so exit transitions never flash the incoming route
function FrozenOutlet({ context }: { context: { userDoc: User | null; gapResult: GapProcessorResult | null } }) {
  const outlet = useOutlet(context);
  const [frozen] = useState(outlet);
  return frozen;
}

function hexToRgbString(hex: string): string | null {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `${r}, ${g}, ${b}`;
}

function applyAccentColorVars(color: string) {
  document.documentElement.style.setProperty("--accent", color);
  const rgb = hexToRgbString(color);
  if (rgb) {
    document.documentElement.style.setProperty("--accent-rgb", rgb);
  }
}

// ─── Startup phases ──────────────────────────────────────────────
type StartupPhase =
  | "loading"       // Fetching user doc
  | "onboarding"    // First-time user
  | "processing"    // Running gap processor
  | "welcome_back"  // Auto-freeze triggered, showing WelcomeBack
  | "ready";        // Normal operation

function LayoutInner() {
  const { isMobile } = useDeviceContext();
  const { user } = useAuthContext();
  const userStore = useUserStore();
  const navigate = useNavigate();
  const location = useLocation();
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [isNavDrawerOpen, setIsNavDrawerOpen] = useState(false);
  const [userDoc, setUserDoc] = useState<User | null>(null);
  const [phase, setPhase] = useState<StartupPhase>("loading");
  const [driveRestoreError, setDriveRestoreError] = useState(false);
  const [driveRestoreRetryKey, setDriveRestoreRetryKey] = useState(0);
  const [vaultUnlockEnvelope, setVaultUnlockEnvelope] = useState<VaultEnvelopeV1 | null>(null);
  const [showPunishment, setShowPunishment] = useState(false);
  const gapProcessorPromiseRef = useRef<Promise<{ result: GapProcessorResult | null; frozenSince: string | null; nextUserDoc: User | null }> | null>(null);
  const quitInFlightRef = useRef(false);
  const rolloverInFlightRef = useRef(false);
  const lastRolloverDateRef = useRef<string | null>(null);

  // Close navigation drawer on page navigation or Escape
  useEffect(() => {
    setIsNavDrawerOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isNavDrawerOpen) {
        setIsNavDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isNavDrawerOpen]);

  // Pause background animations while main window is hidden in tray or minimized
  useEffect(() => {
    let active = true;
    let unlistenVis: (() => void) | undefined;

    const applyHiddenState = (hidden: boolean) => {
      if (hidden) {
        document.body.classList.add("window-hidden");
      } else {
        document.body.classList.remove("window-hidden");
      }
    };

    const syncFromDocument = () => {
      applyHiddenState(document.hidden);
    };

    document.addEventListener("visibilitychange", syncFromDocument);

    if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
      Promise.all([
        import("@tauri-apps/api/window"),
        import("@tauri-apps/api/event"),
      ])
        .then(async ([{ getCurrentWindow }, { listen }]) => {
          if (!active) return;
          const visible = await getCurrentWindow().isVisible().catch(() => true);
          if (active) applyHiddenState(!visible || document.hidden);
          const unsub = await listen<boolean>("window-visibility", (event) => {
            if (active) applyHiddenState(!event.payload);
          });
          if (active) {
            unlistenVis = unsub;
          } else {
            unsub();
          }
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", syncFromDocument);
      document.body.classList.remove("window-hidden");
      if (unlistenVis) unlistenVis();
    };
  }, []);

  // Freeze / WelcomeBack state
  const [frozenSince, setFrozenSince] = useState<string | null>(null);
  const [gapResult, setGapResult] = useState<GapProcessorResult | null>(null);

  // Command Palette data
  const [paletteHabits, setPaletteHabits] = useState<Habit[]>([]);
  const [paletteTodos, setPaletteTodos] = useState<Todo[]>([]);

  const { strikes, isLocked } = useStrikes();
  const { isActive: isLockdownActive, isScheduleActive } = useLockdown({ trackTimer: false });
  useNotifications();

  // Close command palette if lockout activates
  useEffect(() => {
    if (isLocked && commandPaletteOpen) {
      setCommandPaletteOpen(false);
    }
  }, [isLocked, commandPaletteOpen]);

  // ── Phase 1: Load user doc (delegates to UserStore) ────────────
  useEffect(() => {
    if (userStore.loading) return;

    const doc = userStore.userDoc;
    if (doc) {
      setUserDoc(doc);
      applyAccentColorVars(doc.aesthetics?.desktop?.accentColor ?? "#5B8DEF");
      
      // Dim and Blur intensity
      const dimStr = (doc.aesthetics?.desktop?.dimIntensity ?? 0.2).toString();
      const blurStr = `${doc.aesthetics?.desktop?.blurIntensity ?? 0}px`;
      document.documentElement.style.setProperty("--app-wallpaper-dim", dimStr);
      document.documentElement.style.setProperty("--app-wallpaper-blur", blurStr);

      // Low Graphics Mode
      if (doc.settings?.lowGraphicsMode) {
        document.body.classList.add("low-graphics");
      } else {
        document.body.classList.remove("low-graphics");
      }

      // Self-healing: If strike system is disabled, purge any lingering strikes from local state
      if (doc.settings?.strikeSystemEnabled === false && (doc.strikes?.current ?? 0) > 0) {
        import("../features/strikes/services/strikeService").then(({ resetStrikes }) => {
          resetStrikes().catch(() => {});
        });
      }

      // Self-healing: If an auto_absence freeze was triggered on this device, but lastActiveDate is newer
      // than or equal to the freeze start date, it is a false freeze from a dormant browser. Deactivate immediately.
      if (
        doc.freeze?.active === true &&
        doc.freeze?.reason === "auto_absence" &&
        doc.lastActiveDate &&
        doc.freeze?.startDate &&
        doc.lastActiveDate >= doc.freeze.startDate
      ) {
        import("../features/freeze/services/freezeService").then(({ deactivateFreeze }) => {
          deactivateFreeze().catch(() => {});
        });
      }

      setDriveRestoreError(false);
      if (phase === "loading" || phase === "onboarding") {
        setPhase("processing");
      }
    } else if (user && phase === "loading") {
      let cancelled = false;
      const isDriveLinked = localStorage.getItem("driveLinked") === "true";
      if (isDriveLinked) {
        // Give cloud sync an explicit chance to pull before assuming this account is brand new.
        // On transient network/auth error, show a retry screen instead of overwriting via onboarding.
        setDriveRestoreError(false);
        Promise.all([
          import("../shared/services/localDb"),
          import("../features/auth/services/userService"),
        ])
          .then(async ([{ pullAndMergeFromGoogleDrive }, { getUserDoc }]) => {
            if (cancelled) return;
            try {
              const pulled = await pullAndMergeFromGoogleDrive(true);
              if (cancelled) return;
              const refreshedDoc = await getUserDoc(user.uid);
              if (cancelled) return;
              if (refreshedDoc) {
                setUserDoc(refreshedDoc);
                userStore.setUserDoc(refreshedDoc);
                setDriveRestoreError(false);
                setPhase("processing");
                return;
              }
              if (!pulled) {
                const pendingEnvelope = getStoredVaultEnvelope(user.uid);
                if (pendingEnvelope) {
                  setVaultUnlockEnvelope(pendingEnvelope);
                  return;
                }
                setDriveRestoreError(true);
                return;
              }
            } catch (e) {
              console.warn("[Layout] Drive pull failed:", e);
              if (!cancelled) setDriveRestoreError(true);
              return;
            }
            if (!cancelled) setPhase("onboarding");
          })
          .catch((e) => {
            console.warn("[Layout] Drive restore import failed:", e);
            if (!cancelled) setDriveRestoreError(true);
          });
      } else {
        setPhase("onboarding");
      }
      return () => {
        cancelled = true;
      };
    }
  }, [user, userStore.loading, userStore.userDoc, phase, driveRestoreRetryKey]);

  // ── Apply Desktop Wallpaper (Local cache) ──────────────────────
  useEffect(() => {
    async function applyWallpaper() {
      try {
        const desktopUrl = await getLocalWallpaper("desktop");
        if (desktopUrl) {
          document.documentElement.style.setProperty("--app-wallpaper", `url('${desktopUrl}')`);
        } else {
          document.documentElement.style.removeProperty("--app-wallpaper");
        }
      } catch {
        document.documentElement.style.removeProperty("--app-wallpaper");
      }
    }

    applyWallpaper();

    const channel = new BroadcastChannel('w_channel');
    channel.onmessage = (e) => {
      if (e.data?.type === 'WALLPAPER_CHANGED') {
        applyWallpaper();
      }
    };

    window.addEventListener("wallpaper-changed", applyWallpaper);
    return () => {
      channel.close();
      window.removeEventListener("wallpaper-changed", applyWallpaper);
    };
  }, []);

  // ── Z-Order Enforcer: Main Window Pull-Up ───────────────────────
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let unsubPromise: Promise<() => void> | null = null;
    async function setupZOrderEnforcer() {
      try {
        const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
        const mainWin = getCurrentWebviewWindow();
        if (mainWin.label === "main") {
          const unsub = await mainWin.onFocusChanged(async ({ payload: focused }) => {
            if (!active) return;
            if (focused) {
              await mainWin.setFocus();
            }
          });
          return unsub;
        }
      } catch { /* Not in Tauri */ }
      return () => {};
    }
    unsubPromise = setupZOrderEnforcer();
    return () => {
      active = false;
      if (unsubPromise) {
        unsubPromise.then((unsub) => unsub()).catch(() => {});
      }
    };
  }, []);

  // ── Initialize global toasts ─────────────────────────────────
  const { showToast } = useToast();
  const lastSessionExpiredToastRef = useRef<number>(0);
  
  useEffect(() => {


    // Initialize the updater once globally
    initUpdater();

    // Request persistent storage in Chromium / WebView2 to prevent cache eviction
    if (typeof navigator !== "undefined" && navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().then((persistent) => {
        if (persistent) {
          console.info("[Storage] Persistent storage granted.");
        }
      }).catch(() => {});
    }

    const handleSessionExpired = () => {
      if (localStorage.getItem("driveLinked") !== "true") return;
      const now = Date.now();
      // Cooldown: at most once every 30 minutes to prevent repetitive audio or toast popups
      if (now - lastSessionExpiredToastRef.current < 30 * 60 * 1000) return;
      lastSessionExpiredToastRef.current = now;
      showToast("[ GOOGLE DRIVE SESSION EXPIRED — PLEASE RE-LINK ]");
    };

    // ToastProvider already owns the single window 'w:toast' listener.
    window.addEventListener('w:gdrive-session-expired', handleSessionExpired);
    return () => {
      window.removeEventListener('w:gdrive-session-expired', handleSessionExpired);
    };
  }, [showToast]);

  // Keep a ref of userDoc to avoid restarting/cancelling the gap processor on document updates
  const userDocRef = useRef(userDoc);
  userDocRef.current = userDoc;

  // ── Phase 2: Run gap processor (reuses in-flight promise across StrictMode remounts) ──
  useEffect(() => {
    if (phase !== "processing") {
      gapProcessorPromiseRef.current = null;
      return;
    }

    let cancelled = false;

    if (!gapProcessorPromiseRef.current) {
      gapProcessorPromiseRef.current = (async () => {
        try {
          let currentUserDoc = userDocRef.current;
          if (!currentUserDoc) {
            console.warn("[Layout] No userDoc available for gap processor");
            return { result: null, frozenSince: null, nextUserDoc: null };
          }

          // Eagerly pull and merge from Google Drive before calculating missed days
          const isLinked = localStorage.getItem("driveLinked") === "true";
          if (isLinked) {
            try {
              const { getValidAccessToken } = await import("../shared/services/googleDriveService");
              const token = await getValidAccessToken();
              if (!token) {
                console.warn(
                  "[Layout] Pre-gap Google Drive sync failed or session expired. Bypassing gap processor to prevent false auto-freeze on stale multi-device cache."
                );
                return { result: null, frozenSince: null, nextUserDoc: currentUserDoc };
              }

              const { pullAndMergeFromGoogleDrive } = await import("../shared/services/localDb");
              const syncSuccess = await pullAndMergeFromGoogleDrive(true);
              if (syncSuccess) {
                const reloadedDoc = await userStore.reload();
                if (reloadedDoc) {
                  currentUserDoc = reloadedDoc;

                  // Self-healing: if remote sync proved active state on another device, clear false auto_absence freeze
                  if (
                    currentUserDoc.freeze?.active === true &&
                    currentUserDoc.freeze?.reason === "auto_absence" &&
                    currentUserDoc.lastActiveDate &&
                    currentUserDoc.freeze?.startDate &&
                    currentUserDoc.lastActiveDate >= currentUserDoc.freeze.startDate
                  ) {
                    try {
                      const { deactivateFreeze } = await import("../features/freeze/services/freezeService");
                      await deactivateFreeze();
                      const postFreezeDoc = await userStore.reload();
                      if (postFreezeDoc) {
                        currentUserDoc = postFreezeDoc;
                      }
                    } catch {}
                  }
                }
              }
            } catch (syncErr) {
              console.warn("[Layout] Pre-gap Google Drive sync failed:", syncErr);
              return { result: null, frozenSince: null, nextUserDoc: currentUserDoc };
            }
          }

          const dailyResetTime = currentUserDoc.settings?.dailyResetTime;
          const today = getToday(undefined, dailyResetTime);
          lastRolloverDateRef.current = today;
          const result = await processGap(currentUserDoc.lastActiveDate, today);

          return {
            result,
            frozenSince: result.autoFreezeTriggered && result.frozenSince ? result.frozenSince : null,
            nextUserDoc: currentUserDoc,
          };
        } catch (err) {
          console.error("Gap processor error:", err);
          return { result: null, frozenSince: null, nextUserDoc: null };
        }
      })();
    }

    gapProcessorPromiseRef.current.then(({ result, frozenSince: fs, nextUserDoc }) => {
      if (cancelled) return;
      if (nextUserDoc) setUserDoc(nextUserDoc);
      if (result) setGapResult(result);
      if (fs) {
        setFrozenSince(fs);
        setPhase("welcome_back");
      } else {
        setPhase("ready");
      }
    });

    return () => {
      cancelled = true;
    };
  }, [phase]);

  // ── Phase 3: Launch sticky overlay + widget windows ────────────
  useEffect(() => {
    if (phase !== "ready" || !isTauri()) return;

    let active = true;
    let unlistenScale: (() => void) | null = null;
    let unlistenMonitors: (() => void) | null = null;
    let monitorPollInterval: number | null = null;
    let scaleDebounce: ReturnType<typeof setTimeout> | null = null;
    let widgetShowTimer: ReturnType<typeof setTimeout> | null = null;
    let widgetEmbedTimer: ReturnType<typeof setTimeout> | null = null;
    let stickyLaunchInFlight: Promise<void> | null = null;
    let widgetLaunchInFlight: Promise<void> | null = null;
    let tauriStickyUnsubs: Array<() => void> = [];

    async function launchStickyOverlay() {
      if (stickyLaunchInFlight) return stickyLaunchInFlight;
      stickyLaunchInFlight = (async () => {
        try {
          const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
          const { availableMonitors } = await import("@tauri-apps/api/window");
          const { PhysicalPosition, PhysicalSize } = await import("@tauri-apps/api/dpi");
          if (!active) return;

          let minX = 0;
          let minY = 0;
          let maxX = 800;
          let maxY = 600;

          try {
            const monitors = await availableMonitors();
            if (monitors && monitors.length > 0) {
              minX = Math.min(...monitors.map((m) => m.position.x));
              minY = Math.min(...monitors.map((m) => m.position.y));
              maxX = Math.max(...monitors.map((m) => m.position.x + m.size.width));
              maxY = Math.max(...monitors.map((m) => m.position.y + m.size.height));
            }
          } catch (err) {
            console.error("Failed to query available monitors:", err);
          }

          const width = maxX - minX;
          const height = maxY - minY;
          if (!active || width <= 0 || height <= 0) return;

          const existing = await WebviewWindow.getByLabel("sticky-overlay");
          if (!active) return;

          if (existing) {
            try {
              const [curPos, curSize, visible] = await Promise.all([
                existing.outerPosition(),
                existing.outerSize(),
                existing.isVisible(),
              ]);
              if (curPos.x !== minX || curPos.y !== minY) {
                await existing.setPosition(new PhysicalPosition(minX, minY));
              }
              if (curSize.width !== width || curSize.height !== height) {
                await existing.setSize(new PhysicalSize(width, height));
              }
              if (!visible) {
                await existing.show();
              }
            } catch (e) {
              console.error("Failed to sync existing overlay:", e);
            }
            return;
          }

          const overlay = new WebviewWindow("sticky-overlay", {
            title: "Sticky Notes",
            url: "/sticky-canvas",
            decorations: false,
            transparent: true,
            shadow: false,
            maximized: false,
            skipTaskbar: true,
            visible: false,
            parent: null as any,
            focusable: false,
            focus: false,
            alwaysOnTop: false,
          });

          overlay.once("tauri://error", () => {
            console.error("Failed to create sticky overlay");
          });

          try {
            await overlay.setPosition(new PhysicalPosition(minX, minY));
            await overlay.setSize(new PhysicalSize(width, height));
          } catch (e) {
            console.error("Failed to size/position new overlay:", e);
          }

          if (active) await overlay.show();
        } catch {
          // Not running in Tauri
        } finally {
          stickyLaunchInFlight = null;
        }
      })();
      return stickyLaunchInFlight;
    }

    async function syncStickyOverlayBoundsIfOpen() {
      if (!active) return;
      try {
        const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
        const existing = await WebviewWindow.getByLabel("sticky-overlay");
        if (existing && active) {
          await launchStickyOverlay();
        }
      } catch {
        // Not in Tauri
      }
    }

    async function launchWidget() {
      if (widgetLaunchInFlight) return widgetLaunchInFlight;
      widgetLaunchInFlight = (async () => {
        try {
          const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
          let existing = await WebviewWindow.getByLabel("widget");
          for (let i = 0; i < 5 && !existing && active; i++) {
            await new Promise((r) => setTimeout(r, 100));
            existing = await WebviewWindow.getByLabel("widget");
          }
          if (!active) return;

          if (existing) {
            if (widgetShowTimer) clearTimeout(widgetShowTimer);
            widgetShowTimer = setTimeout(async () => {
              if (!active) return;
              try {
                const current = await WebviewWindow.getByLabel("widget");
                if (current && !(await current.isVisible())) {
                  await current.show();
                }
              } catch {}
            }, 800);
          } else {
            const widget = new WebviewWindow("widget", {
              title: "Widget",
              url: "/widget",
              decorations: false,
              transparent: true,
              shadow: false,
              width: 460,
              height: 620,
              minWidth: 300,
              minHeight: 400,
              maxWidth: 800,
              maxHeight: 900,
              skipTaskbar: true,
              visible: true,
              parent: null as any,
              focusable: false,
              focus: false,
              alwaysOnTop: false,
            });
            widget.once("tauri://error", () => {
              console.error("Failed to create widget");
            });
          }

          try {
            const { invoke } = await import("@tauri-apps/api/core");
            if (widgetEmbedTimer) clearTimeout(widgetEmbedTimer);
            widgetEmbedTimer = setTimeout(async () => {
              if (!active) return;
              try {
                await invoke("embed_widget_in_desktop");
              } catch {
                // WorkerW embedding unavailable, widget floats normally
              }
            }, 500);
          } catch {}
        } catch {
          // Not in Tauri
        } finally {
          widgetLaunchInFlight = null;
        }
      })();
      return widgetLaunchInFlight;
    }

    launchStickyOverlay();
    launchWidget();

    // Single w://monitors-changed subscription with cleanup
    import("@tauri-apps/api/event")
      .then(async ({ listen }) => {
        const unsub = await listen("w://monitors-changed", () => {
          if (active) syncStickyOverlayBoundsIfOpen();
        });
        if (active) unlistenMonitors = unsub;
        else unsub();
      })
      .catch(() => {});

    async function setupScaleListener() {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        if (!active) return;
        const win = getCurrentWindow();
        const unsub = await win.onScaleChanged(() => {
          if (!active) return;
          if (scaleDebounce) clearTimeout(scaleDebounce);
          scaleDebounce = setTimeout(() => {
            if (!active) return;
            syncStickyOverlayBoundsIfOpen();
          }, 1000);
        });
        if (active) unlistenScale = unsub;
        else unsub();
      } catch {}
    }
    setupScaleListener();

    let lastMonitorsStr = "";
    monitorPollInterval = window.setInterval(async () => {
      if (!active) return;
      try {
        const { availableMonitors } = await import("@tauri-apps/api/window");
        const monitors = await availableMonitors();
        if (!active) return;
        if (monitors && monitors.length > 0) {
          const monitorsStr = JSON.stringify(
            monitors.map((m) => ({
              name: m.name,
              x: m.position.x,
              y: m.position.y,
              w: m.size.width,
              h: m.size.height,
            }))
          );
          if (lastMonitorsStr && monitorsStr !== lastMonitorsStr) {
            await syncStickyOverlayBoundsIfOpen();
          }
          lastMonitorsStr = monitorsStr;
        }
      } catch {}
    }, 30000);

    const handleWidgetRelaunch = () => launchWidget();
    const handleStickyRelaunch = () => launchStickyOverlay();

    window.addEventListener("w:launch-widget", handleWidgetRelaunch);
    window.addEventListener("w:launch-sticky", handleStickyRelaunch);

    import("@tauri-apps/api/event")
      .then(async ({ listen }) => {
        const unsubTraySticky = await listen("w:launch-sticky", handleStickyRelaunch);
        if (active) tauriStickyUnsubs = [unsubTraySticky];
        else unsubTraySticky();
      })
      .catch(() => {});

    return () => {
      active = false;
      window.removeEventListener("w:launch-widget", handleWidgetRelaunch);
      window.removeEventListener("w:launch-sticky", handleStickyRelaunch);
      tauriStickyUnsubs.forEach((u) => {
        try { u(); } catch {}
      });
      if (monitorPollInterval) clearInterval(monitorPollInterval);
      if (scaleDebounce) clearTimeout(scaleDebounce);
      if (widgetShowTimer) clearTimeout(widgetShowTimer);
      if (widgetEmbedTimer) clearTimeout(widgetEmbedTimer);
      if (unlistenScale) unlistenScale();
      if (unlistenMonitors) unlistenMonitors();
    };
  }, [phase]);

  // ─── Tauri: Handle graceful quit/sync on w_quit_requested event ──
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let unsubPromise: Promise<() => void> | null = null;

    async function setupQuitTrigger() {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (!active) return () => {};
        const unsub = await listen("w_quit_requested", async () => {
          if (!active || quitInFlightRef.current) return;
          quitInFlightRef.current = true;
          console.info("[Layout] Quit request received, flushing state and notes to Google Drive...");
          let timeoutId: ReturnType<typeof setTimeout> | null = null;
          try {
            const { flushSyncNow } = await import("../shared/services/localDb");
            await Promise.race([
              flushSyncNow(),
              new Promise<never>((_, reject) => {
                timeoutId = setTimeout(() => reject(new Error("Final state sync timed out")), 8000);
              }),
            ]);
            console.info("[Layout] Final state sync completed successfully.");
          } catch (err) {
            console.error("[Layout] Final state sync failed:", err);
          } finally {
            if (timeoutId) clearTimeout(timeoutId);
          }

          try {
            const { invoke } = await import("@tauri-apps/api/core");
            await invoke("exit_app");
          } catch (err) {
            quitInFlightRef.current = false;
            console.error("[Layout] Failed to trigger exit_app:", err);
          }
        });
        return unsub;
      } catch (err) {
        console.warn("Tauri quit event listener not available:", err);
        return () => {};
      }
    }

    unsubPromise = setupQuitTrigger();

    return () => {
      active = false;
      if (unsubPromise) {
        unsubPromise.then((unsub) => unsub()).catch(() => {});
      }
    };
  }, []);

  const googleTasksEnabledRef = useRef(Boolean(userDoc?.settings?.googleTasksInboxEnabled));
  useEffect(() => {
    googleTasksEnabledRef.current = Boolean(userDoc?.settings?.googleTasksInboxEnabled);
  }, [userDoc?.settings?.googleTasksInboxEnabled]);

  useEffect(() => {
    if (phase !== "ready" || !user) return;

    let isUnmounted = false;
    let heartbeatInterval: any;

    async function initializeSync() {
      // SECURITY: Legacy Firestore notes migration removed (Batch 36)
      // Daily notes are local-only — they NEVER touch Firestore.

      if (isUnmounted) return;

      // 1.0. LAYER 6: Initialize encryption key before any note operations
      try {
        const { initEncryptionKey } = await import("../shared/utils/noteCrypto");
        await initEncryptionKey();
      } catch (err) {
        console.error("[Sync Engine] Encryption key init failed (notes will use graceful degradation):", err);
      }

      if (isUnmounted) return;

      // 1.1. In Tauri: Reconcile notes on disk ($APPDATA/notes/) with IndexedDB
      try {
        const { getLocalNoteHistory } = await import("../features/logs/services/localLogService");
        await getLocalNoteHistory();
      } catch (err) {
        console.warn("[Sync Engine] Initial note history load/reconciliation failed:", err);
      }

      // 1.2. Flush pending offline strikes (non-blocking)
      try {
        const { flushOfflineStrikes } = await import("../features/strikes/services/strikeService");
        await flushOfflineStrikes();
      } catch (err) {
        console.error("[Sync Engine] Offline strikes flush failed:", err);
      }

      if (isUnmounted) return;

      // 1.5. Run weekly auto-backup check (non-blocking, only inside Tauri native environments)
      try {
        const { checkAutoBackup } = await import("../features/settings/services/backupService");
        await checkAutoBackup();
      } catch (err) {
        console.error("[Sync Engine] Weekly auto-backup check failed:", err);
      }

      if (isUnmounted) return;

      // 2. Trigger GDrive sync background worker (also pulls missing notes internally)
      if (localStorage.getItem("driveLinked") === "true") {
        try {
          const { runBackgroundSync } = await import("../shared/services/googleDriveService");
          await runBackgroundSync();
        } catch (err) {
          console.error("[Sync Engine] Initial background sync execution failed:", err);
        }

        if (isUnmounted) return;

        // 2.5. Pull down and merge consolidated state from Google Drive
        try {
          const { pullAndMergeFromGoogleDrive } = await import("../shared/services/localDb");
          await pullAndMergeFromGoogleDrive();
        } catch (err) {
          console.error("[Sync Engine] W_state.json pull-down/merge failed:", err);
        }

        if (isUnmounted) return;

        // 2.6. Opt-in Gemini / Google Tasks Inbox poll
        if (googleTasksEnabledRef.current) {
          try {
            const { syncGoogleTasksInbox } = await import("../shared/services/googleTasksInboxService");
            await syncGoogleTasksInbox({ enabled: true });
          } catch (err) {
            console.error("[Sync Engine] Initial Google Tasks inbox sync failed:", err);
          }
        }
      }

      if (isUnmounted) return;

      // 3. Register browser online event listener for instant reconnection triggers
      const handleOnline = async () => {
        console.info("[Sync Engine] Connection restored. Firing background sync worker and flushing strikes...");
        try {
          const { flushOfflineStrikes } = await import("../features/strikes/services/strikeService");
          await flushOfflineStrikes();
        } catch (err) {
          console.error("[Sync Engine] Offline strikes flush failed on reconnect:", err);
        }
        try {
          const { runBackgroundSync } = await import("../shared/services/googleDriveService");
          await runBackgroundSync();
        } catch (err) {
          console.error("[Sync Engine] Reconnection sync execution failed:", err);
        }
        if (googleTasksEnabledRef.current) {
          try {
            const { syncGoogleTasksInbox } = await import("../shared/services/googleTasksInboxService");
            await syncGoogleTasksInbox({ enabled: true });
          } catch (err) {
            console.error("[Sync Engine] Reconnection Google Tasks inbox sync failed:", err);
          }
        }
      };

      const triggerNoteSync = async () => {
        if (typeof navigator !== "undefined" && !navigator.onLine) return;
        try {
          const { runBackgroundSync } = await import("../shared/services/googleDriveService");
          await runBackgroundSync();
        } catch (err) {
          console.error("[Sync Engine] Eager note sync failed:", err);
        }
        if (googleTasksEnabledRef.current) {
          try {
            const { syncGoogleTasksInbox } = await import("../shared/services/googleTasksInboxService");
            await syncGoogleTasksInbox({ enabled: true });
          } catch (err) {
            console.error("[Sync Engine] Periodic Google Tasks inbox sync failed:", err);
          }
        }
      };

      const handleVisibilityChange = () => {
        if (document.visibilityState === "visible") {
          triggerNoteSync();
        }
      };

      window.addEventListener("online", handleOnline);
      window.addEventListener("focus", triggerNoteSync);
      document.addEventListener("visibilitychange", handleVisibilityChange);

      // 4. Note sync heartbeat (state polling/focus/visibility is owned by localDb.ts)
      heartbeatInterval = setInterval(triggerNoteSync, 15000);

      return () => {
        window.removeEventListener("online", handleOnline);
        window.removeEventListener("focus", triggerNoteSync);
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      };
    }

    let cleanupOnlineListener: (() => void) | undefined;
    initializeSync().then((cleanup) => {
      if (isUnmounted) {
        cleanup?.();
        return;
      }
      cleanupOnlineListener = cleanup;
    });

    return () => {
      isUnmounted = true;
      if (cleanupOnlineListener) cleanupOnlineListener();
      if (heartbeatInterval) clearInterval(heartbeatInterval);
    };
  }, [phase, user]);

  // ── Sync Engine: 5-minute pre-reset daily note backup scheduler ───────
  useEffect(() => {
    if (phase !== "ready" || !user) return;

    let backupTimer: ReturnType<typeof setTimeout> | null = null;
    let isUnmounted = false;

    // Fetch user reset time (reactive dynamically)
    const resetTime = userDoc?.settings?.dailyResetTime || localStorage.getItem("w_daily_reset_time") || "04:00";

    function scheduleBackup() {
      if (isUnmounted) return;

      const safeReset = /^\d{1,2}:\d{2}$/.test(resetTime) ? resetTime : "04:00";
      const msUntilBackup = getMsUntilBackup(safeReset, new Date());
      if (!Number.isFinite(msUntilBackup)) return;
      const delayMs = msUntilBackup < 1000 ? 60_000 : msUntilBackup;
      console.info(`[Sync Scheduler] Scheduling next daily note backup in ${Math.round(delayMs / 1000 / 60)} minutes (${delayMs} ms) for reset time ${safeReset}.`);

      if (backupTimer) clearTimeout(backupTimer);

      backupTimer = setTimeout(async () => {
        if (isUnmounted) return;
        console.info("[Sync Scheduler] Target pre-reset backup window reached! Triggering sync background worker...");
        try {
          const { runBackgroundSync } = await import("../shared/services/googleDriveService");
          await runBackgroundSync();
        } catch (err) {
          console.error("[Sync Scheduler] Background backup sync task failed:", err);
        }
        if (isUnmounted) return;
        // Reschedule for next day's cycle
        scheduleBackup();
      }, delayMs);
    }

    scheduleBackup();

    return () => {
      isUnmounted = true;
      if (backupTimer) clearTimeout(backupTimer);
    };
  }, [phase, user, userDoc?.settings?.dailyResetTime]);

  // ── Day Rollover & Heartbeat: Keep today reactive & run gap checks across midnight ──
  useEffect(() => {
    if (phase !== "ready" || !user) return;

    let isUnmounted = false;
    const interval = setInterval(async () => {
      if (isUnmounted || rolloverInFlightRef.current) return;
      const resetTime = userDocRef.current?.settings?.dailyResetTime;
      const currentToday = getToday(undefined, resetTime);
      const lastActive = userDocRef.current?.lastActiveDate;

      // Only attempt live rollover once per new logical day (prevents endless 60s re-runs when gapProcessor sets lastActiveDate = yesterday)
      if (lastActive && lastActive < currentToday && lastRolloverDateRef.current !== currentToday) {
        rolloverInFlightRef.current = true;
        lastRolloverDateRef.current = currentToday;
        console.info(`[Layout] Day rollover detected (lastActive: ${lastActive}, today: ${currentToday}). Running gap processor...`);
        try {
          const { processGap } = await import("../features/strikes/services/gapProcessor");
          const result = await processGap(lastActive, currentToday);
          if (isUnmounted) return;
          const reloadedDoc = await userStore.reload();
          if (isUnmounted) return;
          if (reloadedDoc) setUserDoc(reloadedDoc);
          if (result.autoFreezeTriggered && result.frozenSince) {
            setFrozenSince(result.frozenSince);
            setPhase("welcome_back");
          }
        } catch (e) {
          lastRolloverDateRef.current = null;
          console.error("[Layout] Day rollover gap processor failed:", e);
        } finally {
          rolloverInFlightRef.current = false;
        }
      }
    }, 60_000);

    return () => {
      isUnmounted = true;
      clearInterval(interval);
    };
  }, [phase, user, userDoc?.settings?.dailyResetTime]);

  // ── Phase 4: Load palette data (habits + todos for CommandPalette) reactively ──
  useEffect(() => {
    if (phase !== "ready" || !user) {
      setPaletteHabits([]);
      setPaletteTodos([]);
      return;
    }

    const habitsRef = collection(db, "users", user.uid, "habits");
    const habitsQuery = query(habitsRef, where("isActive", "==", true));
    const unsubHabits = onSnapshot(habitsQuery, (snap) => {
      const data = snap.docs.map((d: any) => ({ id: d.id, ...d.data() } as Habit));
      data.sort((a: any, b: any) => a.order - b.order);
      const activeHabits = data.filter((h: any) =>
        isHabitWithinActiveWindow(h, getToday(undefined, userDoc?.settings?.dailyResetTime))
      );
      setPaletteHabits(activeHabits);
    }, (err) => {
      console.warn("[Layout] Habits listener failed:", err);
    });

    const todosRef = collection(db, "users", user.uid, "todos");
    const todosQuery = query(todosRef, where("status", "==", "active"));
    const unsubTodos = onSnapshot(todosQuery, (snap) => {
      const data = snap.docs.map((d: any) => ({ id: d.id, ...d.data() } as Todo));
      setPaletteTodos(data);
    }, (err) => {
      console.warn("[Layout] Todos listener failed:", err);
    });

    return () => {
      unsubHabits();
      unsubTodos();
    };
  }, [phase, user, userDoc?.settings?.dailyResetTime]);

  const globalStreak = useMemo(() => {
    return paletteHabits.reduce((max, h) => Math.max(max, h.currentStreak || 0), 0);
  }, [paletteHabits]);

  const toggleCommandPalette = useCallback(() => {
    if (isLocked) return;
    setCommandPaletteOpen((prev) => !prev);
  }, [isLocked]);

  // ── N key (context-dependent new item) ─────────────────────────
  const handleNewItem = useCallback(() => {
    if (location.pathname === "/todos") {
      window.dispatchEvent(new CustomEvent("w:open-todo-form"));
    } else {
      if (location.pathname !== "/habits") {
        navigate("/habits?action=new");
      } else {
        window.dispatchEvent(new CustomEvent("w:open-habit-form"));
      }
    }
  }, [location.pathname, navigate]);

  // ── Space key (quick-complete focused habit) ───────────────────
  const handleQuickComplete = useCallback(() => {
    // Dispatch event for DashboardPage to complete its focused card
    window.dispatchEvent(new CustomEvent("w:quick-complete"));
  }, []);

  useKeyboardShortcuts(toggleCommandPalette, handleNewItem, handleQuickComplete, isLocked);

  // ── Command palette actions ────────────────────────────────────
  const handlePaletteCompleteHabit = useCallback(async (habitId: string) => {
    if (userDoc?.freeze?.active) {
      window.dispatchEvent(new CustomEvent("w:toast", { detail: "[ APP IS FROZEN ]" }));
      return;
    }
    try {
      await completeHabit(habitId, 1, undefined, "", userDoc?.settings?.dailyResetTime);
      // Refresh palette data
      const habits = await getHabits();
      const activeHabits = habits.filter((h) =>
        isHabitWithinActiveWindow(h, getToday(undefined, userDoc?.settings?.dailyResetTime))
      );
      setPaletteHabits(activeHabits);
    } catch (err) {
      console.error("Failed to complete habit via palette:", err);
    }
  }, [userDoc]);

  const handlePaletteNewHabit = useCallback(() => {
    if (location.pathname !== "/habits") {
      navigate("/habits?action=new");
    } else {
      window.dispatchEvent(new CustomEvent("w:open-habit-form"));
    }
  }, [location.pathname, navigate]);

  const handlePaletteNewTodo = useCallback(() => {
    if (location.pathname !== "/todos") {
      navigate("/todos?action=new");
    } else {
      window.dispatchEvent(new CustomEvent("w:open-todo-form"));
    }
  }, [location.pathname, navigate]);

  const handleVaultUnlocked = useCallback(
    async (dek: Uint8Array) => {
      await persistVaultDek(dek);
      setVaultUnlockEnvelope(null);
      window.dispatchEvent(new CustomEvent("w:vault-unlocked"));
      showToast("[ VAULT UNLOCKED ]");
      setDriveRestoreError(false);
      if (phase !== "ready") {
        // Phase 1 Drive restore retries automatically via driveRestoreRetryKey
        setDriveRestoreRetryKey((k) => k + 1);
        return;
      }
      try {
        const [{ pullAndMergeFromGoogleDrive }, { syncDownLogbookNotes }] = await Promise.all([
          import("../shared/services/localDb"),
          import("../shared/services/googleDriveService"),
        ]);
        await pullAndMergeFromGoogleDrive(true);
        await syncDownLogbookNotes().catch(() => {});
      } catch (err) {
        console.warn("[Layout] Post-unlock Drive sync failed:", err);
      }
    },
    [showToast, phase]
  );

  useEffect(() => {
    const onUnlockRequired = (event: Event) => {
      const detail = (event as CustomEvent<{ uid?: string; vaultEnvelope?: VaultEnvelopeV1 | null }>).detail;
      const env = detail?.vaultEnvelope ?? (user ? getStoredVaultEnvelope(user.uid) : null);
      if (env) {
        setVaultUnlockEnvelope(env);
      }
    };
    const onSyncConflict = () => {
      showToast("[ SECURITY: UNENCRYPTED REMOTE STATE BLOCKED ]");
    };
    const onGTasksImported = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          importedTodos?: number;
          importedHabits?: number;
          updatedTodos?: number;
          updatedHabits?: number;
          deletedTodos?: number;
          deletedHabits?: number;
        }>
      ).detail;
      const created = (detail?.importedTodos ?? 0) + (detail?.importedHabits ?? 0);
      const updated = (detail?.updatedTodos ?? 0) + (detail?.updatedHabits ?? 0);
      const deleted = (detail?.deletedTodos ?? 0) + (detail?.deletedHabits ?? 0);
      const parts: string[] = [];
      if (created > 0) parts.push(`${created} ADDED`);
      if (updated > 0) parts.push(`${updated} UPDATED`);
      if (deleted > 0) parts.push(`${deleted} DELETED`);
      if (parts.length > 0) {
        showToast(`[ GEMINI: ${parts.join(", ")} ]`);
      }
    };
    let lastDecryptWarnAt = 0;
    const onDecryptFailed = () => {
      const now = Date.now();
      if (now - lastDecryptWarnAt < 10_000) return;
      lastDecryptWarnAt = now;
      showToast("[ VAULT: NOTE DECRYPTION FAILED — CHECK KEY ]");
    };
    window.addEventListener("w:vault-unlock-required", onUnlockRequired);
    window.addEventListener("w:vault-sync-conflict", onSyncConflict);
    window.addEventListener("w:vault-decrypt-failed", onDecryptFailed);
    window.addEventListener("w:gtasks-imported", onGTasksImported);
    return () => {
      window.removeEventListener("w:vault-unlock-required", onUnlockRequired);
      window.removeEventListener("w:vault-sync-conflict", onSyncConflict);
      window.removeEventListener("w:vault-decrypt-failed", onDecryptFailed);
      window.removeEventListener("w:gtasks-imported", onGTasksImported);
    };
  }, [user, showToast]);

  const vaultUnlockOverlay = vaultUnlockEnvelope ? (
    <VaultUnlockModal
      open={true}
      vaultEnvelope={vaultUnlockEnvelope}
      onUnlock={handleVaultUnlocked}
      onClose={phase === "ready" ? () => setVaultUnlockEnvelope(null) : undefined}
    />
  ) : null;

  // ── Render: Loading ────────────────────────────────────────────
  if (phase === "loading") {
    if (driveRestoreError) {
      return (
        <>
          <div
            role="alert"
            style={{
              height: "100dvh",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: "12px",
              padding: "24px",
              textAlign: "center",
            }}
          >
            <span className="t-label" style={{ color: "var(--strike-red)" }}>
              [ CLOUD SYNC UNAVAILABLE ]
            </span>
            <p className="t-body" style={{ maxWidth: "46ch", lineHeight: 1.6, color: "var(--text-secondary)" }}>
              Could not verify your saved profile from Google Drive. Retry once your connection is back to avoid resetting your data.
            </p>
            <button
              type="button"
              className="btn-action btn-action--primary"
              onClick={() => {
                setDriveRestoreError(false);
                setDriveRestoreRetryKey((k) => k + 1);
              }}
            >
              [ RETRY SYNC ]
            </button>
          </div>
          {vaultUnlockOverlay}
        </>
      );
    }
    return (
      <>
        <div style={{ height: "100dvh", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <span className="t-meta">LOADING USER DATA...</span>
        </div>
        {vaultUnlockOverlay}
      </>
    );
  }

  // ── Render: Onboarding ─────────────────────────────────────────
  if (phase === "onboarding") {
    return (
      <OnboardingFlow
        onComplete={async () => {
          const doc = await userStore.reload();
          if (doc) {
            userDocRef.current = doc;
            setUserDoc(doc);
            applyAccentColorVars(doc.aesthetics?.desktop?.accentColor ?? "#5B8DEF");
          }
          setPhase("processing");
        }}
      />
    );
  }

  // ── Render: Processing gap ─────────────────────────────────────
  if (phase === "processing") {
    return (
      <div style={{ height: "100dvh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <span className="t-meta">CHECKING MISSED DAYS...</span>
      </div>
    );
  }

  // ── Render: Welcome Back (auto-freeze) ─────────────────────────
  if (phase === "welcome_back" && frozenSince) {
    return (
      <WelcomeBack
        frozenSince={frozenSince}
        today={getToday(undefined, userDoc?.settings?.dailyResetTime)}
        onResume={() => {
          setFrozenSince(null);
          setPhase("ready");
        }}
      />
    );
  }

  // ── Render: Normal operation ───────────────────────────────────
  const handlePunishment = async (
    choice: PunishmentChoice,
    habitId?: string,
    completedInline?: boolean
  ) => {
    try {
      if (completedInline) {
        setShowPunishment(false);
        return;
      }
      const result = await applyPunishment(choice, habitId);
      setShowPunishment(false);
      if (result === "redirect_habit") {
        navigate("/habits?action=new");
      } else if (result === "redirect_todo") {
        navigate("/todos?action=new");
      }
      // "resolved" means strikes are already reset — lockout auto-dismisses via onSnapshot
    } catch (err) {
      console.error("[Punishment] Failed to apply:", err);
      setShowPunishment(false);
    }
  };

  if (isMobile) {
    return (
      <>
        <div inert={isLocked ? true : undefined} style={{ display: "contents" }}>
          <MobileLayout
            userDoc={userDoc}
            strikes={strikes}
            globalStreak={globalStreak}
            isLocked={isLocked}
            habitsCount={paletteHabits.length}
            todosCount={paletteTodos.length}
            onOpenCommandPalette={toggleCommandPalette}
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={location.pathname}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.12, ease: [0.16, 1, 0.3, 1] }}
                style={{ width: "100%", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
              >
                <FrozenOutlet context={{ userDoc, gapResult }} />
              </motion.div>
            </AnimatePresence>
          </MobileLayout>
          <UpdateHUD />
        </div>

        <AnimatePresence>
          {commandPaletteOpen && !isLocked && (
            <CommandPalette
              onClose={() => setCommandPaletteOpen(false)}
              habits={paletteHabits}
              todos={paletteTodos}
              onCompleteHabit={handlePaletteCompleteHabit}
              onOpenNewHabit={handlePaletteNewHabit}
              onOpenNewTodo={handlePaletteNewTodo}
              dailyResetTime={userDoc?.settings?.dailyResetTime}
            />
          )}
        </AnimatePresence>

        {(userDoc?.settings?.strikeSystemEnabled ?? true) && (
          <StrikeWarningToast strikes={strikes} />
        )}

        {(userDoc?.settings?.strikeSystemEnabled ?? true) && isLocked && !showPunishment && (
          <LockoutOverlay onResolve={() => setShowPunishment(true)} />
        )}

        {(userDoc?.settings?.strikeSystemEnabled ?? true) && showPunishment && (
          <PunishmentModal
            onConfirm={handlePunishment}
            onCancel={() => setShowPunishment(false)}
            userResetTime={userDoc?.settings?.dailyResetTime}
          />
        )}

        {vaultUnlockOverlay}
      </>
    );
  }

  return (
    <div className="layout">
      <div inert={isLocked ? true : undefined} style={{ display: "contents" }}>
        <Sidebar
          strikeCount={strikes.current}
          strikeSystemEnabled={userDoc?.settings?.strikeSystemEnabled ?? true}
          globalStreak={globalStreak}
          isLockdownActive={isLockdownActive || isScheduleActive}
          habitsCount={paletteHabits.length}
          todosCount={paletteTodos.length}
          isFrozen={!!userDoc?.freeze?.active}
          isDrawerOpen={isNavDrawerOpen}
          onCloseDrawer={() => setIsNavDrawerOpen(false)}
        />
        {isNavDrawerOpen && (
          <div
            className="sidebar-drawer-backdrop"
            onClick={() => setIsNavDrawerOpen(false)}
            aria-hidden="true"
          />
        )}
        <Topbar
          onCommandPaletteOpen={toggleCommandPalette}
          isFrozen={!!userDoc?.freeze?.active}
          onToggleNavDrawer={() => setIsNavDrawerOpen(prev => !prev)}
          isNavDrawerOpen={isNavDrawerOpen}
        />
        <main className="layout__content">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.12, ease: [0.16, 1, 0.3, 1] }}
              style={{ width: "100%", flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column" }}
            >
              <FrozenOutlet context={{ userDoc, gapResult }} />
            </motion.div>
          </AnimatePresence>
        </main>
        <MobileNav
          strikeCount={strikes.current}
          strikeSystemEnabled={userDoc?.settings?.strikeSystemEnabled ?? true}
          habitsCount={paletteHabits.length}
          todosCount={paletteTodos.length}
          isLocked={isLocked}
          isFrozen={!!userDoc?.freeze?.active}
        />
        <UpdateHUD />
      </div>
      <AnimatePresence>
        {commandPaletteOpen && !isLocked && (
          <CommandPalette
            onClose={() => setCommandPaletteOpen(false)}
            habits={paletteHabits}
            todos={paletteTodos}
            onCompleteHabit={handlePaletteCompleteHabit}
            onOpenNewHabit={handlePaletteNewHabit}
            onOpenNewTodo={handlePaletteNewTodo}
            dailyResetTime={userDoc?.settings?.dailyResetTime}
          />
        )}
      </AnimatePresence>

      {(userDoc?.settings?.strikeSystemEnabled ?? true) && (
        <StrikeWarningToast strikes={strikes} />
      )}

      {(userDoc?.settings?.strikeSystemEnabled ?? true) && isLocked && !showPunishment && (
        <LockoutOverlay onResolve={() => setShowPunishment(true)} />
      )}

      {(userDoc?.settings?.strikeSystemEnabled ?? true) && showPunishment && (
        <PunishmentModal
          onConfirm={handlePunishment}
          onCancel={() => setShowPunishment(false)}
          userResetTime={userDoc?.settings?.dailyResetTime}
        />
      )}

      {vaultUnlockOverlay}
    </div>
  );
}

// ─── Wrapped export with UserProvider ────────────────────────────
export function Layout() {
  return (
    <UserProvider>
      <LayoutInner />
    </UserProvider>
  );
}
