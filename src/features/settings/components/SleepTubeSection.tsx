import { useMemo } from "react";
import { Sunrise, Moon, Type } from "lucide-react";
import { Settings } from "../../../shared/types";
import { TimeInput } from "../../../shared/components/RadialTimePicker/TimeInput";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";

const MAX_DEPLETION_CHARS = 15;

function computeAwakeWindow(wakeUp: string, bed: string): { hours: number; mins: number } {
  const parse = (hhmm: string) => {
    const [h, m] = (hhmm || "00:00").split(":").map(Number);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  };
  let diff = parse(bed) - parse(wakeUp);
  if (diff <= 0) diff += 24 * 60;
  return { hours: Math.floor(diff / 60), mins: diff % 60 };
}

interface SleepTubeSectionProps {
  settings: Settings;
  onUpdate: (patch: Partial<Settings>) => void;
}

export function SleepTubeSection({ settings, onUpdate }: SleepTubeSectionProps) {
  const wakeUpTime = settings.wakeUpTime;
  const bedTime = settings.bedTime;
  const emptyTubeText = settings.emptyTubeText ?? "DEPLETED";
  const remainingChars = Math.max(0, MAX_DEPLETION_CHARS - emptyTubeText.length);

  const awakeWindow = useMemo(
    () => computeAwakeWindow(wakeUpTime, bedTime),
    [wakeUpTime, bedTime]
  );

  return (
    <div className="settings-section" id="settings-sleep-tube">
      <h2 className="settings-section__header t-label">[ SLEEP TUBE ]</h2>

      <div className="settings-section__content">
        {/* Wake Up Time */}
        <div className="settings-row settings-field-row">
          <label htmlFor="sleep-tube-wake-up" className="settings-row__label" style={{ cursor: "pointer" }}>
            <Sunrise size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
            <span className="t-body">Wake Up Time</span>
          </label>
          <TimeInput
            id="sleep-tube-wake-up"
            value={wakeUpTime}
            onChange={(v) => onUpdate({ wakeUpTime: v })}
          />
        </div>

        {/* Bed Time */}
        <div className="settings-row settings-field-row">
          <label htmlFor="sleep-tube-bed-time" className="settings-row__label" style={{ cursor: "pointer" }}>
            <Moon size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
            <span className="t-body">Bed Time</span>
          </label>
          <TimeInput
            id="sleep-tube-bed-time"
            value={bedTime}
            onChange={(v) => onUpdate({ bedTime: v })}
          />
        </div>

        <div
          className="settings-field-row__meta"
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            background: "rgba(var(--accent-rgb), 0.08)",
            border: "1px solid rgba(var(--accent-rgb), 0.2)",
          }}
        >
          <span className="t-meta" style={{ fontSize: "10px", letterSpacing: "1.2px" }}>AWAKE WINDOW</span>
          <span className="t-data" style={{ color: "var(--accent)", fontWeight: 600 }}>
            <OdometerNumber value={awakeWindow.hours} suffix="h " />
            <OdometerNumber value={String(awakeWindow.mins).padStart(2, "0")} suffix="m" />
          </span>
        </div>

        {/* Depletion Text */}
        <div className="settings-row settings-field-row">
          <div className="settings-field-row__meta">
            <label htmlFor="sleep-tube-depletion-text" className="settings-row__label" style={{ cursor: "pointer" }}>
              <Type size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
              <span className="t-body">Depletion Text</span>
            </label>
            <span className="t-meta" style={{ fontSize: "10px", color: remainingChars <= 3 ? "var(--strike-red)" : "var(--text-muted)" }}>
              <OdometerNumber value={remainingChars} suffix=" LEFT" />
            </span>
          </div>
          <input
            id="sleep-tube-depletion-text"
            className="settings-input"
            type="text"
            value={emptyTubeText}
            maxLength={MAX_DEPLETION_CHARS}
            placeholder="DEPLETED"
            onChange={(e) => onUpdate({ emptyTubeText: e.target.value })}
            style={{ width: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}
