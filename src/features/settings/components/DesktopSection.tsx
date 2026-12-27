import { useState, useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Monitor, RefreshCw, Download, Move, ArrowDownCircle, Power } from "lucide-react";
import { isTauri, openExternalLink } from "../../../shared/utils/tauri";
import { formatAppVersion } from "../../../shared/utils/version";
import { resetWidgetPosition } from "../../widget/services/widgetPositionStore";
import { useToast } from "../../../shared/components/Toast/Toast";
import { useUpdateManager } from "../../updater/hooks/useUpdateManager";
import { useDeviceContext } from "../../../shared/hooks/useDeviceContext";
import { TactileToggle } from "../../../shared/components/TactileToggle/TactileToggle";
import { MagneticButton } from "../../../shared/components/MagneticButton/MagneticButton";
import { ProgressActionButton, type ProgressActionState } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { ICON_BLUR_SWAP_VARIANTS } from "../../../shared/constants/motion";
import "./DesktopSection.css";

export function DesktopSection() {
  const { isMobile } = useDeviceContext();
  const { showToast } = useToast();
  const { phase, startUpdate, reboot } = useUpdateManager();
  const [appVersion, setAppVersion] = useState("...");
  const [autostartEnabled, setAutostartEnabled] = useState(true);
  const [relaunchState, setRelaunchState] = useState<ProgressActionState>("idle");
  const [resetState, setResetState] = useState<ProgressActionState>("idle");
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const inTauri = isTauri();

  const scheduleReset = (fn: () => void, ms = 1400) => {
    const id = setTimeout(fn, ms);
    timersRef.current.push(id);
  };

  useEffect(() => {
    return () => {
      timersRef.current.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    if (inTauri) {
      // Dynamically read real app version from Tauri
      import('@tauri-apps/api/app').then(({ getVersion }) =>
        getVersion().then(v => setAppVersion(formatAppVersion(v)))
      ).catch(() => setAppVersion(formatAppVersion(__APP_VERSION__)));

      // Check actual autostart state from the plugin (default false on error to avoid misleading UI)
      import('@tauri-apps/plugin-autostart').then(({ isEnabled }) => {
        isEnabled().then(enabled => setAutostartEnabled(enabled)).catch(() => setAutostartEnabled(false));
      }).catch(() => setAutostartEnabled(false));
    }
  }, [inTauri]);

  const handleAutostartToggle = async () => {
    if (!inTauri) return;
    try {
      const { enable, disable } = await import('@tauri-apps/plugin-autostart');
      if (autostartEnabled) {
        await disable();
        setAutostartEnabled(false);
        showToast("[ STARTUP DISABLED ]");
      } else {
        await enable();
        setAutostartEnabled(true);
        showToast("[ STARTUP ENABLED ]");
      }
    } catch {
      showToast("[ FAILED TO CHANGE STARTUP SETTING ]");
    }
  };

  const handleResetPosition = async () => {
    setResetState("busy");
    try {
      await resetWidgetPosition();
      showToast("[ WIDGET POSITION RESET ]");
      window.dispatchEvent(new CustomEvent("w:launch-widget"));
      setResetState("success");
      scheduleReset(() => setResetState("idle"));
    } catch {
      setResetState("error");
      showToast("[ FAILED TO RESET WIDGET POSITION ]");
      scheduleReset(() => setResetState("idle"), 2000);
    }
  };

  const handleRelaunch = () => {
    setRelaunchState("busy");
    window.dispatchEvent(new CustomEvent("w:launch-widget"));
    showToast("[ RE-LAUNCHING WIDGET... ]");
    scheduleReset(() => {
      setRelaunchState("success");
      scheduleReset(() => setRelaunchState("idle"), 1200);
    }, 320);
  };

  const handleCheckUpdate = () => {
    window.dispatchEvent(new CustomEvent("w:check-update"));
  };

  if (isMobile) {
    return null;
  }

  if (!inTauri) {
    return (
      <div className="settings-section" id="settings-desktop">
        <h2 className="settings-section__header t-label">[ DESKTOP &amp; WIDGET ]</h2>
        <div className="settings-section__content">
          <div className="desktop-card">
            <div className="desktop-card__header">
              <div className="desktop-card__icon">
                <Monitor size={24} />
              </div>
              <span className="desktop-card__title">Get the [ W ] Desktop Experience</span>
            </div>
            
            <p className="desktop-card__desc t-body prose-measure">
              For the full experience, download the desktop application. It includes our unique{" "}
              <strong>Always-on-Desktop Widget</strong> that stays pinned behind your windows.
            </p>

            <div className="desktop-card__features">
              <span className="desktop-feature-tag">Always-on-Desktop Widget</span>
              <span className="desktop-feature-tag">Global Hotkeys</span>
              <span className="desktop-feature-tag">Offline Support</span>
              <span className="desktop-feature-tag">Low System Impact</span>
            </div>

            <MagneticButton
              className="desktop-btn--hero"
              onClick={() => openExternalLink("https://github.com/Prophecccy/W/releases/latest")}
            >
              <Download size={18} strokeWidth={2.5} />
              <span>DOWNLOAD FOR WINDOWS</span>
            </MagneticButton>
          </div>
        </div>
      </div>
    );
  }

  const updateButtonState: ProgressActionState =
    phase === "checking" || phase === "downloading"
      ? "busy"
      : phase === "ready"
        ? "success"
        : phase === "error"
          ? "error"
          : "idle";

  return (
    <div className="settings-section" id="settings-desktop">
      <h2 className="settings-section__header t-label">[ DESKTOP &amp; WIDGET ]</h2>
      <div className="settings-section__content">

        {/* Widget Controls Card */}
        <div className="desktop-card">
          <div className="desktop-card__header">
            <div className="desktop-card__icon">
              <Monitor size={20} />
            </div>
            <span className="desktop-card__title">Desktop Environment Active</span>
          </div>

          <p className="desktop-card__desc t-meta prose-measure">
            You are currently running the native desktop application.
            Use the controls below to manage your widget windows.
          </p>

          <div className="desktop-controls">
            <ProgressActionButton
              className="desktop-btn"
              state={relaunchState}
              busyLabel="LAUNCHING..."
              successLabel="LAUNCHED"
              onClick={handleRelaunch}
            >
              <RefreshCw size={14} />
              <span className="t-label">RE-LAUNCH WIDGET</span>
            </ProgressActionButton>
            <ProgressActionButton
              className="desktop-btn"
              state={resetState}
              busyLabel="RESETTING..."
              successLabel="RESET"
              errorLabel="RETRY"
              onClick={handleResetPosition}
            >
              <Move size={14} />
              <span className="t-label">RESET WIDGET POSITION</span>
            </ProgressActionButton>
          </div>

          {/* Launch on Startup Toggle */}
          <div className="desktop-startup-row">
            <div className="desktop-startup-row__label">
              <Power size={14} style={{ color: autostartEnabled ? "var(--accent)" : undefined }} />
              <div>
                <span className="t-body">Launch on Startup</span>
                <p className="t-meta" style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                  Starts W automatically in the system tray when Windows boots.
                </p>
              </div>
            </div>
            <TactileToggle
              checked={autostartEnabled}
              onChange={handleAutostartToggle}
              ariaLabel="Toggle launch on startup"
            />
          </div>
        </div>

        {/* Update Card — Visually Separate */}
        <div className="desktop-card desktop-card--update">
          <div className="desktop-card__header">
            <div className="desktop-card__icon desktop-card__icon--update">
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={phase}
                  variants={ICON_BLUR_SWAP_VARIANTS}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                  style={{ display: "inline-flex" }}
                >
                  {phase === "available" ? <Download size={20} /> : phase === "ready" ? <RefreshCw size={20} /> : <ArrowDownCircle size={20} />}
                </motion.span>
              </AnimatePresence>
            </div>
            <div>
              <span className="desktop-card__title">Software Updates</span>
              <span className="desktop-card__version t-meta">{appVersion}</span>
            </div>
          </div>

          {phase === "available" && (
            <p className="desktop-card__desc t-body" style={{ color: "var(--accent)" }}>
              A new version is available! Click below to download and install.
            </p>
          )}

          {phase === "ready" && (
            <p className="desktop-card__desc t-body" style={{ color: "var(--accent)" }}>
              Update downloaded. Restart to apply.
            </p>
          )}

          {phase === "error" && (
            <p className="desktop-card__desc t-meta" role="alert" style={{ color: "var(--strike-red)" }}>
              Update check failed. Verify network access to GitHub Releases and retry.
            </p>
          )}

          <div className="desktop-controls">
            {phase === "available" ? (
              <ProgressActionButton
                className="desktop-btn desktop-btn--accent"
                state="idle"
                onClick={startUpdate}
              >
                <Download size={14} />
                <span className="t-label">DOWNLOAD &amp; INSTALL</span>
              </ProgressActionButton>
            ) : phase === "ready" ? (
              <ProgressActionButton
                className="desktop-btn desktop-btn--accent"
                state="idle"
                onClick={reboot}
              >
                <RefreshCw size={14} />
                <span className="t-label">RESTART NOW</span>
              </ProgressActionButton>
            ) : (
              <ProgressActionButton
                className="desktop-btn"
                state={updateButtonState}
                busyLabel={phase === "downloading" ? "DOWNLOADING..." : "CHECKING..."}
                errorLabel="RETRY CHECK"
                onClick={handleCheckUpdate}
              >
                <RefreshCw size={14} />
                <span className="t-label">CHECK FOR UPDATES</span>
              </ProgressActionButton>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
