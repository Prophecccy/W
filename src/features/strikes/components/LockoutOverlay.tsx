import { useState, useRef, useEffect, type PointerEvent, type MouseEvent } from "react";
import { motion } from "framer-motion";
import { LucideIcon } from "../../../shared/components/IconPicker/LucideIcon";
import { TextDecode } from "../../../shared/components/TextDecode/TextDecode";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { ProgressActionButton, type ProgressActionState } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { MASK_REVEAL_VARIANTS } from "../../../shared/constants/motion";
import { isTauri } from "../../../shared/utils/tauri";
import { playMechanicalClick } from "../../../shared/services/tactileAudioService";
import "./LockoutOverlay.css";

interface LockoutOverlayProps {
  onResolve: () => void;
}

export function LockoutOverlay({ onResolve }: LockoutOverlayProps) {
  const [syncing, setSyncing] = useState(false);
  const [syncState, setSyncState] = useState<ProgressActionState>("idle");
  const [syncStatus, setSyncStatus] = useState<string | null>(null);
  const [syncHasError, setSyncHasError] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleSyncFromDrive = async () => {
    if (syncing) return;
    playMechanicalClick();
    setSyncing(true);
    setSyncState("busy");
    setSyncHasError(false);
    setSyncStatus("[ CONNECTING TO GOOGLE DRIVE... ]");
    try {
      const { getValidAccessToken } = await import("../../../shared/services/googleDriveService");
      let token = await getValidAccessToken();
      if (!token) {
        setSyncStatus("[ AUTHENTICATING... ]");
        const { signInWithGoogle } = await import("../../auth/services/authService");
        await signInWithGoogle();
        token = await getValidAccessToken();
      }

      if (!token) {
        setSyncState("error");
        setSyncHasError(true);
        setSyncStatus("[ SYNC FAILED: RE-AUTH REQUIRED — Check your Google popup & retry. ]");
        return;
      }

      setSyncStatus("[ CHECKING CLOUD STATE... ]");
      const { pullAndMergeFromGoogleDrive } = await import("../../../shared/services/localDb");
      const pulled = await pullAndMergeFromGoogleDrive(true);
      if (pulled) {
        playMechanicalClick();
        setSyncState("success");
        setSyncStatus("[ SYNC COMPLETE: REFRESHING... ]");
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (mountedRef.current && typeof window !== "undefined") {
            window.location.reload();
          }
        }, 800);
        return;
      } else {
        setSyncState("success");
        setSyncStatus("[ UP TO DATE ]");
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (mountedRef.current) {
            setSyncState("idle");
            setSyncStatus(null);
          }
        }, 3000);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "CHECK CONNECTION";
      console.error("[LockoutOverlay] Cloud sync failed:", err);
      setSyncState("error");
      setSyncHasError(true);
      setSyncStatus(`[ SYNC ERROR: ${msg} — Check internet/VPN and retry sync. ]`);
    } finally {
      setSyncing(false);
    }
  };

  const handleDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.target instanceof Element && (
      e.target.closest("button") ||
      e.target.closest("input") ||
      e.target.closest("a")
    )) return;

    if (isTauri()) {
      import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
        getCurrentWindow().startDragging();
      }).catch(() => {});
    }
  };

  const handleMinimize = async (e: MouseEvent) => {
    e.stopPropagation();
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().minimize();
    } catch {}
  };

  const handleClose = async (e: MouseEvent) => {
    e.stopPropagation();
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {}
  };

  return (
    <div
      className="lockout-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="System locked"
      onPointerDown={handleDrag}
    >
      <div className="lockout-overlay__vignette" />

      {isTauri() && (
        <div className="lockout-overlay__window-controls">
          <button
            type="button"
            className="lockout-overlay__win-btn"
            onClick={handleMinimize}
            title="Minimize"
            aria-label="Minimize window"
          >
            <LucideIcon name="Minus" size={14} />
          </button>
          <button
            type="button"
            className="lockout-overlay__win-btn lockout-overlay__win-btn--close"
            onClick={handleClose}
            title="Close"
            aria-label="Close window"
          >
            <LucideIcon name="X" size={14} />
          </button>
        </div>
      )}

      <motion.div
        className="lockout-overlay__content"
        variants={MASK_REVEAL_VARIANTS}
        initial="hidden"
        animate="visible"
      >
        <div className="lockout-overlay__icon-ring">
          <LucideIcon name="ShieldAlert" size={48} />
        </div>

        <h1 className="t-display lockout-overlay__title">
          <TextDecode text="[ SYSTEM LOCKED ]" duration={320} />
        </h1>

        <motion.p
          className="t-body lockout-overlay__desc prose-measure"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.08, duration: 0.25 }}
        >
          You have reached <OdometerNumber value={5} suffix="/5" /> strikes. All habit tracking is suspended until you resolve this lockout.
        </motion.p>

        <div className="lockout-overlay__strike-bar" aria-label="5 of 5 strikes accrued">
          {[0, 1, 2, 3, 4].map((i) => (
            <motion.div
              key={i}
              className="lockout-overlay__strike-pip filled"
              initial={{ scaleX: 0, opacity: 0.25 }}
              animate={{ scaleX: 1, opacity: 1 }}
              transition={{ delay: 0.14 + i * 0.06, duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              style={{ transformOrigin: "left center" }}
            />
          ))}
        </div>

        <div className="lockout-overlay__actions">
          <button
            type="button"
            className="lockout-overlay__resolve t-label"
            onClick={() => {
              playMechanicalClick();
              onResolve();
            }}
          >
            [ RESOLVE LOCKOUT ]
          </button>
          <ProgressActionButton
            className="lockout-overlay__sync t-label"
            state={syncState}
            busyLabel="[ SYNCING... ]"
            successLabel="SYNCED"
            errorLabel="RETRY SYNC"
            onClick={handleSyncFromDrive}
            disabled={syncing}
          >
            [ SYNC FROM GOOGLE DRIVE ]
          </ProgressActionButton>
        </div>
        {syncStatus && (
          <div
            role={syncHasError ? "alert" : "status"}
            className={`lockout-overlay__sync-status t-meta ${syncHasError ? "is-error" : ""}`}
          >
            {syncStatus}
          </div>
        )}
      </motion.div>
    </div>
  );
}
