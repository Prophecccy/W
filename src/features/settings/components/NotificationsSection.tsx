import type { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Settings } from "../../../shared/types";
import { TactileToggle } from "../../../shared/components/TactileToggle/TactileToggle";
import { ICON_BLUR_SWAP_VARIANTS, SPRING_LAYOUT } from "../../../shared/constants/motion";
import { Bell, BellOff, Moon, AlertTriangle, Lock, BarChart3, BrainCircuit } from "lucide-react";

interface NotifToggle {
  key: keyof Settings;
  label: string;
  icon: ReactNode;
  isStrikeOnly?: boolean;
}

const TOGGLES: NotifToggle[] = [
  { key: "eveningNudge", label: "Evening Nudge", icon: <Moon size={14} strokeWidth={1.5} /> },
  { key: "strikeWarnings", label: "Strike Warnings", icon: <AlertTriangle size={14} strokeWidth={1.5} />, isStrikeOnly: true },
  { key: "lockoutAlert", label: "Lockout Alert", icon: <Lock size={14} strokeWidth={1.5} />, isStrikeOnly: true },
  { key: "weeklySummary", label: "Weekly Summary", icon: <BarChart3 size={14} strokeWidth={1.5} /> },
  { key: "predictiveWarnings", label: "Predictive Warnings", icon: <BrainCircuit size={14} strokeWidth={1.5} /> },
];

interface NotificationsSectionProps {
  settings: Settings;
  onUpdate: (patch: Partial<Settings>) => void;
}

export function NotificationsSection({ settings, onUpdate }: NotificationsSectionProps) {
  const masterEnabled = settings.notifications;
  const strikeSystemEnabled = settings.strikeSystemEnabled ?? true;

  const handleMasterToggle = () => {
    onUpdate({ notifications: !masterEnabled });
  };

  const handleToggle = (key: keyof Settings) => {
    if (!masterEnabled) return;
    onUpdate({ [key]: !settings[key] });
  };

  return (
    <div className="settings-section" id="settings-notifications">
      <h2 className="settings-section__header t-label">[ NOTIFICATIONS ]</h2>

      <div className="settings-section__content">
        {/* Master Toggle */}
        <div className="settings-row settings-row--master">
          <div className="settings-row__label">
            <span style={{ display: "inline-flex", width: 14, height: 14, marginTop: 2, flexShrink: 0 }}>
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={masterEnabled ? "bell-on" : "bell-off"}
                  variants={ICON_BLUR_SWAP_VARIANTS}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                  style={{ display: "inline-flex" }}
                >
                  {masterEnabled ? (
                    <Bell size={14} strokeWidth={1.5} />
                  ) : (
                    <BellOff size={14} strokeWidth={1.5} />
                  )}
                </motion.span>
              </AnimatePresence>
            </span>
            <div>
              <span className="t-body">All Notifications</span>
              {!masterEnabled && (
                <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                  All desktop and reminder alerts are muted. Re-enable this switch to customize individual alert types below.
                </p>
              )}
            </div>
          </div>
          <TactileToggle
            checked={masterEnabled}
            onChange={handleMasterToggle}
            ariaLabel="Toggle all notifications"
          />
        </div>

        {/* Sub-toggles */}
        <div className={`settings-notif-sub ${!masterEnabled ? "settings-notif-sub--disabled" : ""}`}>
          <AnimatePresence initial={false}>
            {TOGGLES.filter((t) => !t.isStrikeOnly || strikeSystemEnabled).map((t) => (
              <motion.div
                key={t.key}
                layout
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={SPRING_LAYOUT}
                style={{ overflow: "hidden" }}
              >
                <div className="settings-row">
                  <div className="settings-row__label">
                    {t.icon}
                    <span className="t-body">{t.label}</span>
                  </div>
                  <TactileToggle
                    checked={Boolean(settings[t.key])}
                    onChange={() => handleToggle(t.key)}
                    disabled={!masterEnabled}
                    ariaLabel={`Toggle ${t.label}`}
                  />
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
          {!strikeSystemEnabled && (
            <p className="t-meta" style={{ fontSize: "11px", color: "var(--text-muted)", padding: "4px 0" }}>
              Strike warning and lockout alerts are hidden while Strike System Discipline is disabled.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
