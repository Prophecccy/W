import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle } from "lucide-react";
import { Settings } from "../../../shared/types";
import { ManualFreezeToggle } from "../../freeze/components/ManualFreezeToggle";
import { TactileToggle } from "../../../shared/components/TactileToggle/TactileToggle";
import { HoldToConfirmButton } from "../../../shared/components/HoldToConfirmButton/HoldToConfirmButton";
import { useToast } from "../../../shared/components/Toast/Toast";
import { useUserStore } from "../../../shared/stores/userStore";
import { SPRING_MODAL } from "../../../shared/constants/motion";

interface DisciplineSectionProps {
  settings: Settings;
  onUpdate: (patch: Partial<Settings>) => void;
}

export function DisciplineSection({ settings, onUpdate }: DisciplineSectionProps) {
  const { showToast } = useToast();
  const { userDoc } = useUserStore();
  const strikeSystemEnabled = settings.strikeSystemEnabled ?? true;
  const activeStrikes = userDoc?.strikes?.current ?? 0;

  const [pendingDisable, setPendingDisable] = useState(false);
  const [disableError, setDisableError] = useState<string | null>(null);

  const handleToggle = () => {
    setDisableError(null);
    if (strikeSystemEnabled) {
      setPendingDisable((prev) => !prev);
    } else {
      onUpdate({ strikeSystemEnabled: true });
      setPendingDisable(false);
    }
  };

  const confirmDisable = async () => {
    setDisableError(null);
    try {
      const { resetStrikes } = await import("../../strikes/services/strikeService");
      await resetStrikes();
      onUpdate({ strikeSystemEnabled: false });
      setPendingDisable(false);
      showToast("[ STRIKE SYSTEM DISABLED — STRIKES RESET ]");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to reset active strikes";
      console.error("[DisciplineSection] Failed to reset strikes:", err);
      setDisableError(`${msg}. Retry when local storage or sync is ready.`);
      showToast("[ FAILED TO DISABLE STRIKE SYSTEM ]");
    }
  };

  return (
    <>
      <div className="settings-section" id="settings-discipline">
        <h2 className="settings-section__header t-label">[ STRIKE SYSTEM DISCIPLINE ]</h2>
        <div className="settings-section__content">
          <div className="settings-row settings-row--master">
            <div className="settings-row__label">
              <AlertTriangle size={16} strokeWidth={1.5} style={{ color: strikeSystemEnabled ? "var(--strike-red)" : "var(--text-muted)", marginTop: 2, flexShrink: 0 }} />
              <div>
                <span className="t-body" style={{ display: "block", fontWeight: 500 }}>Strike System Discipline</span>
                <span className="t-meta prose-measure" style={{ display: "block", fontSize: "11px", marginTop: "2px" }}>
                  {strikeSystemEnabled
                    ? "Active: Incomplete habits and exceeded limiters accrue strikes (0-5), culminating in lockout."
                    : "Disabled: Zen mode. No strikes accrue, no lockouts trigger, and strike counters are concealed."}
                </span>
              </div>
            </div>
            <TactileToggle
              checked={strikeSystemEnabled && !pendingDisable}
              onChange={handleToggle}
              ariaLabel="Toggle Strike System"
            />
          </div>

          <AnimatePresence initial={false}>
            {pendingDisable && strikeSystemEnabled && (
              <motion.div
                key="strike-disable-warning"
                role="alert"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={SPRING_MODAL}
                style={{
                  border: "1px solid rgba(232, 115, 108, 0.45)",
                  background: "rgba(232, 115, 108, 0.08)",
                  borderRadius: "6px",
                  padding: "12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <p className="t-meta prose-measure" style={{ color: "var(--strike-red)", fontSize: "11px" }}>
                  WARNING: Disabling the Strike System immediately resets {activeStrikes > 0 ? `your ${activeStrikes} active strike${activeStrikes === 1 ? "" : "s"}` : "all active strikes"} to 0 and clears lockout enforcement.
                </p>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  <HoldToConfirmButton
                    variant="danger"
                    holdingLabel="HOLD TO DISABLE..."
                    onConfirm={confirmDisable}
                  >
                    [ HOLD: DISABLE &amp; RESET ]
                  </HoldToConfirmButton>
                  <button
                    type="button"
                    className="btn-action btn-action--secondary"
                    onClick={() => {
                      setPendingDisable(false);
                      setDisableError(null);
                    }}
                  >
                    KEEP ACTIVE
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {disableError && (
            <div
              role="alert"
              className="t-meta"
              style={{
                color: "var(--strike-red)",
                border: "1px solid rgba(232, 115, 108, 0.4)",
                padding: "8px 10px",
                borderRadius: "6px",
              }}
            >
              [ ERROR: {disableError} ]
            </div>
          )}
        </div>
      </div>

      <div className="settings-section" id="settings-freeze">
        <h2 className="settings-section__header t-label">[ FREEZE PROTOCOL ]</h2>
        <div className="settings-section__content">
          <div style={{ marginBottom: "12px" }}>
            <span className="t-meta prose-measure" style={{ display: "block", fontSize: "11px" }}>
              Emergency defense mechanism: Freezing protects your active habits and stops strikes from accruing during illness, travel, or critical interruptions.
            </span>
          </div>
          <ManualFreezeToggle />
        </div>
      </div>
    </>
  );
}
