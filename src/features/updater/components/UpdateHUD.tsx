/**
 * UpdateHUD.tsx — Evolution Protocol tactical overlay.
 *
 * Bottom-right HUD panel showing update state, download progress,
 * and the final reboot trigger. Only renders when the updater has
 * something to report (non-idle phase).
 */
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useUpdateManager, UpdatePhase } from "../hooks/useUpdateManager";
import { Download, RefreshCw, X, AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { ProgressActionButton } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { SPRING_LAYOUT, SPRING_MODAL } from "../../../shared/constants/motion";
import "./UpdateHUD.css";

function formatUpdateErrorFix(rawError: string | null): string {
  const lower = (rawError || "").toLowerCase();
  if (lower.includes("network") || lower.includes("fetch") || lower.includes("timeout")) {
    return "Check your internet connection or VPN and click Retry.";
  }
  if (lower.includes("permission") || lower.includes("access")) {
    return "Close any lingering W windows or restart as administrator, then retry.";
  }
  return "Retry downloading the update, or grab the latest installer from GitHub Releases.";
}

export function UpdateHUD() {
  const {
    phase,
    progress,
    updateInfo,
    error,
    startUpdate,
    reboot,
    dismiss,
  } = useUpdateManager();
  const [notesExpanded, setNotesExpanded] = useState(false);

  const visible = phase !== "idle" && phase !== "checking";

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="update-hud"
          className={`update-hud ${phase === "error" ? "update-hud--error" : ""}`}
          role={phase === "error" ? "alert" : "status"}
          aria-live={phase === "error" ? "assertive" : phase === "downloading" ? "off" : "polite"}
          initial={{ opacity: 0, y: 18, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 14, scale: 0.97 }}
          transition={SPRING_MODAL}
        >
          {/* Header */}
          <div className="update-hud__header">
            <span className="t-label">[ SYSTEM UPDATE ]</span>
            {(phase === "available" || phase === "error") && (
              <button
                type="button"
                className="update-hud__dismiss"
                onClick={dismiss}
                aria-label="Dismiss update notification"
              >
                <X size={13} />
              </button>
            )}
          </div>

          {/* Body — switches by phase */}
          <div className="update-hud__body">
            {renderPhase(phase, updateInfo, progress, error, notesExpanded, () =>
              setNotesExpanded((prev) => !prev)
            )}
          </div>

          {/* Actions */}
          <div className="update-hud__actions">
            {phase === "available" && (
              <ProgressActionButton
                className="update-hud__btn update-hud__btn--primary"
                state="idle"
                onClick={startUpdate}
              >
                <Download size={12} />
                <span>[ EVOLVE ]</span>
              </ProgressActionButton>
            )}

            {phase === "downloading" && (
              <ProgressActionButton
                className="update-hud__btn update-hud__btn--primary"
                state="busy"
                progress={progress?.percent ?? 0}
                busyLabel="DOWNLOADING"
                disabled
              >
                <Download size={12} />
                <span>[ DOWNLOADING ]</span>
              </ProgressActionButton>
            )}

            {phase === "ready" && (
              <ProgressActionButton
                className="update-hud__btn update-hud__btn--reboot"
                state="idle"
                onClick={reboot}
              >
                <RefreshCw size={12} />
                <span>[ RECALIBRATE &amp; REBOOT ]</span>
              </ProgressActionButton>
            )}

            {phase === "error" && (
              <ProgressActionButton
                className="update-hud__btn update-hud__btn--primary"
                state="error"
                errorLabel="[ RETRY UPDATE ]"
                onClick={startUpdate}
              >
                <RefreshCw size={12} />
                <span>[ RETRY ]</span>
              </ProgressActionButton>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ─── Phase renderer ──────────────────────────────────────────────
function renderPhase(
  phase: UpdatePhase,
  updateInfo: { version: string; body: string | null } | null,
  progress: { downloaded: number; total: number; percent: number } | null,
  error: string | null,
  notesExpanded: boolean,
  onToggleNotes: () => void
) {
  switch (phase) {
    case "available":
      return (
        <>
          <div className="update-hud__version">
            <span className="t-data" style={{ color: "var(--text-muted)" }}>
              CURRENT
            </span>
            <span className="t-data">→</span>
            <span className="t-data" style={{ color: "var(--accent)" }}>
              v{updateInfo?.version}
            </span>
          </div>
          {updateInfo?.body && (
            <div className="update-hud__notes-wrap">
              <motion.div
                initial={false}
                animate={{ height: notesExpanded ? "auto" : 40 }}
                transition={SPRING_LAYOUT}
                className={`update-hud__notes t-meta ${notesExpanded ? "is-expanded" : ""}`}
              >
                {updateInfo.body}
              </motion.div>
              {updateInfo.body.length > 60 && (
                <button
                  type="button"
                  className="update-hud__notes-toggle t-meta"
                  onClick={onToggleNotes}
                  aria-expanded={notesExpanded}
                >
                  <span>{notesExpanded ? "HIDE NOTES" : "SHOW NOTES"}</span>
                  {notesExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                </button>
              )}
            </div>
          )}
        </>
      );

    case "downloading":
      return (
        <>
          <div className="update-hud__status">
            <Download size={12} className="update-hud__spin" />
            <span className="t-meta">DOWNLOADING...</span>
            <span className="t-data" style={{ marginLeft: "auto" }}>
              <OdometerNumber value={Math.round(progress?.percent ?? 0)} suffix="%" />
            </span>
          </div>
          <div className="update-hud__bar">
            <motion.div
              className="update-hud__bar-fill"
              initial={false}
              animate={{ scaleX: Math.max(0, Math.min(1, (progress?.percent ?? 0) / 100)) }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              style={{ transformOrigin: "left center", width: "100%" }}
            />
          </div>
          {progress && (
            <div className="update-hud__bytes t-meta">
              {formatBytes(progress.downloaded)} / {formatBytes(progress.total)}
            </div>
          )}
        </>
      );

    case "ready":
      return (
        <div className="update-hud__status update-hud__status--ready">
          <CheckmarkDraw size={16} withCircle pulse color="var(--accent)" />
          <span className="t-body">Update installed. Reboot to apply.</span>
        </div>
      );

    case "error":
      return (
        <div className="update-hud__status update-hud__status--error" style={{ alignItems: "flex-start" }}>
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <div>
            <div className="t-meta">{error || "Update failed"}</div>
            <div className="t-meta" style={{ color: "var(--text-secondary)", marginTop: 4, fontSize: 10 }}>
              FIX: {formatUpdateErrorFix(error)}
            </div>
          </div>
        </div>
      );

    default:
      return null;
  }
}

// ─── Byte formatter ──────────────────────────────────────────────
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
