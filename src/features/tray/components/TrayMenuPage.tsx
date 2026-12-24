import { useEffect, useState, useCallback, useRef, type ReactNode } from "react";
import { LayoutDashboard, AppWindow, StickyNote, Power } from "lucide-react";
import { isTauri } from "../../../shared/utils/tauri";
import { useSpotlightBorder } from "../../../shared/hooks/useSpotlightBorder";
import { playMechanicalClick, playSubtleThud } from "../../../shared/services/tactileAudioService";
import "./TrayMenuPage.css";

interface TrayState {
  widget_visible: boolean;
  sticky_visible: boolean;
  version: string;
}

async function safeInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T | undefined> {
  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<T>(cmd, args);
    } catch (e) {
      console.error(`safeInvoke failed for ${cmd}:`, e);
    }
  }
}

interface MenuItemProps {
  icon: ReactNode;
  label: string;
  pill?: string;
  pillVariant?: "active" | "hidden" | "neutral" | "danger";
  isDanger?: boolean;
  ariaPressed?: boolean;
  onClick: () => void;
}

function MenuItem({
  icon,
  label,
  pill,
  pillVariant = "neutral",
  isDanger = false,
  ariaPressed,
  onClick,
}: MenuItemProps) {
  const spotlight = useSpotlightBorder<HTMLButtonElement>();

  return (
    <button
      type="button"
      role="menuitem"
      aria-pressed={ariaPressed}
      className={`tray-menu-item ${isDanger ? "tray-menu-item--danger" : ""}`}
      onClick={onClick}
      onPointerEnter={spotlight.onPointerEnter}
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      <div className="tray-item-left">
        <span className="tray-item-icon">{icon}</span>
        <span className="tray-item-label">{label}</span>
      </div>
      {pill && (
        <span key={pill} className={`tray-item-pill tray-item-pill--${pillVariant}`}>
          {pill}
        </span>
      )}
    </button>
  );
}

export function TrayMenuPage() {
  const [isMenuVisible, setIsMenuVisible] = useState(() =>
    typeof document !== "undefined" ? document.hasFocus() : false
  );
  const [trayState, setTrayState] = useState<TrayState>({
    widget_visible: false,
    sticky_visible: false,
    version: "2.0.4",
  });
  const menuRef = useRef<HTMLDivElement>(null);

  const fetchStatus = useCallback(async () => {
    const res = await safeInvoke<TrayState>("get_tray_state");
    if (res) {
      setTrayState(res);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unlistenVisibility: (() => void) | undefined;

    fetchStatus();

    if (isTauri()) {
      import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen<boolean>("tray-menu-visibility", (event) => {
            if (!active) return;
            const visible = Boolean(event.payload);
            setIsMenuVisible(visible);
            if (visible) {
              fetchStatus();
            }
          })
        )
        .then((unsub) => {
          if (active) {
            unlistenVisibility = unsub;
          } else {
            unsub();
          }
        })
        .catch(() => {});
    }

    const handleFocus = () => {
      setIsMenuVisible(true);
      fetchStatus();
    };

    const handleBlur = () => {
      setIsMenuVisible(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        playSubtleThud();
        setIsMenuVisible(false);
        safeInvoke("tray_hide_menu");
        return;
      }

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
        if (!items || items.length === 0) return;
        e.preventDefault();
        const activeIdx = Array.from(items).indexOf(document.activeElement as HTMLButtonElement);
        const nextIdx =
          e.key === "ArrowDown"
            ? (activeIdx + 1) % items.length
            : (activeIdx - 1 + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };

    window.addEventListener("focus", handleFocus);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      active = false;
      if (unlistenVisibility) unlistenVisibility();
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [fetchStatus]);

  const handleShowMain = () => {
    playMechanicalClick();
    setIsMenuVisible(false);
    safeInvoke("tray_show_main");
  };

  const handleToggleWidget = async () => {
    playMechanicalClick();
    const newVisible = !trayState.widget_visible;
    setTrayState((prev) => ({ ...prev, widget_visible: newVisible }));
    setIsMenuVisible(false);
    await safeInvoke("tray_toggle_widget");
  };

  const handleToggleSticky = async () => {
    playMechanicalClick();
    const newVisible = !trayState.sticky_visible;
    setTrayState((prev) => ({ ...prev, sticky_visible: newVisible }));
    setIsMenuVisible(false);
    await safeInvoke("tray_toggle_sticky");
  };

  const handleQuit = () => {
    playSubtleThud();
    setIsMenuVisible(false);
    safeInvoke("tray_quit_app");
  };

  // Unmount frosted glass + animated rail while hidden so background WebView2 consumes ~0 CPU/GPU
  if (!isMenuVisible) {
    return null;
  }

  return (
    <div className="tray-menu-wrapper">
      <div className="tray-menu-chassis">
        {/* Top Accent Rail */}
        <div className="tray-menu-rail" />

        {/* Clean Header */}
        <div className="tray-menu-header">
          <span className="tray-menu-title">W</span>
          <span className="tray-menu-version">v{trayState.version}</span>
        </div>

        {/* Action Buttons */}
        <div className="tray-menu-body" role="menu" aria-label="W system tray actions" ref={menuRef}>
          <MenuItem
            icon={<LayoutDashboard size={15} />}
            label="Command Center"
            onClick={handleShowMain}
          />

          <MenuItem
            icon={<AppWindow size={15} />}
            label="Desktop Widget"
            pill={trayState.widget_visible ? "Visible" : "Hidden"}
            pillVariant={trayState.widget_visible ? "active" : "hidden"}
            ariaPressed={trayState.widget_visible}
            onClick={handleToggleWidget}
          />

          <MenuItem
            icon={<StickyNote size={15} />}
            label="Sticky Notes"
            pill={trayState.sticky_visible ? "Visible" : "Hidden"}
            pillVariant={trayState.sticky_visible ? "active" : "hidden"}
            ariaPressed={trayState.sticky_visible}
            onClick={handleToggleSticky}
          />

          <div className="tray-menu-separator" role="separator" />

          <MenuItem
            icon={<Power size={15} />}
            label="Quit W"
            isDanger={true}
            onClick={handleQuit}
          />
        </div>
      </div>
    </div>
  );
}
