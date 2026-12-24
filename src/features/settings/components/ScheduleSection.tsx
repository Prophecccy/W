import { useMemo, useState } from "react";
import { Clock, CalendarDays, Globe, ChevronDown, Search } from "lucide-react";
import { Settings } from "../../../shared/types";
import { TimeInput } from "../../../shared/components/RadialTimePicker/TimeInput";

// Get all available timezones
function getTimezones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf: (key: string) => string[] }).supportedValuesOf("timeZone");
  } catch {
    return [
      "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles",
      "Europe/London", "Europe/Berlin", "Europe/Paris", "Asia/Tokyo",
      "Asia/Kolkata", "Asia/Shanghai", "Australia/Sydney", "Pacific/Auckland",
      "UTC",
    ];
  }
}

const DAYS_OF_WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TIMEZONES = getTimezones();

interface ScheduleSectionProps {
  settings: Settings;
  onUpdate: (patch: Partial<Settings>) => void;
}

export function ScheduleSection({ settings, onUpdate }: ScheduleSectionProps) {
  const resetTime = settings.dailyResetTime;
  const weeklyDay = settings.weeklyResetDay;
  const timezone = settings.timezone;
  const [tzQuery, setTzQuery] = useState("");

  const filteredTimezones = useMemo(() => {
    const q = tzQuery.trim().toLowerCase().replace(/\s+/g, "_");
    if (!q) return TIMEZONES;
    const matches = TIMEZONES.filter((tz) => tz.toLowerCase().includes(q));
    if (timezone && !matches.includes(timezone)) {
      return [timezone, ...matches];
    }
    return matches;
  }, [tzQuery, timezone]);

  return (
    <div className="settings-section" id="settings-schedule">
      <h2 className="settings-section__header t-label">[ SCHEDULE ]</h2>

      <div className="settings-section__content">
        {/* Daily Reset Time */}
        <div className="settings-row settings-field-row">
          <label htmlFor="schedule-daily-reset" className="settings-row__label" style={{ cursor: "pointer" }}>
            <Clock size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
            <span className="t-body">Daily Reset Time</span>
          </label>
          <TimeInput
            id="schedule-daily-reset"
            value={resetTime}
            onChange={(v) => onUpdate({ dailyResetTime: v })}
          />
        </div>

        {/* Weekly Reset Day */}
        <div className="settings-row settings-field-row">
          <label htmlFor="schedule-weekly-day" className="settings-row__label" style={{ cursor: "pointer" }}>
            <CalendarDays size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
            <span className="t-body">Weekly Reset Day</span>
          </label>
          <div className="settings-select-wrap">
            <select
              id="schedule-weekly-day"
              className="settings-select"
              value={weeklyDay}
              onChange={(e) => onUpdate({ weeklyResetDay: Number(e.target.value) })}
            >
              {DAYS_OF_WEEK.map((day, i) => (
                <option key={i} value={i}>{day}</option>
              ))}
            </select>
            <ChevronDown size={14} className="settings-select-wrap__caret" aria-hidden="true" />
          </div>
        </div>

        {/* Timezone */}
        <div className="settings-row settings-field-row">
          <label htmlFor="schedule-timezone" className="settings-row__label" style={{ cursor: "pointer" }}>
            <Globe size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
            <span className="t-body">Timezone</span>
          </label>
          <div className="settings-field-row__controls">
            <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
              <Search size={12} aria-hidden="true" style={{ position: "absolute", left: 10, color: "var(--text-muted)", pointerEvents: "none" }} />
              <input
                type="search"
                className="settings-input"
                aria-label="Filter timezones"
                placeholder="Filter timezones (e.g. London, Tokyo)..."
                value={tzQuery}
                onChange={(e) => setTzQuery(e.target.value)}
                style={{ width: "100%", paddingLeft: 28 }}
              />
            </div>
            <div className="settings-select-wrap">
              <select
                id="schedule-timezone"
                className="settings-select"
                value={timezone}
                onChange={(e) => onUpdate({ timezone: e.target.value })}
                style={{ maxWidth: "100%", width: "100%" }}
              >
                {filteredTimezones.map((tz) => (
                  <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>
                ))}
              </select>
              <ChevronDown size={14} className="settings-select-wrap__caret" aria-hidden="true" />
            </div>
            {tzQuery.trim() && (
              <span className="t-meta" style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                {filteredTimezones.length} timezone{filteredTimezones.length === 1 ? "" : "s"} matching &ldquo;{tzQuery.trim()}&rdquo;
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
