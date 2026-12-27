import {
  useState,
  useRef,
  useEffect,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Search,
  Minus,
  Square,
  X,
  Download,
  Snowflake,
  HelpCircle,
  ChevronDown,
  LayoutDashboard,
  Target,
  ListChecks,
  Clock,
  Shield,
  BarChart3,
  BookOpen,
  Settings,
  Menu,
} from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useUpdateManager } from "../../../features/updater/hooks/useUpdateManager";
import { GoogleDriveIcon } from "../GoogleDriveIcon/GoogleDriveIcon";
import {
  ELASTIC_PILL_TRANSITION,
  ICON_BLUR_SWAP_VARIANTS,
  ORIGIN_MENU_VARIANTS,
} from "../../constants/motion";
import "./Topbar.css";

// Pre-import so startDragging fires instantly on pointer-down (no async delay)
let _getCurrentWindow: (() => any) | null = null;
import("@tauri-apps/api/window")
  .then((m) => {
    _getCurrentWindow = m.getCurrentWindow;
  })
  .catch(() => {});

interface TopbarProps {
  onCommandPaletteOpen: () => void;
  isFrozen?: boolean;
  onToggleNavDrawer?: () => void;
  isNavDrawerOpen?: boolean;
}

const TITLE_MAP: Record<string, string> = {
  "/": "[ DASHBOARD ]",
  "/habits": "[ HABITS ]",
  "/todos": "[ TODOS ]",
  "/timetable": "[ TIMETABLE ]",
  "/logbook": "[ LOGBOOK ]",
  "/analytics": "[ ANALYTICS ]",
  "/settings": "[ SETTINGS ]",
  "/lockdown": "[ LOCKDOWN ]",
  "/manual": "[ MANUAL ]",
};

const BASE_QUICK_ROUTES = [
  { to: "/", label: "[ DASHBOARD ]", icon: LayoutDashboard },
  { to: "/habits", label: "[ HABITS ]", icon: Target },
  { to: "/todos", label: "[ TODOS ]", icon: ListChecks },
  { to: "/timetable", label: "[ TIMETABLE ]", icon: Clock },
  { to: "/logbook", label: "[ LOGBOOK ]", icon: BookOpen },
  { to: "/analytics", label: "[ ANALYTICS ]", icon: BarChart3 },
  { to: "/manual", label: "[ MANUAL ]", icon: HelpCircle },
  { to: "/settings", label: "[ SETTINGS ]", icon: Settings },
];

