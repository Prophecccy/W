import { useState, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check } from "lucide-react";
import { IconPicker } from "../../../../shared/components/IconPicker/IconPicker";
import { HabitPeriod, HabitType, HabitMetric, HabitDuration, HabitGroup } from "../../types";
import {
  calculateDurationDays,
  calculateEndDateFromDays,
} from "../../utils/scheduleEngine";
import { getToday, addDays } from "../../../../shared/utils/dateUtils";
import { sanitizeText } from "../../../../shared/utils/security";
import { DatePicker } from "../../../../shared/components/DatePicker/DatePicker";
import { ELASTIC_PILL_TRANSITION, SPRING_TACTILE } from "../../../../shared/constants/motion";
import "./HabitForm.css";

interface HabitFormData {
  title: string;
  description: string;
  period: HabitPeriod;
  type: HabitType;
  frequency: number;
  daysOfWeek: number[];
  intervalDays: number;
  metric: HabitMetric | null;
  duration: HabitDuration;
  icon: string;
  color: string;
  group: string | null;
  startDate: string;
  newGroupName?: string;
}

export interface HabitFormProps {
  initialData?: Partial<HabitFormData>;
  groups: HabitGroup[];
  onSubmit: (data: HabitFormData) => Promise<void> | void;
  onCancel: () => void;
  userResetTime?: string;
}

const DEFAULT_METRIC: HabitMetric = { unit: "", targetValue: "" as any, originalTarget: "" as any };
const DEFAULT_DURATION: HabitDuration = { type: "continuing" };

