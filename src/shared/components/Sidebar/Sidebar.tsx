import { useState, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { NavLink } from "react-router-dom";
import { motion } from "framer-motion";
import { SPRING_TACTILE } from "../../constants/motion";
import { playMechanicalClick } from "../../services/tactileAudioService";
import {
  LayoutDashboard,
  ListChecks,
  Clock,
  BarChart3,
  Settings,
  AlertTriangle,
  Download,
  Target,
  Shield,
  Lock,
  BookOpen,
  HelpCircle,
  X,
} from "lucide-react";
import { FlameIcon } from "../FlameIcon/FlameIcon";
import { OdometerNumber } from "../OdometerNumber/OdometerNumber";
import { isTauri, isMobileWeb } from "../../utils/tauri";
import { formatAppVersion } from "../../utils/version";
import { useAuthContext } from "../../../features/auth/context";
import { GoogleDriveIcon } from "../GoogleDriveIcon/GoogleDriveIcon";
import "./Sidebar.css";

interface SidebarProps {
  strikeCount?: number;
  strikeSystemEnabled?: boolean;
  globalStreak?: number;
  isLockdownActive?: boolean;
  habitsCount?: number;
  todosCount?: number;
  isFrozen?: boolean;
  isDrawerOpen?: boolean;
  onCloseDrawer?: () => void;
}

export function Sidebar({
  strikeCount = 0,
  strikeSystemEnabled = true,
  globalStreak = 0,
  isLockdownActive = false,
  habitsCount = 0,
  todosCount = 0,
  isFrozen = false,
  isDrawerOpen = false,
  onCloseDrawer,
}: SidebarProps) {
  const { isDriveLinked } = useAuthContext();
  const [appVersion, setAppVersion] = useState("...");
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 768px)").matches : false
  );
  const swipeStartRef = useRef<{ x: number; y: number; id: number } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => setIsCompactViewport(e.matches);
    setIsCompactViewport(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (isTauri()) {
      import("@tauri-apps/api/app")
        .then(({ getVersion }) => getVersion().then((v) => setAppVersion(formatAppVersion(v))))
        .catch(() => setAppVersion(formatAppVersion(__APP_VERSION__)));
    } else {
      setAppVersion(formatAppVersion(__APP_VERSION__));
    }
  }, []);

  const isWarning = strikeCount >= 3;
  const isLocked = strikeCount >= 5;

  const activeNavItems = [
    { to: "/", icon: LayoutDashboard, label: "Dashboard" },
    { to: "/habits", icon: Target, label: "Habits" },
    { to: "/todos", icon: ListChecks, label: "Todos" },
    { to: "/timetable", icon: Clock, label: "Timetable" },
    { to: "/logbook", icon: BookOpen, label: "Logbook" },
    ...(isTauri() ? [{ to: "/lockdown", icon: Shield, label: "Lockdown" }] : []),
    { to: "/analytics", icon: BarChart3, label: "Analytics" },
    { to: "/manual", icon: HelpCircle, label: "Manual" },
    { to: "/settings", icon: Settings, label: "Settings" },
  ];

  const handleDrawerPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!isDrawerOpen || !onCloseDrawer || e.pointerType === "mouse") return;
    swipeStartRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };

  const handleDrawerPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || start.id !== e.pointerId || !onCloseDrawer) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (dx < -60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      playMechanicalClick();
      onCloseDrawer();
    }
  };

  const isHiddenMobileDrawer = isCompactViewport && !isDrawerOpen;

  return (
    <aside
      className={`sidebar ${isFrozen ? "sidebar--frozen" : ""} ${isDrawerOpen ? "sidebar--drawer-open" : ""}`}
      inert={isHiddenMobileDrawer ? true : undefined}
      aria-hidden={isHiddenMobileDrawer ? true : undefined}
      onPointerDown={handleDrawerPointerDown}
      onPointerUp={handleDrawerPointerUp}
      onPointerCancel={() => {
        swipeStartRef.current = null;
      }}
    >
      <div className="sidebar__header-row">
        <div className={`sidebar__logo t-display ${isFrozen ? "sidebar__logo--frozen" : ""}`}>
          {isFrozen ? "✳ [ W ]" : "[ W ]"}
        </div>
        {onCloseDrawer && (
          <button
            className="sidebar__drawer-close-btn"
            onClick={onCloseDrawer}
            title="Close navigation drawer"
            type="button"
            aria-label="Close navigation"
          >
            <X size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      <nav className="sidebar__nav" aria-label="Main Navigation">
        {activeNavItems.map((item) => (
          <NavLink
            key={item.to}
            to={isLocked ? "#" : item.to}
            title={isLocked ? `${item.label} (locked: 5/5 strikes reached)` : item.label}
            aria-disabled={isLocked || undefined}
            {...(isLocked ? { "aria-current": undefined } : {})}
            tabIndex={isLocked ? -1 : undefined}
            onClick={(e) => {
              if (isLocked) {
                e.preventDefault();
                window.dispatchEvent(
                  new CustomEvent("w:toast", {
                    detail: "[ LOCKED — RESOLVE 5/5 STRIKES TO NAVIGATE ]",
                  })
                );
              } else {
                playMechanicalClick();
                onCloseDrawer?.();
              }
            }}
            end={item.to === "/"}
            className={({ isActive }) =>
              `sidebar__link t-body${isActive && !isLocked ? " sidebar__link--active" : ""}${isLocked ? " sidebar__link--disabled" : ""}`
            }
          >
            {({ isActive }) => (
              <>
                {isActive && !isLocked && (
                  <motion.div
                    layoutId="sidebar-active-indicator"
                    className="sidebar__active-pill"
                    transition={SPRING_TACTILE}
                  />
                )}
                <item.icon
                  size={16}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  style={{ position: "relative", zIndex: 1 }}
                />
                <span style={{ position: "relative", zIndex: 1 }}>{item.label}</span>
                {item.label === "Logbook" && (
                  <GoogleDriveIcon
                    size={12}
                    ariaLabel={isDriveLinked ? "Google Drive linked" : "Google Drive not linked"}
                    style={{
                      marginLeft: "auto",
                      position: "relative",
                      zIndex: 1,
                      color: isDriveLinked ? "var(--accent)" : "rgba(255, 255, 255, 0.15)",
                    }}
                  />
                )}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="sidebar__divider" />

      <div className="sidebar__stats">
        <span className="sidebar__stats-label t-label">QUICK STATS</span>
        <div className="sidebar__stat" title="Global App Streak">
          <FlameIcon streak={globalStreak} />
          <span className="t-data">
            <OdometerNumber value={globalStreak} />
          </span>
        </div>
        {strikeSystemEnabled && (
          <div
            className={`sidebar__stat sidebar__stat--strikes${isWarning ? " sidebar__stat--warning" : ""}${isLocked ? " sidebar__stat--locked" : ""}`}
            title={isLocked ? "Strike lockout active (5/5)" : `Current strikes: ${strikeCount} of 5`}
          >
            <AlertTriangle size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="t-data">
              <OdometerNumber value={strikeCount} suffix="/5" />
            </span>
          </div>
        )}
        <div className="sidebar__stat" title="Active Habits">
          <Target size={14} strokeWidth={1.5} aria-hidden="true" style={{ color: "var(--accent)" }} />
          <span className="t-data">
            <OdometerNumber value={habitsCount} /> <span className="sidebar__stat-text">Habits</span>
          </span>
        </div>
        <div className="sidebar__stat" title="Active Todos">
          <ListChecks size={14} strokeWidth={1.5} aria-hidden="true" style={{ color: "var(--accent)" }} />
          <span className="t-data">
            <OdometerNumber value={todosCount} /> <span className="sidebar__stat-text">Todos</span>
          </span>
        </div>
      </div>

      <div className="sidebar__divider" />

      {isLockdownActive && (
        <div className="sidebar__lockdown sidebar__lockdown--active" role="status">
          <Lock size={12} className="sidebar__lockdown-icon" aria-hidden="true" />
          <span className="sidebar__lockdown-text">LOCKDOWN</span>
        </div>
      )}

      {isLockdownActive && <div className="sidebar__divider" />}

      {!isTauri() && !isMobileWeb() && (
        <div className="sidebar__download-wrapper" style={{ padding: "0 10px 16px 10px" }}>
          <a
            href="https://github.com/Prophecccy/W/releases/latest"
            target="_blank"
            rel="noopener noreferrer"
            className="sidebar__download-btn"
          >
            <Download size={14} aria-hidden="true" />
            <span className="t-body">GET DESKTOP APP</span>
          </a>
        </div>
      )}

      <div className="sidebar__version">{appVersion}</div>
    </aside>
  );
}