export function Topbar({
  onCommandPaletteOpen,
  isFrozen = false,
  onToggleNavDrawer,
  isNavDrawerOpen = false,
}: TopbarProps) {
  const { phase, startUpdate } = useUpdateManager();
  const location = useLocation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [isDriveExpired, setIsDriveExpired] = useState(false);
  const [isReauthing, setIsReauthing] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const titleBtnRef = useRef<HTMLButtonElement>(null);
  const menuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    let active = true;
    const checkStatus = async () => {
      if (localStorage.getItem("driveLinked") === "true") {
        try {
          const { getValidAccessToken } = await import("../../../shared/services/googleDriveService");
          const token = await getValidAccessToken();
          if (active && !token) {
            setIsDriveExpired(true);
          }
        } catch {
          if (active) setIsDriveExpired(true);
        }
      }
    };
    checkStatus();

    const handleExpired = () => {
      if (localStorage.getItem("driveLinked") === "true") {
        setIsDriveExpired(true);
      }
    };
    const handleLinked = () => setIsDriveExpired(false);
    const handleUnlinked = () => setIsDriveExpired(false);

    window.addEventListener("w:gdrive-session-expired", handleExpired);
    window.addEventListener("w:gdrive-linked", handleLinked);
    window.addEventListener("w:gdrive-unlinked", handleUnlinked);
    window.addEventListener("w:gdrive-session-valid", handleLinked);
    window.addEventListener("w:data-synced", handleLinked);

    return () => {
      active = false;
      window.removeEventListener("w:gdrive-session-expired", handleExpired);
      window.removeEventListener("w:gdrive-linked", handleLinked);
      window.removeEventListener("w:gdrive-unlinked", handleUnlinked);
      window.removeEventListener("w:gdrive-session-valid", handleLinked);
      window.removeEventListener("w:data-synced", handleLinked);
    };
  }, []);

  const handleReauth = async (e: ReactMouseEvent) => {
    e.stopPropagation();
    setIsReauthing(true);
    let linked = false;
    try {
      const { signInWithGoogle } = await import("../../../features/auth/services/authService");
      await signInWithGoogle();
      linked = true;
      setIsDriveExpired(false);
      const { pullAndMergeFromGoogleDrive } = await import("../../../shared/services/localDb");
      await pullAndMergeFromGoogleDrive(true);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("w:toast", {
            detail: "[ GOOGLE DRIVE RE-LINKED & SYNCED ]",
          })
        );
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error("[Topbar] Re-authentication failed:", err);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("w:toast", {
            detail: linked
              ? `[ RE-LINKED, SYNC FAILED: ${errMsg} ]`
              : `[ RE-LINK FAILED: ${errMsg} ]`,
          })
        );
      }
    } finally {
      setIsReauthing(false);
    }
  };

  const handleUnfreeze = async (e: ReactMouseEvent) => {
    e.stopPropagation();
    try {
      const { deactivateFreeze } = await import("../../../features/freeze/services/freezeService");
      await deactivateFreeze();
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("w:toast", {
            detail: "[ HABITS RESUMED — FREEZE DEACTIVATED ]",
          })
        );
      }
    } catch (err) {
      console.error("[Topbar] Failed to deactivate freeze:", err);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("w:toast", {
            detail: "[ FAILED TO RESUME — TRY AGAIN ]",
          })
        );
      }
    }
  };

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    requestAnimationFrame(() => {
      menuItemRefs.current[0]?.focus();
    });
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMenuOpen(false);
        titleBtnRef.current?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
        const items = menuItemRefs.current.filter(Boolean) as HTMLButtonElement[];
        if (items.length === 0) return;
        e.preventDefault();
        const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement);
        let nextIdx = 0;
        if (e.key === "Home") nextIdx = 0;
        else if (e.key === "End") nextIdx = items.length - 1;
        else if (e.key === "ArrowDown") nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length;
        else if (e.key === "ArrowUp") nextIdx = activeIdx < 0 ? items.length - 1 : (activeIdx - 1 + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const handleMinimize = async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().minimize();
    } catch {
      /* running in browser, no-op */
    }
  };

  const handleMaximize = async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const isMaximized = await win.isMaximized();
      isMaximized ? await win.unmaximize() : await win.maximize();
    } catch {
      /* running in browser, no-op */
    }
  };

  const handleClose = async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {
      /* running in browser, no-op */
    }
  };

  const isTauri = "__TAURI_INTERNALS__" in window;
  const currentTitle = TITLE_MAP[location.pathname] || "[ DASHBOARD ]";
  const quickRoutes = isTauri
    ? [
        ...BASE_QUICK_ROUTES.slice(0, 5),
        { to: "/lockdown", label: "[ LOCKDOWN ]", icon: Shield },
        ...BASE_QUICK_ROUTES.slice(5),
      ]
    : BASE_QUICK_ROUTES;

  const handleDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.target === e.currentTarget) {
      if (_getCurrentWindow) {
        _getCurrentWindow().startDragging();
      } else {
        import("@tauri-apps/api/window")
          .then(({ getCurrentWindow }) => {
            _getCurrentWindow = getCurrentWindow;
            getCurrentWindow().startDragging();
          })
          .catch(() => {});
      }
    }
  };

  return (
    <header className="topbar" onPointerDown={handleDrag}>
      <div className="topbar__left">
        {onToggleNavDrawer && (
          <button
            className={`topbar__drawer-toggle-btn ${isNavDrawerOpen ? "topbar__drawer-toggle-btn--active" : ""}`}
            onClick={onToggleNavDrawer}
            title={isNavDrawerOpen ? "Close navigation" : "Open navigation menu"}
            type="button"
            aria-label={isNavDrawerOpen ? "Close navigation drawer" : "Open navigation drawer"}
            aria-expanded={isNavDrawerOpen}
          >
            <AnimatePresence mode="wait" initial={false}>
              {isNavDrawerOpen ? (
                <motion.span
                  key="close"
                  className="topbar__icon-swap"
                  variants={ICON_BLUR_SWAP_VARIANTS}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                >
                  <X size={16} strokeWidth={1.5} aria-hidden="true" />
                </motion.span>
              ) : (
                <motion.span
                  key="menu"
                  className="topbar__icon-swap"
                  variants={ICON_BLUR_SWAP_VARIANTS}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                >
                  <Menu size={16} strokeWidth={1.5} aria-hidden="true" />
                </motion.span>
              )}
            </AnimatePresence>
          </button>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <button
            type="button"
            className="topbar__search-btn"
            onClick={onCommandPaletteOpen}
            title="Search (Ctrl+K)"
            aria-label="Open command palette"
          >
            <Search size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="t-meta topbar__search-meta">CTRL+K</span>
          </button>
          <button
            type="button"
            className="topbar__search-btn topbar__help-btn"
            onClick={() => navigate("/manual")}
            title="Field Manual (Ctrl+/)"
            aria-label="Open field manual"
          >
            <HelpCircle size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="t-meta">MANUAL</span>
          </button>
        </div>
        <div className="topbar__title-wrapper" ref={dropdownRef}>
          <button
            ref={titleBtnRef}
            className="topbar__title-btn"
            onClick={() => setMenuOpen((prev) => !prev)}
            type="button"
            title="Switch section"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <span className="topbar__title">{currentTitle}</span>
            <ChevronDown
              size={11}
              aria-hidden="true"
              className={`topbar__title-chevron ${menuOpen ? "topbar__title-chevron--open" : ""}`}
            />
          </button>
          {isFrozen && (
            <button
              type="button"
              className="topbar__freeze-indicator"
              onClick={handleUnfreeze}
              title="Habits are currently frozen. Click to resume all habits."
            >
              <Snowflake size={11} strokeWidth={2} aria-hidden="true" />
              <span>[ FROZEN — CLICK TO RESUME ]</span>
            </button>
          )}
          {isDriveExpired && (
            <button
              type="button"
              className="topbar__freeze-indicator"
              style={{
                borderColor: "rgba(248, 113, 113, 0.5)",
                color: "var(--strike-red)",
                background: "rgba(248, 113, 113, 0.08)",
              }}
              onClick={handleReauth}
              disabled={isReauthing}
              aria-busy={isReauthing || undefined}
              title="Google Drive session expired. Click to re-link and sync today's completed habits."
            >
              <GoogleDriveIcon size={11} />
              <span>{isReauthing ? "[ RE-LINKING... ]" : "[ SYNC PENDING — RE-LINK ]"}</span>
            </button>
          )}

          <AnimatePresence>
            {menuOpen && (
              <motion.div
                role="menu"
                aria-label="Quick section navigation"
                className="topbar__nav-dropdown"
                style={{ transformOrigin: "top left" }}
                variants={ORIGIN_MENU_VARIANTS}
                initial="hidden"
                animate="visible"
                exit="exit"
              >
                {quickRoutes.map((route, idx) => {
                  const isActive = location.pathname === route.to;
                  const Icon = route.icon;
                  return (
                    <button
                      ref={(el) => {
                        menuItemRefs.current[idx] = el;
                      }}
                      key={route.to}
                      type="button"
                      role="menuitem"
                      className={`topbar__nav-dropdown-item ${
                        isActive ? "topbar__nav-dropdown-item--active" : ""
                      }`}
                      onClick={() => {
                        navigate(route.to);
                        setMenuOpen(false);
                      }}
                    >
                      {isActive && (
                        <motion.span
                          layoutId="topbar-dropdown-active-pill"
                          className="topbar__nav-dropdown-active-bg"
                          transition={ELASTIC_PILL_TRANSITION}
                        />
                      )}
                      <Icon size={14} aria-hidden="true" style={{ position: "relative", zIndex: 1 }} />
                      <span style={{ position: "relative", zIndex: 1 }}>{route.label}</span>
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {isTauri && (
        <div className="topbar__window-controls">
          {phase === "available" && (
            <button
              type="button"
              className="topbar__update-btn"
              onClick={startUpdate}
              title="Update Available"
            >
              <Download size={14} strokeWidth={1.5} aria-hidden="true" />
              <span className="t-meta">UPDATE</span>
            </button>
          )}
          <button
            type="button"
            className="topbar__win-btn"
            onClick={handleMinimize}
            aria-label="Minimize window"
          >
            <Minus size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="topbar__win-btn"
            onClick={handleMaximize}
            aria-label="Maximize or restore window"
          >
            <Square size={12} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="topbar__win-btn topbar__win-btn--close"
            onClick={handleClose}
            aria-label="Close window"
          >
            <X size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      )}
    </header>
  );
}
