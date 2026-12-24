import { useState, useEffect, MouseEvent } from "react";
import { motion } from "framer-motion";
import { Snowflake, Play, Calendar, ArrowRight, X, Minus } from "lucide-react";
import { isTauri } from "../../../shared/utils/tauri";
import { deactivateFreeze } from "../services/freezeService";
import { TextDecode } from "../../../shared/components/TextDecode/TextDecode";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { MagneticButton } from "../../../shared/components/MagneticButton/MagneticButton";
import {
  ProgressActionButton,
  ProgressActionState,
} from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { useToast } from "../../../shared/components/Toast/Toast";
import { MASK_REVEAL_VARIANTS } from "../../../shared/constants/motion";
import "./WelcomeBack.css";

interface WelcomeBackProps {
  frozenSince: string;
  today: string;
  onResume: () => void;
}

export function WelcomeBack({ frozenSince, today, onResume }: WelcomeBackProps) {
  const [resuming, setResuming] = useState(false);
  const [actionState, setActionState] = useState<ProgressActionState>("idle");
  const [appWindow, setAppWindow] = useState<any>(null);
  const { showToast } = useToast();
  const inTauri = isTauri();

  useEffect(() => {
    if (inTauri) {
      import("@tauri-apps/api/webviewWindow")
        .then(({ getCurrentWebviewWindow }) => {
          setAppWindow(getCurrentWebviewWindow());
        })
        .catch(console.error);
    }
  }, [inTauri]);

  const frozenDays = calculateFrozenDays(frozenSince, today);

  const handleResume = async () => {
    if (resuming) return;
    setResuming(true);
    setActionState("busy");
    try {
      await deactivateFreeze();
      setActionState("success");
      onResume();
    } catch (err) {
      console.error("Failed to deactivate freeze:", err);
      setActionState("error");
      setResuming(false);
      showToast("[ FAILED TO RESUME HABITS — RETRY ]");
    }
  };

  const handleDrag = (e: MouseEvent) => {
    if (e.button === 0 && appWindow) {
      appWindow.startDragging();
    }
  };

  return (
    <div className="welcome-back" data-tauri-drag-region onMouseDown={handleDrag}>
      {inTauri && (
        <header className="welcome-back__header" data-tauri-drag-region onMouseDown={handleDrag}>
          <div
            className="welcome-back__controls"
            data-tauri-drag-region="false"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="welcome-back__control-btn"
              onClick={() => appWindow && appWindow.minimize()}
              title="Minimize"
              aria-label="Minimize window"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              className="welcome-back__control-btn welcome-back__control-btn--close"
              onClick={() => appWindow && appWindow.close()}
              title="Close"
              aria-label="Close window"
            >
              <X size={14} />
            </button>
          </div>
        </header>
      )}

      <motion.div
        className="welcome-back__container"
        data-tauri-drag-region="false"
        onMouseDown={(e) => e.stopPropagation()}
        variants={MASK_REVEAL_VARIANTS}
        initial="hidden"
        animate="visible"
        exit="exit"
      >
        {/* Frost icon */}
        <div className="welcome-back__icon-ring" aria-hidden="true">
          <Snowflake size={40} strokeWidth={1.5} />
        </div>

        <h1 className="t-display welcome-back__title">
          <TextDecode text="[ WELCOME BACK ]" duration={340} />
        </h1>
        <p className="t-body welcome-back__subtitle prose-measure">
          Your habits were automatically paused while you were away.
          <br />
          No strikes were added during this time.
        </p>

        {/* Frozen range */}
        <div className="welcome-back__range">
          <div className="welcome-back__range-item">
            <Calendar size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="t-data">{formatDisplayDate(frozenSince)}</span>
          </div>
          <ArrowRight size={14} className="welcome-back__range-arrow" aria-hidden="true" />
          <div className="welcome-back__range-item">
            <Calendar size={14} strokeWidth={1.5} aria-hidden="true" />
            <span className="t-data">{formatDisplayDate(today)}</span>
          </div>
        </div>

        <p className="t-meta welcome-back__days">
          <OdometerNumber value={frozenDays} /> DAY{frozenDays !== 1 ? "S" : ""} FROZEN
        </p>

        {/* Resume button */}
        {actionState !== "idle" ? (
          <ProgressActionButton
            state={actionState}
            busyLabel="RESUMING..."
            successLabel="RESUMED"
            errorLabel="[ RETRY RESUME ]"
            className="welcome-back__resume"
            onClick={handleResume}
            disabled={resuming}
          >
            <Play size={16} strokeWidth={2} />
            <span>[ RESUME ALL HABITS ]</span>
          </ProgressActionButton>
        ) : (
          <MagneticButton
            className="welcome-back__resume"
            onClick={handleResume}
            strength={5}
          >
            <Play size={16} strokeWidth={2} aria-hidden="true" />
            <span>[ RESUME ALL HABITS ]</span>
          </MagneticButton>
        )}

        <p className="t-meta welcome-back__hint">
          ALL SCHEDULED HABITS WILL BE ACTIVE AGAIN
        </p>
      </motion.div>
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────────

function calculateFrozenDays(startDate: string, endDate: string): number {
  if (!startDate || !endDate) return 0;
  const s = new Date(startDate + "T12:00:00");
  const e = new Date(endDate + "T12:00:00");
  if (isNaN(s.getTime()) || isNaN(e.getTime())) return 0;
  return Math.max(0, Math.round((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24)));
}

function formatDisplayDate(dateStr: string): string {
  if (!dateStr) return "N/A";
  const d = new Date(dateStr + "T12:00:00");
  if (isNaN(d.getTime())) return "N/A";
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}