export function HabitForm({ initialData, groups, onSubmit, onCancel, userResetTime }: HabitFormProps) {
  const [step, setStep] = useState(0);
  const directionRef = useRef<1 | -1>(1);
  const [data, setData] = useState<HabitFormData>({
    title: "",
    description: "",
    period: "daily",
    type: "standard",
    frequency: 1,
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    intervalDays: 2,
    metric: null,
    duration: DEFAULT_DURATION,
    icon: "Target",
    color: "#5B8DEF",
    group: null,
    startDate: getToday(undefined, userResetTime),
    ...initialData,
  });

  const [newGroupName, setNewGroupName] = useState("");
  const [isCreatingGroup, setIsCreatingGroup] = useState(false);
  const [intervalDays, setIntervalDays] = useState(initialData?.intervalDays ? String(initialData.intervalDays) : "");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const todayDate = getToday(undefined, userResetTime);
  const tomorrowDate = addDays(todayDate, 1);
  const initialOption = data.startDate === todayDate
    ? "today"
    : data.startDate === tomorrowDate
      ? "tomorrow"
      : "custom";
  const [startDateOption, setStartDateOption] = useState<"today" | "tomorrow" | "custom">(initialOption);
  const [durationDaysInput, setDurationDaysInput] = useState<string>(() => {
    if (data.duration.type === "endpoint" && data.duration.endDate) {
      return String(calculateDurationDays(data.startDate, data.duration.endDate));
    }
    return "7";
  });

  const update = (updates: Partial<HabitFormData>) => {
    setData((prev) => ({ ...prev, ...updates }));
  };

  const updateStartDate = (nextStartDate: string) => {
    setData((prev) => {
      if (prev.duration.type === "endpoint") {
        const parsedDays = Number(durationDaysInput);
        const spanDays =
          Number.isFinite(parsedDays) && parsedDays >= 1
            ? Math.floor(parsedDays)
            : prev.duration.endDate
              ? calculateDurationDays(prev.startDate, prev.duration.endDate)
              : 7;
        return {
          ...prev,
          startDate: nextStartDate,
          duration: {
            ...prev.duration,
            type: "endpoint",
            endDate: calculateEndDateFromDays(nextStartDate, spanDays),
          },
        };
      }
      return { ...prev, startDate: nextStartDate };
    });
    setError(null);
  };

  const getStepValidationMessage = (): string | null => {
    switch (step) {
      case 0: {
        if (data.title.trim() === "") return "Enter a habit title to continue.";
        if (data.period === "interval") {
          const days = Number(intervalDays);
          if (intervalDays.trim() === "" || isNaN(days) || days < 2) {
            return "Interval must be at least 2 days.";
          }
          if (days > 365) {
            return "Interval cannot exceed 365 days.";
          }
        }
        if (data.period === "specific_days") {
          if (!data.daysOfWeek || data.daysOfWeek.length === 0) {
            return "Select at least one day of the week.";
          }
        }
        if (data.type === "metric" || data.type === "limiter") {
          if (!data.metric) return "Metric target and label are required.";
          const targetVal = Number(data.metric.targetValue);
          const unit = data.metric.unit.trim();
          const minTarget = data.type === "limiter" ? 1 : 2;
          if (isNaN(targetVal) || targetVal < minTarget) {
            return `Target must be at least ${minTarget}.`;
          }
          if (targetVal > 1_000_000) {
            return "Target cannot exceed 1,000,000.";
          }
          if (unit === "") {
            return "Enter a metric label (e.g. pages, ml, sessions).";
          }
        }
        if (data.duration.type === "endpoint") {
          if (!data.duration.endDate || data.duration.endDate < data.startDate) {
            return "End date must be on or after the start date.";
          }
        }
        if (!data.startDate) return "Choose a start date.";
        return null;
      }
      case 1:
        return !data.icon ? "Select an icon to continue." : null;
      case 2:
        return null;
      default:
        return null;
    }
  };

  const validationMessage = getStepValidationMessage();
  const isStepValid = validationMessage === null;

  const handleNext = () => {
    if (validationMessage) {
      setError(validationMessage);
      return;
    }
    if (step === 0 && data.period === "interval") {
      update({ intervalDays: Number(intervalDays) });
    }
    setError(null);
    if (step < 2) {
      directionRef.current = 1;
      setStep(step + 1);
    } else {
      handleSubmit();
    }
  };

  const handleBack = () => {
    setError(null);
    if (step > 0) {
      directionRef.current = -1;
      setStep(step - 1);
    } else {
      onCancel();
    }
  };

  const handleSubmit = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        ...data,
        title: sanitizeText(data.title, 100),
        description: data.description ? sanitizeText(data.description, 500) : "",
        newGroupName: isCreatingGroup && newGroupName.trim() ? sanitizeText(newGroupName, 50) : undefined,
      });
    } catch (err) {
      console.error("Submission failed:", err);
      setError(err instanceof Error ? err.message : "Failed to save habit. Please try again.");
      setIsSubmitting(false);
    }
  };

  const renderStepContent = () => {
    switch (step) {
      case 0:
        return (
          <div className="habit-form__step habit-form__step--config">
            <div className="habit-form__cols">
              {/* Column 1: Basics */}
              <div className="habit-form__col">
                <h2 className="t-label">[ 1. BASICS ]</h2>

                <div className="habit-form__field">
                  <label htmlFor="habit-form-title" className="t-meta">TITLE</label>
                  <input
                    id="habit-form-title"
                    type="text"
                    className="t-data habit-form__input"
                    placeholder="E.g. Morning Read"
                    value={data.title}
                    onChange={(e) => {
                      update({ title: e.target.value });
                      setError(null);
                    }}
                    autoFocus
                  />
                </div>

                <div className="habit-form__field">
                  <label htmlFor="habit-form-desc" className="t-meta">DESCRIPTION (OPTIONAL)</label>
                  <textarea
                    id="habit-form-desc"
                    className="t-body habit-form__input habit-form__textarea"
                    placeholder="Why are you doing this?"
                    value={data.description}
                    onChange={(e) => update({ description: e.target.value })}
                  />
                </div>
              </div>

              {/* Column 2: Protocol Type */}
              <div className="habit-form__col">
                <h2 className="t-label">[ 2. PROTOCOL TYPE ]</h2>

                <div className="habit-form__field">
                  <span className="t-meta">TYPE</span>
                  <div className="habit-form__radio-group-compact" role="radiogroup" aria-label="Habit type">
                    {[
                      { id: "standard" as const, label: "STANDARD (Done/Not Done)" },
                      { id: "metric" as const, label: "METRIC (Quantity/Target)" },
                      { id: "limiter" as const, label: "LIMITER (Avoid/Reduce)" },
                    ].map((opt) => {
                      const active = data.type === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`habit-form__radio-btn-compact t-body ${active ? "habit-form__radio-btn-compact--active" : ""}`}
                          onClick={() => {
                            if (opt.id === "standard") update({ type: "standard", metric: null });
                            else update({ type: opt.id, metric: data.metric || DEFAULT_METRIC });
                            setError(null);
                          }}
                        >
                          <span>{opt.label}</span>
                          {active && <Check size={14} className="habit-form__check" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {(data.type === "metric" || data.type === "limiter") && data.metric && (
                  <div className="habit-form__metric-fields">
                    <div className="habit-form__field">
                      <label htmlFor="habit-form-target" className="t-meta">TARGET NUMBER</label>
                      <input
                        id="habit-form-target"
                        type="number"
                        className="t-data habit-form__input"
                        value={data.metric.targetValue}
                        min={data.type === "limiter" ? 1 : 2}
                        step={1}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === "") {
                            update({ metric: { ...data.metric!, targetValue: "" as any, originalTarget: "" as any } });
                            return;
                          }
                          const n = Number(val);
                          if (!Number.isFinite(n)) return;
                          update({ metric: { ...data.metric!, targetValue: n, originalTarget: n } });
                          setError(null);
                        }}
                      />
                    </div>
                    <div className="habit-form__field">
                      <label htmlFor="habit-form-unit" className="t-meta">METRIC LABEL</label>
                      <input
                        id="habit-form-unit"
                        type="text"
                        className="t-data habit-form__input"
                        placeholder="E.g. pages, sessions, ml, hours"
                        value={data.metric.unit}
                        onChange={(e) => {
                          update({ metric: { ...data.metric!, unit: e.target.value } });
                          setError(null);
                        }}
                      />
                    </div>
                  </div>
                )}

                <div className="habit-form__field" style={{ marginTop: 8 }}>
                  <span className="t-meta">DURATION</span>
                  <div className="habit-form__radio-group-compact" role="radiogroup" aria-label="Habit duration">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={data.duration.type === "continuing"}
                      className={`habit-form__radio-btn-compact t-body ${data.duration.type === "continuing" ? "habit-form__radio-btn-compact--active" : ""}`}
                      onClick={() => update({ duration: { type: "continuing" } })}
                    >
                      <span>CONTINUING (Forever)</span>
                      {data.duration.type === "continuing" && <Check size={14} className="habit-form__check" aria-hidden="true" />}
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={data.duration.type === "endpoint"}
                      className={`habit-form__radio-btn-compact t-body ${data.duration.type === "endpoint" ? "habit-form__radio-btn-compact--active" : ""}`}
                      onClick={() => {
                        const parsed = Number(durationDaysInput);
                        const days = Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : 7;
                        const anchorStart = data.startDate || todayDate;
                        setDurationDaysInput(String(days));
                        update({
                          duration: {
                            type: "endpoint",
                            endDate: calculateEndDateFromDays(anchorStart, days),
                          },
                        });
                      }}
                    >
                      <span>FIXED TERM (Set End Date / Days)</span>
                      {data.duration.type === "endpoint" && <Check size={14} className="habit-form__check" aria-hidden="true" />}
                    </button>
                  </div>
                </div>

                {data.duration.type === "endpoint" && (() => {
                  const anchorStart = data.startDate || todayDate;
                  const resolvedEndDate = data.duration.endDate || anchorStart;
                  const resolvedDays = calculateDurationDays(anchorStart, resolvedEndDate);
                  return (
                    <div className="habit-form__field">
                      <span className="t-meta">TERM LENGTH &amp; END DATE</span>
                      <div className="habit-form__duration-presets">
                        {[7, 14, 21, 30, 90].map((presetDays) => {
                          const isSelected = resolvedDays === presetDays;
                          return (
                            <button
                              key={presetDays}
                              type="button"
                              aria-pressed={isSelected}
                              className={`habit-form__duration-preset-btn t-meta ${isSelected ? "habit-form__duration-preset-btn--active" : ""}`}
                              onClick={() => {
                                setDurationDaysInput(String(presetDays));
                                update({
                                  duration: {
                                    ...data.duration,
                                    type: "endpoint",
                                    endDate: calculateEndDateFromDays(anchorStart, presetDays),
                                  },
                                });
                                setError(null);
                              }}
                            >
                              {isSelected && <Check size={10} aria-hidden="true" />}
                              <span>{presetDays}D</span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="habit-form__metric-fields">
                        <div className="habit-form__field">
                          <label htmlFor="habit-form-days" className="t-meta">DAYS (INCLUSIVE)</label>
                          <input
                            id="habit-form-days"
                            type="number"
                            className="t-data habit-form__input"
                            min={1}
                            step={1}
                            value={durationDaysInput}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setDurationDaysInput(raw);
                              if (raw.trim() === "") return;
                              const n = Math.floor(Number(raw));
                              if (!Number.isFinite(n) || n < 1) return;
                              update({
                                duration: {
                                  ...data.duration,
                                  type: "endpoint",
                                  endDate: calculateEndDateFromDays(anchorStart, n),
                                },
                              });
                              setError(null);
                            }}
                            onBlur={() => {
                              const n = Math.floor(Number(durationDaysInput));
                              if (!Number.isFinite(n) || n < 1) {
                                setDurationDaysInput(String(resolvedDays));
                              }
                            }}
                          />
                        </div>
                        <div className="habit-form__field">
                          <span className="t-meta">END DATE</span>
                          <DatePicker
                            value={resolvedEndDate}
                            onChange={(val) => {
                              setDurationDaysInput(String(calculateDurationDays(anchorStart, val)));
                              update({
                                duration: {
                                  ...data.duration,
                                  type: "endpoint",
                                  endDate: val,
                                },
                              });
                              setError(null);
                            }}
                            min={anchorStart}
                            placeholder="SELECT END DATE..."
                            dailyResetTime={userResetTime}
                          />
                        </div>
                      </div>

                      <span className="habit-form__duration-summary t-meta">
                        ACTIVE {anchorStart} {"\u2192"} {resolvedEndDate} ({resolvedDays} {resolvedDays === 1 ? "DAY" : "DAYS"} • AUTO-ARCHIVES AFTER)
                      </span>
                    </div>
                  );
                })()}
              </div>

              {/* Column 3: Schedule & Date */}
              <div className="habit-form__col">
                <h2 className="t-label">[ 3. SCHEDULE ]</h2>

                <div className="habit-form__field">
                  <span className="t-meta">EVALUATION PERIOD</span>
                  <div className="habit-form__radio-group-compact" role="radiogroup" aria-label="Evaluation period">
                    {[
                      { id: "daily", label: "DAILY (Every Single Day)" },
                      { id: "specific_days", label: "SPECIFIC DAYS (Set Days/Week)" },
                      { id: "weekly", label: "WEEKLY (Cumulative Weekly Target)" },
                      { id: "monthly", label: "MONTHLY (Monthly Target)" },
                      { id: "interval", label: "INTERVAL (Every N Days)" },
                    ].map((item) => {
                      const active = data.period === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`habit-form__radio-btn-compact t-body ${active ? "habit-form__radio-btn-compact--active" : ""}`}
                          onClick={() => {
                            const updates: Partial<HabitFormData> = { period: item.id as HabitPeriod };
                            if (item.id === "specific_days" && (!data.daysOfWeek || data.daysOfWeek.length === 0 || data.daysOfWeek.length === 7)) {
                              updates.daysOfWeek = [1, 4];
                            }
                            update(updates);
                            setError(null);
                          }}
                        >
                          <span>{item.label}</span>
                          {active && <Check size={14} className="habit-form__check" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {data.period === "specific_days" && (
                  <div className="habit-form__field">
                    <span className="t-meta">SCHEDULED DAYS OF WEEK</span>
                    <div className="habit-form__days-selector">
                      {["S", "M", "T", "W", "T", "F", "S"].map((dayName, idx) => {
                        const active = (data.daysOfWeek || []).includes(idx);
                        return (
                          <button
                            key={idx}
                            type="button"
                            aria-pressed={active}
                            className={`habit-form__day-btn ${active ? "habit-form__day-btn--active" : ""}`}
                            onClick={() => {
                              const currentDays = data.daysOfWeek || [];
                              const nextDays = active
                                ? currentDays.filter((d) => d !== idx)
                                : [...currentDays, idx].sort((a, b) => a - b);
                              update({ daysOfWeek: nextDays });
                              setError(null);
                            }}
                          >
                            {dayName}
                            {active && <span className="habit-form__day-dot" aria-hidden="true" />}
                          </button>
                        );
                      })}
                    </div>
                    <span className="t-meta" style={{ color: "var(--text-muted)", marginTop: "4px", fontSize: "11px", lineHeight: "1.4" }}>
                      Active strictly on selected days. If uncompleted on a set day, it incurs 1 strike at reset (if strike system is enabled) and vanishes without carryover until the next set day.
                    </span>
                  </div>
                )}

                {data.period === "interval" && (
                  <div className="habit-form__field">
                    <label htmlFor="habit-form-interval" className="t-meta">INTERVAL DAYS</label>
                    <input
                      id="habit-form-interval"
                      type="number"
                      className="t-data habit-form__input"
                      placeholder="E.g. 3"
                      value={intervalDays}
                      onChange={(e) => {
                        setIntervalDays(e.target.value);
                        setError(null);
                      }}
                      autoFocus
                    />
                  </div>
                )}

                {data.period === "weekly" && (
                  <div className="habit-form__field">
                    <span className="t-meta">DAYS OF WEEK</span>
                    <div className="habit-form__days-selector">
                      {["S", "M", "T", "W", "T", "F", "S"].map((dayName, idx) => {
                        const active = (data.daysOfWeek || [0, 1, 2, 3, 4, 5, 6]).includes(idx);
                        return (
                          <button
                            key={idx}
                            type="button"
                            aria-pressed={active}
                            className={`habit-form__day-btn ${active ? "habit-form__day-btn--active" : ""}`}
                            onClick={() => {
                              const currentDays = data.daysOfWeek || [0, 1, 2, 3, 4, 5, 6];
                              const nextDays = active
                                ? currentDays.filter((d) => d !== idx)
                                : [...currentDays, idx].sort((a, b) => a - b);
                              update({ daysOfWeek: nextDays });
                            }}
                          >
                            {dayName}
                            {active && <span className="habit-form__day-dot" aria-hidden="true" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="habit-form__field" style={{ marginTop: 8 }}>
                  <span className="t-meta">COMMENCEMENT</span>
                  <div className="habit-form__radio-group-compact" role="radiogroup" aria-label="Start date">
                    {[
                      { id: "today" as const, label: "TODAY", action: () => { setStartDateOption("today"); updateStartDate(todayDate); } },
                      { id: "tomorrow" as const, label: "TOMORROW", action: () => { setStartDateOption("tomorrow"); updateStartDate(tomorrowDate); } },
                      { id: "custom" as const, label: "SELECT DATE", action: () => { setStartDateOption("custom"); updateStartDate(data.startDate || todayDate); } },
                    ].map((opt) => {
                      const active = startDateOption === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`habit-form__radio-btn-compact t-body ${active ? "habit-form__radio-btn-compact--active" : ""}`}
                          onClick={opt.action}
                        >
                          <span>{opt.label}</span>
                          {active && <Check size={14} className="habit-form__check" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className={`habit-form__custom-date-container ${startDateOption === "custom" ? "habit-form__custom-date-container--visible" : ""}`}>
                  <div className="habit-form__field">
                    <span className="t-meta">SPECIFY DATE</span>
                    <DatePicker
                      value={data.startDate || todayDate}
                      onChange={(val) => updateStartDate(val)}
                      min={todayDate}
                      placeholder="SELECT START DATE..."
                      dailyResetTime={userResetTime}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        );

      case 1:
        return (
          <div className="habit-form__step habit-form__step--appearance">
            <h2 className="t-label">[ APPEARANCE ]</h2>
            <div className="habit-form__field habit-form__field--full">
              <span className="t-meta">ICON</span>
              <IconPicker
                selectedIcon={data.icon}
                onSelect={(i: string) => {
                  update({ icon: i });
                  directionRef.current = 1;
                  setTimeout(() => {
                    setStep(2);
                  }, 220);
                }}
              />
            </div>
          </div>
        );

      case 2:
        return (
          <div className="habit-form__step">
            <h2 className="t-label">[ GROUPING ]</h2>
            <p className="t-meta habit-form__help">Optional: Group your habits into categories.</p>

            <div className="habit-form__group-grid">
              <button
                type="button"
                aria-pressed={data.group === null && !isCreatingGroup}
                className={`habit-form__radio-btn t-body ${data.group === null && !isCreatingGroup ? "habit-form__radio-btn--active" : ""}`}
                onClick={() => {
                  update({ group: null });
                  setIsCreatingGroup(false);
                  setNewGroupName("");
                }}
              >
                <span>NO GROUP</span>
                {data.group === null && !isCreatingGroup && <Check size={14} className="habit-form__check" aria-hidden="true" />}
              </button>

              {groups.map((g) => {
                const active = data.group === g.id && !isCreatingGroup;
                return (
                  <button
                    key={g.id}
                    type="button"
                    aria-pressed={active}
                    className={`habit-form__radio-btn t-body ${active ? "habit-form__radio-btn--active" : ""}`}
                    onClick={() => {
                      update({ group: g.id });
                      setIsCreatingGroup(false);
                      setNewGroupName("");
                    }}
                  >
                    <span>{g.name.toUpperCase()}</span>
                    {active && <Check size={14} className="habit-form__check" aria-hidden="true" />}
                  </button>
                );
              })}

              <button
                type="button"
                aria-pressed={isCreatingGroup}
                className={`habit-form__radio-btn t-body ${isCreatingGroup ? "habit-form__radio-btn--active" : ""}`}
                onClick={() => {
                  setIsCreatingGroup(true);
                  if (newGroupName.trim()) {
                    update({ group: `new_${newGroupName.trim().toLowerCase().replace(/\s+/g, "_")}` });
                  } else {
                    update({ group: null });
                  }
                }}
              >
                <span>+ NEW GROUP</span>
                {isCreatingGroup && <Check size={14} className="habit-form__check" aria-hidden="true" />}
              </button>
            </div>

            {isCreatingGroup && (
              <div className="habit-form__field" style={{ marginTop: 16 }}>
                <label htmlFor="habit-form-new-group" className="t-meta">NEW GROUP NAME</label>
                <input
                  id="habit-form-new-group"
                  type="text"
                  className="t-data habit-form__input"
                  placeholder="New Group Name"
                  value={newGroupName}
                  onChange={(e) => {
                    setNewGroupName(e.target.value);
                    update({ group: `new_${e.target.value.toLowerCase().replace(/\s+/g, "_")}` });
                  }}
                  autoFocus
                />
              </div>
            )}
          </div>
        );
    }
  };

  const progressRatio = (step + 1) / 3;
  const activeFeedback = error || validationMessage;

  return (
    <div className="habit-form habit-form--wide">
      <div className="habit-form__header">
        <div className="habit-form__step-meta">
          <span className="t-meta">STEP {step + 1} OF 3</span>
          <div
            className="habit-form__progress-track"
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={3}
            aria-valuenow={step + 1}
          >
            <motion.div
              className="habit-form__progress-fill"
              initial={false}
              animate={{ scaleX: progressRatio }}
              transition={ELASTIC_PILL_TRANSITION}
            />
          </div>
        </div>
        <button type="button" className="habit-form__close t-label" onClick={onCancel}>
          [ CANCEL ]
        </button>
      </div>

      <div className="habit-form__content">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step}
            initial={{ opacity: 0, x: directionRef.current * 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: directionRef.current * -24 }}
            transition={SPRING_TACTILE}
          >
            {renderStepContent()}
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="habit-form__footer">
        <div className="habit-form__footer-left">
          {step > 0 ? (
            <button type="button" className="habit-form__btn t-label" onClick={handleBack}>
              [ BACK ]
            </button>
          ) : (
            <div />
          )}
        </div>

        {activeFeedback && (
          <span
            id="habit-form-validation"
            role="alert"
            className={`habit-form__error t-meta ${error ? "habit-form__error--strong" : ""}`}
          >
            {activeFeedback}
          </span>
        )}

        <button
          type="button"
          className="habit-form__btn habit-form__btn--primary t-label"
          onClick={handleNext}
          disabled={!isStepValid || isSubmitting}
          aria-describedby={activeFeedback ? "habit-form-validation" : undefined}
        >
          {step === 2 ? (isSubmitting ? "[ CREATING... ]" : "[ SAVE HABIT ]") : "[ NEXT ]"}
        </button>
      </div>
    </div>
  );
}
