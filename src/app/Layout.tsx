import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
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
import { UserProvider, useUserStore } from "../shared/stores/userStore";
import { db, collection, query, where, onSnapshot } from "../shared/config/firebase";
import { User } from "../shared/types";
import { Habit } from "../features/habits/types";
import { Todo } from "../features/todos/types";
import { getHabits } from "../features/habits/services/habitService";

import { completeHabit } from "../features/habits/services/logService";
import { getToday, getMsUntilBackup } from "../shared/utils/dateUtils";
import { useNotifications } from "../shared/hooks/useNotifications";
import { getLocalWallpaper } from "../shared/utils/storageUtils";
import { UpdateHUD } from "../features/updater/components/UpdateHUD";
import { initUpdater } from "../features/updater/hooks/useUpdateManager";
import { useToast } from "../shared/components/Toast/Toast";
import { useLockdown } from "../features/lockdown/hooks/useLockdown";
import { useDeviceContext } from "../shared/hooks/useDeviceContext";
import { MobileLayout } from "../mobile/layout/MobileLayout";
import "./Layout.css";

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
  const [showPunishment, setShowPunishment] = useState(false);
  const gapProcessorStartedRef = useRef(false);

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
  const { isActive: isLockdownActive } = useLockdown();
  useNotifications();

  // ── Phase 1: Load user doc (delegates to UserStore) ────────────
  useEffect(() => {
    if (userStore.loading) return;

    const doc = userStore.userDoc;
    if (doc) {
      setUserDoc(doc);
      document.documentElement.style.setProperty("--accent", doc.aesthetics?.desktop?.accentColor ?? "#5B8DEF");
      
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
      // than the freeze start date, it is a false freeze from a dormant browser. Deactivate immediately.
      if (
        doc.freeze?.active === true &&
        doc.freeze?.reason === "auto_absence" &&
        doc.lastActiveDate &&
        doc.freeze?.startDate &&
        (doc.lastActiveDate > doc.freeze.startDate || doc.lastActiveDate >= doc.freeze.startDate)
      ) {
        import("../features/freeze/services/freezeService").then(({ deactivateFreeze }) => {
          deactivateFreeze().catch(() => {});
        });
      }

      if (phase === "loading" || phase === "onboarding") {
        setPhase("processing");
      }
    } else if (user) {
      if (phase === "loading") {
        const isDriveLinked = localStorage.getItem("driveLinked") === "true";
        if (isDriveLinked) {
          // If Google Drive is linked, give cloud sync an explicit chance to pull and populate IndexedDB
          // before assuming this account has never completed onboarding.
          Promise.all([
            import("../shared/services/localDb"),
            import("../features/auth/services/userService"),
          ]).then(async ([{ pullAndMergeFromGoogleDrive }, { getUserDoc }]) => {
            try {
              const pulled = await pullAndMergeFromGoogleDrive(true);
              if (pulled) {
                const refreshedDoc = await getUserDoc(user.uid);
                if (refreshedDoc) {
                  setUserDoc(refreshedDoc);
                  await userStore.reload();
                  setPhase("processing");
                  return;
                }
              }
            } catch (e) {
              console.warn("[Layout] Drive pull failed:", e);
            }
            setPhase("onboarding");
          });
        } else {
          setPhase("onboarding");
        }
      }
    }
  }, [user, userStore.loading, userStore.userDoc, phase]);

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
      if (e.data.type === 'WALLPAPER_CHANGED') {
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

    const handleGlobalToast = (e: Event) => {
      const customEvent = e as CustomEvent<string>;
      if (customEvent.detail) {
        showToast(customEvent.detail);
      }
    };

    const handleSessionExpired = () => {
      if (localStorage.getItem("driveLinked") !== "true") return;
      const now = Date.now();
      // Cooldown: at most once every 30 minutes to prevent repetitive audio or toast popups
      if (now - lastSessionExpiredToastRef.current < 30 * 60 * 1000) return;
      lastSessionExpiredToastRef.current = now;
      showToast("[ GOOGLE DRIVE SESSION EXPIRED — PLEASE RE-LINK ]");
    };
    
    window.addEventListener('w:toast', handleGlobalToast);
    window.addEventListener('w:gdrive-session-expired', handleSessionExpired);
    return () => {
      window.removeEventListener('w:toast', handleGlobalToast);
      window.removeEventListener('w:gdrive-session-expired', handleSessionExpired);
    };
  }, [showToast]);

  // Keep a ref of userDoc to avoid restarting/cancelling the gap processor on document updates
  const userDocRef = useRef(userDoc);
  userDocRef.current = userDoc;

  // ── Phase 2: Run gap processor ─────────────────────────────────
  useEffect(() => {
    if (phase !== "processing") {
      if (phase === "loading") {
        gapProcessorStartedRef.current = false;
      }
      return;
    }

    if (gapProcessorStartedRef.current) return;
    gapProcessorStartedRef.current = true;

    let cancelled = false;

    async function runGapProcessor() {
      try {
        let currentUserDoc = userDocRef.current;
        if (!currentUserDoc) {
          console.warn("[Layout] No userDoc available for gap processor");
          setPhase("ready");
          return;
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
              setPhase("ready");
              return;
            }

            const { pullAndMergeFromGoogleDrive } = await import("../shared/services/localDb");
            const syncSuccess = await pullAndMergeFromGoogleDrive(true);
            if (syncSuccess) {
              await userStore.reload();
              if (userStore.userDoc) {
                currentUserDoc = userStore.userDoc;
                setUserDoc(currentUserDoc);

                // Self-healing: if remote sync proved active state on another device, clear false auto_absence freeze
                if (
                  currentUserDoc.freeze?.active === true &&
                  currentUserDoc.freeze?.reason === "auto_absence" &&
                  currentUserDoc.lastActiveDate &&
                  currentUserDoc.freeze?.startDate &&
                  (currentUserDoc.lastActiveDate > currentUserDoc.freeze.startDate || currentUserDoc.lastActiveDate >= currentUserDoc.freeze.startDate)
                ) {
                  try {
                    const { deactivateFreeze } = await import("../features/freeze/services/freezeService");
                    await deactivateFreeze();
                    await userStore.reload();
                    if (userStore.userDoc) {
                      currentUserDoc = userStore.userDoc;
                      setUserDoc(currentUserDoc);
                    }
                  } catch (e) {}
                }
              }
            }
          } catch (syncErr) {
            console.warn("[Layout] Pre-gap Google Drive sync failed:", syncErr);
            setPhase("ready");
            return;
          }
        }

        const dailyResetTime = currentUserDoc.settings?.dailyResetTime;
        const today = getToday(undefined, dailyResetTime);
        const result = await processGap(currentUserDoc.lastActiveDate, today);
        if (cancelled) return;

        setGapResult(result);

        if (result.autoFreezeTriggered && result.frozenSince) {
          setFrozenSince(result.frozenSince);
          setPhase("welcome_back");
        } else {
          setPhase("ready");
        }
      } catch (err) {
        console.error("Gap processor error:", err);
        if (!cancelled) setPhase("ready");
      }
    }

    runGapProcessor();
    return () => { cancelled = true; };
  }, [phase]);

  // ── Phase 3: Launch sticky overlay + widget windows ────────────
  useEffect(() => {
    if (phase !== "ready") return;

    let unlistenScale: (() => void) | null = null;
    let monitorPollInterval: number | null = null;

    async function launchStickyOverlay() {
      try {
        const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
        const { availableMonitors } = await import("@tauri-apps/api/window");
        const { PhysicalPosition, PhysicalSize } = await import("@tauri-apps/api/dpi");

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

        let existing = await WebviewWindow.getByLabel("sticky-overlay");

        if (existing) {
          try {
            await existing.setPosition(new PhysicalPosition(minX, minY));
            await existing.setSize(new PhysicalSize(width, height));
          } catch (e) {
            console.error("Failed to resize existing overlay:", e);
          }
          await existing.show();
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

        try {
          await overlay.setPosition(new PhysicalPosition(minX, minY));
          await overlay.setSize(new PhysicalSize(width, height));
        } catch (e) {
          console.error("Failed to size/position new overlay:", e);
        }

        await overlay.show();

        overlay.once("tauri://error", (_e: unknown) => {
          console.error("Failed to create sticky overlay");
        });

        // Listen for monitor connects/disconnects to keep overlay spanning full virtual screen
        try {
          const { listen } = await import("@tauri-apps/api/event");
          listen("w://monitors-changed", async () => {
            try {
              const currentOverlay = await WebviewWindow.getByLabel("sticky-overlay");
              if (currentOverlay) {
                const mons = await availableMonitors();
                if (mons && mons.length > 0) {
                  const mX = Math.min(...mons.map((m) => m.position.x));
                  const mY = Math.min(...mons.map((m) => m.position.y));
                  const mxX = Math.max(...mons.map((m) => m.position.x + m.size.width));
                  const mxY = Math.max(...mons.map((m) => m.position.y + m.size.height));
                  await currentOverlay.setPosition(new PhysicalPosition(mX, mY));
                  await currentOverlay.setSize(new PhysicalSize(mxX - mX, mxY - mY));
                }
              }
            } catch (err) {
              console.error("[Layout] Failed to re-anchor sticky overlay on monitors-changed:", err);
            }
          });
        } catch {}
      } catch {
        // Not running in Tauri (browser dev mode)
      }
    }

    async function syncStickyOverlayBoundsIfOpen() {
      try {
        const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
        const existing = await WebviewWindow.getByLabel("sticky-overlay");
        if (existing) {
          await launchStickyOverlay();
        }
      } catch {
        // Not in Tauri
      }
    }

    async function hasActiveStickyNotes(): Promise<boolean> {
      try {
        const cachedRaw = localStorage.getItem("w_sticky_positions");
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw) as Record<string, unknown>;
          if (parsed && Object.keys(parsed).length > 0) {
            return true;
          }
        }
      } catch {
        /* ignore cache parse error */
      }

      if (!user) return false;
      try {
        const { getDocs } = await import("../shared/config/firebase");
        const snap = await getDocs(query(collection(db, "users", user.uid, "todos"), where("status", "==", "active")));
        return snap.docs.some((d: any) => Boolean(d.data()?.stickyPosition));
      } catch {
        return false;
      }
    }

    async function launchStickyIfNeeded() {
      if (await hasActiveStickyNotes()) {
        await launchStickyOverlay();
      }
    }

    async function launchWidget() {
      try {
        const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
        let existing = await WebviewWindow.getByLabel("widget");
        for (let i = 0; i < 5 && !existing; i++) {
          await new Promise((r) => setTimeout(r, 100));
          existing = await WebviewWindow.getByLabel("widget");
        }

        if (existing) {
          // WidgetApp automatically sets its saved coordinates and reveals itself.
          // We provide a safety fallback after 800ms in case it hasn't revealed yet.
          setTimeout(async () => {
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
          widget.once("tauri://error", (_e: unknown) => {
            console.error("Failed to create widget");
          });
        }

        // Try WorkerW embedding (non-blocking)
        try {
          const { invoke } = await import("@tauri-apps/api/core");
          setTimeout(async () => {
            try {
              await invoke("embed_widget_in_desktop");
            } catch (_e) {
              // WorkerW embedding unavailable, widget floats normally
            }
          }, 500);
        } catch { /* Not in Tauri */ }
      } catch {
        // Not in Tauri
      }
    }

    launchStickyIfNeeded();
    launchWidget();

    // Listen to scale changes to handle monitor connection/disconnection
    async function setupScaleListener() {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        let scaleDebounce: ReturnType<typeof setTimeout> | null = null;
        const unsub = await win.onScaleChanged(() => {
          // Debounce: dragging between monitors fires multiple scale events.
          // Wait 1s after the last event before re-evaluating overlay bounds.
          if (scaleDebounce) clearTimeout(scaleDebounce);
          scaleDebounce = setTimeout(() => {
            console.log("[Layout] Scale factor settled. Re-evaluating sticky overlay bounds...");
            syncStickyOverlayBoundsIfOpen();
          }, 1000);
        });
        unlistenScale = unsub;
      } catch (err) {
        // Ignored
      }
    }
    setupScaleListener();

    // Poll monitor configuration changes to handle hot-plugging
    let lastMonitorsStr = "";
    monitorPollInterval = window.setInterval(async () => {
      try {
        const { availableMonitors } = await import("@tauri-apps/api/window");
        const monitors = await availableMonitors();
        if (monitors && monitors.length > 0) {
          const monitorsStr = JSON.stringify(monitors.map(m => ({
            name: m.name,
            x: m.position.x,
            y: m.position.y,
            w: m.size.width,
            h: m.size.height
          })));
          
          if (lastMonitorsStr && monitorsStr !== lastMonitorsStr) {
            console.log("[Layout] Monitor configuration change detected via polling. Re-evaluating sticky overlay bounds...");
            await syncStickyOverlayBoundsIfOpen();
          }
          lastMonitorsStr = monitorsStr;
        }
      } catch (err) {
        // Ignored
      }
    }, 30000);

    // Listen for re-launch requests from settings, tray, or newly pinned sticky notes
    const handleWidgetRelaunch = () => launchWidget();
    const handleStickyRelaunch = () => launchStickyOverlay();
    let tauriStickyUnsubs: Array<() => void> = [];

    window.addEventListener("w:launch-widget", handleWidgetRelaunch);
    window.addEventListener("w:launch-sticky", handleStickyRelaunch);

    if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(async ({ listen }) => {
          const unsubTraySticky = await listen("w:launch-sticky", handleStickyRelaunch);
          tauriStickyUnsubs = [unsubTraySticky];
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener("w:launch-widget", handleWidgetRelaunch);
      window.removeEventListener("w:launch-sticky", handleStickyRelaunch);
      tauriStickyUnsubs.forEach((u) => {
        try {
          u();
        } catch {
          /* ignore */
        }
      });
      if (monitorPollInterval) clearInterval(monitorPollInterval);
      if (unlistenScale) unlistenScale();
    };
  }, [phase]);



  // ─── Tauri: Handle widget-trigger-new-todo event ──────────────
  useEffect(() => {
    let active = true;
    let unsubPromise: Promise<() => void> | null = null;
    
    async function setupWidgetTrigger() {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (!active) return () => {};
        const unsub = await listen("widget-trigger-new-todo", () => {
          if (!active) return;
          console.info("[Layout] Received widget-trigger-new-todo event. Navigating and opening form...");
          navigate("/todos");
          setTimeout(() => {
            window.dispatchEvent(new CustomEvent("w:open-todo-form"));
          }, 100);
        });
        return unsub;
      } catch (err) {
        console.warn("Tauri event listener not available (browser mode?):", err);
        return () => {};
      }
    }
    
    unsubPromise = setupWidgetTrigger();
    
    return () => {
      active = false;
      if (unsubPromise) {
        unsubPromise.then(unsub => unsub()).catch(() => {});
      }
    };
  }, [navigate]);

  // ─── Tauri: Handle graceful quit/sync on w_quit_requested event ──
  useEffect(() => {
    let active = true;
    let unsubPromise: Promise<() => void> | null = null;

    async function setupQuitTrigger() {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (!active) return () => {};
        const unsub = await listen("w_quit_requested", async () => {
          if (!active) return;
          console.info("[Layout] Quit request received, forcing final state sync to Google Drive...");
          
          try {
            const { syncToGoogleDrive } = await import("../shared/services/localDb");
            await syncToGoogleDrive();
            console.info("[Layout] Final state sync completed successfully.");
          } catch (err) {
            console.error("[Layout] Final state sync failed:", err);
          }

          try {
            const { invoke } = await import("@tauri-apps/api/core");
            await invoke("exit_app");
          } catch (err) {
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
        unsubPromise.then(unsub => unsub()).catch(() => {});
      }
    };
  }, []);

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

      // 2. Trigger GDrive sync background worker and pull down remote data (only if linked)
      if (localStorage.getItem("driveLinked") === "true") {
        try {
          const { runBackgroundSync } = await import("../shared/services/googleDriveService");
          await runBackgroundSync();
        } catch (err) {
          console.error("[Sync Engine] Initial background sync execution failed:", err);
        }

        if (isUnmounted) return;

        // 2.5. Pull down any notes from Google Drive that are missing locally
        try {
          const { getValidAccessToken, pullNotesFromDrive } = await import("../shared/services/googleDriveService");
          const accessToken = await getValidAccessToken();
          if (accessToken) {
            await pullNotesFromDrive(accessToken);
          }
        } catch (err) {
          console.error("[Sync Engine] Drive notes pull-down failed:", err);
        }

        if (isUnmounted) return;

        // 2.7. Pull down and merge consolidated state from Google Drive
        try {
          const { pullAndMergeFromGoogleDrive } = await import("../shared/services/localDb");
          await pullAndMergeFromGoogleDrive();
        } catch (err) {
          console.error("[Sync Engine] W_state.json pull-down/merge failed:", err);
        }
      }

      if (isUnmounted) return;

      // 3. Register standard browser online event listener for instant reconnection triggers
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
      };
      const triggerImmediateSync = async () => {
        try {
          const { runBackgroundSync } = await import("../shared/services/googleDriveService");
          await runBackgroundSync();
        } catch (err) {
          console.error("[Sync Engine] Eager note sync failed:", err);
        }
        try {
          const { pullAndMergeFromGoogleDrive } = await import("../shared/services/localDb");
          await pullAndMergeFromGoogleDrive();
        } catch (err) {
          console.error("[Sync Engine] Eager state sync failed:", err);
        }
      };

      const handleVisibilityChange = () => {
        if (document.visibilityState === "visible") {
          triggerImmediateSync();
        }
      };

      window.addEventListener("focus", triggerImmediateSync);
      document.addEventListener("visibilitychange", handleVisibilityChange);

      // 4. Setup active 15-second heartbeat interval (15,000 milliseconds)
      heartbeatInterval = setInterval(async () => {
        triggerImmediateSync();
      }, 15000);

      return () => {
        window.removeEventListener("online", handleOnline);
        window.removeEventListener("focus", triggerImmediateSync);
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      };
    }

    let cleanupOnlineListener: (() => void) | undefined;
    initializeSync().then((cleanup) => {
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

      const msUntilBackup = getMsUntilBackup(resetTime, new Date());
      console.info(`[Sync Scheduler] Scheduling next daily note backup in ${Math.round(msUntilBackup / 1000 / 60)} minutes (${msUntilBackup} ms) for reset time ${resetTime}.`);

      if (backupTimer) clearTimeout(backupTimer);

      backupTimer = setTimeout(async () => {
        console.info("[Sync Scheduler] Target pre-reset backup window reached! Triggering sync background worker...");
        try {
          const { runBackgroundSync } = await import("../shared/services/googleDriveService");
          await runBackgroundSync();
        } catch (err) {
          console.error("[Sync Scheduler] Background backup sync task failed:", err);
        }
        // Reschedule for next day's cycle
        scheduleBackup();
      }, msUntilBackup);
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

    const interval = setInterval(async () => {
      const resetTime = userDoc?.settings?.dailyResetTime;
      const currentToday = getToday(undefined, resetTime);
      const lastActive = userDocRef.current?.lastActiveDate;

      if (lastActive && lastActive < currentToday) {
        console.info(`[Layout] Day rollover detected (lastActive: ${lastActive}, today: ${currentToday}). Running gap processor...`);
        try {
          const { processGap } = await import("../features/strikes/services/gapProcessor");
          await processGap(lastActive, currentToday);
          await userStore.reload();
        } catch (e) {
          console.error("[Layout] Day rollover gap processor failed:", e);
        }
      }
    }, 60_000);

    return () => clearInterval(interval);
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
      const activeHabits = data.filter((h: any) => !h.startDate || h.startDate <= getToday(undefined, userDoc?.settings?.dailyResetTime));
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
    setCommandPaletteOpen((prev) => !prev);
  }, []);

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
      const activeHabits = habits.filter(h => !h.startDate || h.startDate <= getToday());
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

  // ── Render: Loading ────────────────────────────────────────────
  if (phase === "loading") {
    return (
      <div style={{ height: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <span className="t-meta">LOADING USER DATA...</span>
      </div>
    );
  }

  // ── Render: Onboarding ─────────────────────────────────────────
  if (phase === "onboarding") {
    return (
      <OnboardingFlow
        onComplete={async () => {
          // 1. Reload the user store to fetch the newly created doc
          await userStore.reload();
          
          // 2. Local sync of accent color if available
          const doc = userStore.userDoc;
          if (doc) {
            document.documentElement.style.setProperty("--accent", doc.aesthetics?.desktop?.accentColor ?? "#5B8DEF");
          }
          
          // 3. Transition to processing to run the gap processor
          setPhase("processing");
        }}
      />
    );
  }

  // ── Render: Processing gap ─────────────────────────────────────
  if (phase === "processing") {
    return (
      <div style={{ height: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <span className="t-meta">CHECKING MISSED DAYS...</span>
      </div>
    );
  }

  // ── Render: Welcome Back (auto-freeze) ─────────────────────────
  if (phase === "welcome_back" && frozenSince) {
    return (
      <WelcomeBack
        frozenSince={frozenSince}
        today={getToday()}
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
        navigate("/habits");
        setTimeout(() => window.dispatchEvent(new CustomEvent("w:open-habit-form")), 100);
      } else if (result === "redirect_todo") {
        navigate("/todos");
        setTimeout(() => window.dispatchEvent(new CustomEvent("w:open-todo-form")), 100);
      }
      // "resolved" means strikes are already reset — lockout auto-dismisses via onSnapshot
    } catch (err) {
      console.error("[Punishment] Failed to apply:", err);
      setShowPunishment(false);
    }
  };

  if (isMobile) {
    return (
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
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              style={{ width: "100%", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
            >
              <Outlet context={{ userDoc, gapResult }} />
            </motion.div>
          </AnimatePresence>
        </MobileLayout>

        <AnimatePresence>
          {commandPaletteOpen && (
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

        <UpdateHUD />
      </div>
    );
  }

  return (
    <div className="layout">
      <div inert={isLocked ? true : undefined} style={{ display: "contents" }}>
        <Sidebar
          strikeCount={strikes.current}
          strikeSystemEnabled={userDoc?.settings?.strikeSystemEnabled ?? true}
          globalStreak={globalStreak}
          isLockdownActive={isLockdownActive}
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
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              style={{ width: "100%", flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column" }}
            >
              <Outlet context={{ userDoc, gapResult }} />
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
      </div>
      <AnimatePresence>
        {commandPaletteOpen && (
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

      <UpdateHUD />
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
