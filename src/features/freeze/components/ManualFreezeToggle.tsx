import { useState, useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Snowflake, Play, Pause } from "lucide-react";
import {
  getFreezeState,
  activateFreeze,
  deactivateFreeze,
} from "../services/freezeService";
import { FreezeState } from "../types";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";
import { TactileToggle } from "../../../shared/components/TactileToggle/TactileToggle";
import {
  ProgressActionButton,
  ProgressActionState,
} from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { useToast } from "../../../shared/components/Toast/Toast";
import { ICON_BLUR_SWAP_VARIANTS } from "../../../shared/constants/motion";
import "./ManualFreezeToggle.css";

export function ManualFreezeToggle() {
  const [freeze, setFreeze] = useState<FreezeState | null>(null);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [actionState, setActionState] = useState<ProgressActionState>("idle");
  const { showToast } = useToast();
  const mountedRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    loadFreezeState();
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function loadFreezeState() {
    try {
      const state = await getFreezeState();
      setFreeze(state);
    } catch {
      setFreeze(null);
    } finally {
      setLoading(false);
    }
  }

  async function handleToggle() {
    if (toggling) return;
    setToggling(true);
    setActionState("busy");
    try {
      if (freeze?.active) {
        await deactivateFreeze();
        showToast("[ HABIT FREEZE ENDED ]");
      } else {
        await activateFreeze("manual");
        showToast("[ HABIT FREEZE ACTIVATED ]");
      }
      await loadFreezeState();
      if (!mountedRef.current) return;
      setActionState("success");
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current) setActionState("idle");
      }, 900);
    } catch (err) {
      console.error("Failed to toggle freeze:", err);
      if (!mountedRef.current) return;
      setActionState("error");
      showToast("[ FAILED TO UPDATE FREEZE STATE ]");
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current) setActionState("idle");
      }, 1600);
    } finally {
      if (mountedRef.current) setToggling(false);
    }
  }

  if (loading) {
    return (
      <div className="freeze-toggle">
        <SkeletonCard rows={2} height={110} />
      </div>
    );
  }

  const isActive = freeze?.active ?? false;
  const frozenDays =
    isActive && freeze?.startDate ? calculateDaysSince(freeze.startDate) : 0;

  return (
    <div className={`freeze-toggle ${isActive ? "freeze-toggle--active" : ""}`}>
      <div className="freeze-toggle__header">
        <div className="freeze-toggle__title-group">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={isActive ? "frozen" : "live"}
              variants={ICON_BLUR_SWAP_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
              className="freeze-toggle__icon"
              aria-hidden="true"
            >
              <Snowflake size={14} strokeWidth={1.6} />
            </motion.span>
          </AnimatePresence>
          <span className="t-label">[ HABIT FREEZE ]</span>
        </div>

        <TactileToggle
          checked={isActive}
          onChange={handleToggle}
          disabled={toggling}
          ariaLabel={isActive ? "End habit freeze" : "Activate habit freeze"}
        />
      </div>

      <div className="freeze-toggle__body">
        <div className="freeze-toggle__info">
          <p className="t-body">
            {isActive
              ? "Habits are currently frozen. No strikes will accrue."
              : "Pause all habits temporarily. No penalties while frozen."}
          </p>
          {isActive && freeze?.startDate && (
            <p className="t-meta freeze-toggle__since">
              FROZEN SINCE {formatDisplayDate(freeze.startDate)} —{" "}
              <OdometerNumber value={frozenDays} /> DAY{frozenDays !== 1 ? "S" : ""}
            </p>
          )}
        </div>

        <ProgressActionButton
          state={actionState}
          busyLabel="UPDATING..."
          successLabel={isActive ? "FROZEN" : "ACTIVE"}
          errorLabel="RETRY"
          className={`freeze-toggle__btn ${isActive ? "freeze-toggle__btn--active" : ""}`}
          onClick={handleToggle}
          disabled={toggling}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={isActive ? "end" : "start"}
              variants={ICON_BLUR_SWAP_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
              className="freeze-toggle__btn-inner"
            >
              {isActive ? (
                <>
                  <Play size={12} strokeWidth={2} />
                  <span>[ END FREEZE ]</span>
                </>
              ) : (
                <>
                  <Pause size={12} strokeWidth={2} />
                  <span>[ ACTIVATE FREEZE ]</span>
                </>
              )}
            </motion.span>
          </AnimatePresence>
        </ProgressActionButton>
      </div>

      {/* Freeze history count */}
      {freeze && (freeze.history?.length ?? 0) > 0 && (
        <p className="t-meta freeze-toggle__history">
          <OdometerNumber value={freeze.history.length} /> PREVIOUS FREEZE
          {freeze.history.length !== 1 ? "S" : ""}
        </p>
      )}
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────────

function calculateDaysSince(startDate: string): number {
  const s = new Date(startDate + "T12:00:00");
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  return Math.max(0, Math.round((now.getTime() - s.getTime()) / (1000 * 60 * 60 * 24)));
}

function formatDisplayDate(dateStr: string): string {
  const d = new Date(dateStr + "T12:00:00");
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  return `${months[d.getMonth()]} ${d.getDate()}`;
}
