import { useState, useEffect, useRef, useId, type FormEvent } from "react";
import { motion } from "framer-motion";
import { BottomSheet } from "../BottomSheet/BottomSheet";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import {
  ProgressActionButton,
  type ProgressActionState,
} from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { createHabit } from "../../../features/habits/services/habitService";
import { createTodo } from "../../../features/todos/services/todoService";
import { type HabitPeriod, type HabitType, type HabitDuration } from "../../../features/habits/types";
import { calculateEndDateFromDays } from "../../../features/habits/utils/scheduleEngine";
import { getToday } from "../../../shared/utils/dateUtils";
import { useUserStore } from "../../../shared/stores/userStore";
import { ELASTIC_PILL_TRANSITION } from "../../../shared/constants/motion";
import { playMechanicalClick, playCompletionSound } from "../../../shared/services/tactileAudioService";
import { useToast } from "../../../shared/components/Toast/Toast";
import "./QuickAddSheet.css";

interface QuickAddSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

const SWATCH_COLORS = [
  "#5B8DEF", "#4ADE80", "#E8736C", "#F59E0B",
  "#C084FC", "#2DD4BF", "#F472B6", "#6B7280",
];

const DAYS = [
  { label: "M", full: "Monday", val: 1 },
  { label: "T", full: "Tuesday", val: 2 },
  { label: "W", full: "Wednesday", val: 3 },
  { label: "T", full: "Thursday", val: 4 },
  { label: "F", full: "Friday", val: 5 },
  { label: "S", full: "Saturday", val: 6 },
  { label: "S", full: "Sunday", val: 0 },
];

export function QuickAddSheet({ isOpen, onClose, onSuccess }: QuickAddSheetProps) {
  const { showToast } = useToast();
  const { userDoc } = useUserStore();

  const formId = useId();
  const titleInputId = useId();
  const titleErrorId = useId();
  const endDateInputId = useId();
  const endDateErrorId = useId();
  const submitHintId = useId();

  const titleInputRef = useRef<HTMLInputElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [tab, setTab] = useState<"habit" | "todo">("habit");
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [submitState, setSubmitState] = useState<ProgressActionState>("idle");

  // Habit specific states
  const [habitType, setHabitType] = useState<HabitType>("standard");
  const [period, setPeriod] = useState<HabitPeriod>("daily");
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([1, 2, 3, 4, 5]);
  const [durationPreset, setDurationPreset] = useState<"continuing" | "7" | "14" | "30" | "custom">("continuing");
  const [customEndDate, setCustomEndDate] = useState<string>("");

  // Todo specific states
  const [color, setColor] = useState<string>("#5B8DEF");

  const todayStr = getToday(undefined, userDoc?.settings?.dailyResetTime);

  // Delay mobile autoFocus until BottomSheet spring settles
  useEffect(() => {
    if (!isOpen) {
      setSubmitState("idle");
      setTitleTouched(false);
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      return;
    }
    const timer = setTimeout(() => {
      titleInputRef.current?.focus();
    }, 260);
    return () => clearTimeout(timer);
  }, [isOpen]);

  const trimmedTitle = title.trim();
  const titleError =
    titleTouched && !trimmedTitle
      ? tab === "habit"
        ? "Enter a habit designation to initialize."
        : "Enter a directive title to add."
      : null;

  const isCustomDateInvalid =
    tab === "habit" &&
    durationPreset === "custom" &&
    (!customEndDate || customEndDate < todayStr);
  const endDateError = isCustomDateInvalid
    ? `End date must be on or after ${todayStr}.`
    : null;

  const isSubmitDisabled = !trimmedTitle || isCustomDateInvalid || submitState === "busy";
  const disabledReason = !trimmedTitle
    ? `Enter a ${tab === "habit" ? "habit designation" : "directive title"} first.`
    : isCustomDateInvalid
    ? `Choose an end date on or after ${todayStr}.`
    : undefined;

  const toggleDay = (day: number) => {
    playMechanicalClick();
    setDaysOfWeek((prev) =>
      prev.includes(day)
        ? prev.length > 1
          ? prev.filter((d) => d !== day)
          : prev
        : [...prev, day].sort((a, b) => a - b)
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setTitleTouched(true);
    if (!trimmedTitle || isCustomDateInvalid || submitState === "busy") return;

    setSubmitState("busy");
    playMechanicalClick();

    try {
      if (tab === "habit") {
        let resolvedDuration: HabitDuration = { type: "continuing" };
        if (durationPreset === "7" || durationPreset === "14" || durationPreset === "30") {
          resolvedDuration = {
            type: "endpoint",
            endDate: calculateEndDateFromDays(todayStr, Number(durationPreset)),
          };
        } else if (durationPreset === "custom") {
          resolvedDuration = {
            type: "endpoint",
            endDate: customEndDate,
          };
        }

        await createHabit({
          title: trimmedTitle,
          description: "",
          type: habitType,
          period,
          frequency: 1,
          daysOfWeek: period === "specific_days" ? daysOfWeek : [0, 1, 2, 3, 4, 5, 6],
          intervalDays: 2,
          lastCompletedDate: null,
          startDate: todayStr,
          metric: habitType === "metric" || habitType === "limiter" ? { targetValue: 1, originalTarget: 1, unit: "" } : null,
          duration: resolvedDuration,
          level: 0,
          totalCompletions: 0,
          levelProgress: 0,
          currentStreak: 0,
          longestStreak: 0,
          order: Date.now(),
          group: null,
          icon: "Target",
          color: "#5B8DEF",
          isActive: true,
          archivedAt: null,
          createdAt: Date.now(),
        });
        playCompletionSound();
        showToast("[ HABIT PROTOCOL CREATED ]");
      } else {
        await createTodo({
          title: trimmedTitle,
          type: "standard",
          group: null,
          description: "",
          deadline: null,
          future: null,
          order: Date.now(),
          color: color || "#5B8DEF",
        });
        playCompletionSound();
        showToast("[ TODO DIRECTIVE CREATED ]");
      }

      setSubmitState("success");
      setTitle("");
      setTitleTouched(false);
      setDurationPreset("continuing");
      setCustomEndDate("");

      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("w:data-synced"));
      }
      onSuccess?.();

      closeTimerRef.current = setTimeout(() => {
        onClose();
      }, 360);
    } catch (err) {
      console.error("[QuickAddSheet] Error creating item:", err);
      setSubmitState("error");
      showToast("[ CREATION FAILED ]");
    }
  };

  const footerContent = (
    <div className="quick-add__actions">
      <button
        type="submit"
        form={formId}
        style={{ display: "none" }}
        tabIndex={-1}
        aria-hidden="true"
      />
      <ProgressActionButton
        type="button"
        state={submitState}
        disabled={isSubmitDisabled}
        busyLabel="[ COMMITTING... ]"
        successLabel={tab === "habit" ? "[ INITIALIZED ]" : "[ ADDED ]"}
        errorLabel="[ RETRY ]"
        title={disabledReason}
        ariaDescribedBy={disabledReason ? submitHintId : undefined}
        className="quick-add__submit-btn"
        onClick={() => {
          // Ensure form submission executes even though button sits in BottomSheet footer portal slot
          const form = document.getElementById(formId) as HTMLFormElement | null;
          form?.requestSubmit();
        }}
      >
        {tab === "habit" ? "[ INITIALIZE PROTOCOL ]" : "[ ADD DIRECTIVE ]"}
      </ProgressActionButton>
      {disabledReason && (
        <p id={submitHintId} className="quick-add__hint">
          {disabledReason}
        </p>
      )}
    </div>
  );

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title={tab === "habit" ? "[ NEW HABIT ]" : "[ NEW DIRECTIVE ]"}
      footer={footerContent}
    >
      <div className="quick-add-sheet">
        {/* Elastic Tab Selector */}
        <div className="quick-add__tabs" role="tablist" aria-label="Item type">
          {(["habit", "todo"] as const).map((t) => {
            const isActive = tab === t;
            return (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`quick-add__tab ${isActive ? "quick-add__tab--active" : ""}`}
                onClick={() => {
                  playMechanicalClick();
                  setTab(t);
                  setSubmitState("idle");
                }}
              >
                {isActive && (
                  <motion.span
                    layoutId="quick-add-tabs"
                    className="quick-add__tab-pill"
                    transition={ELASTIC_PILL_TRANSITION}
                    aria-hidden="true"
                  />
                )}
                <span className="quick-add__tab-label">
                  {t === "habit" ? "[ + HABIT ]" : "[ + TODO ]"}
                </span>
              </button>
            );
          })}
        </div>

        <form id={formId} onSubmit={handleSubmit} className="quick-add__form" noValidate>
          <div className="quick-add__field">
            <label htmlFor={titleInputId} className="quick-add__label t-label">
              {tab === "habit" ? "HABIT DESIGNATION" : "DIRECTIVE TITLE"}
            </label>
            <input
              ref={titleInputRef}
              id={titleInputId}
              type="text"
              className={`quick-add__input ${titleError ? "quick-add__input--invalid" : ""}`}
              placeholder={
                tab === "habit"
                  ? "e.g., Cold Plunge, Read 20 Pages..."
                  : "e.g., Deploy production build..."
              }
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (submitState === "error") setSubmitState("idle");
              }}
              onBlur={() => setTitleTouched(true)}
              aria-invalid={Boolean(titleError) || undefined}
              aria-describedby={titleError ? titleErrorId : undefined}
              maxLength={100}
            />
            {titleError && (
              <p id={titleErrorId} className="quick-add__error" role="alert">
                {titleError}
              </p>
            )}
          </div>

          {tab === "habit" ? (
            <>
              <div className="quick-add__field">
                <span className="quick-add__label t-label">TRACKING TYPE</span>
                <div className="quick-add__pill-row" role="group" aria-label="Tracking type">
                  {(
                    [
                      { id: "standard", label: "CHECKMARK" },
                      { id: "metric", label: "COUNTER" },
                      { id: "limiter", label: "LIMITER" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={habitType === opt.id}
                      className={`quick-add__pill ${habitType === opt.id ? "quick-add__pill--active" : ""}`}
                      onClick={() => {
                        playMechanicalClick();
                        setHabitType(opt.id);
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="quick-add__field">
                <span className="quick-add__label t-label">CADENCE</span>
                <div className="quick-add__pill-row" role="group" aria-label="Habit cadence">
                  {(
                    [
                      { id: "daily", label: "DAILY" },
                      { id: "specific_days", label: "SPECIFIC DAYS" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={period === opt.id}
                      className={`quick-add__pill ${period === opt.id ? "quick-add__pill--active" : ""}`}
                      onClick={() => {
                        playMechanicalClick();
                        setPeriod(opt.id);
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {period === "specific_days" && (
                <div className="quick-add__field">
                  <span className="quick-add__label t-label">ACTIVE DAYS</span>
                  <div className="quick-add__days-grid" role="group" aria-label="Active weekdays">
                    {DAYS.map((d) => {
                      const isSelected = daysOfWeek.includes(d.val);
                      return (
                        <button
                          key={d.val}
                          type="button"
                          aria-label={d.full}
                          aria-pressed={isSelected}
                          className={`quick-add__day-btn ${isSelected ? "quick-add__day-btn--selected" : ""}`}
                          onClick={() => toggleDay(d.val)}
                        >
                          {d.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="quick-add__field">
                <span className="quick-add__label t-label">DURATION</span>
                <div className="quick-add__pill-row" role="group" aria-label="Habit duration">
                  {(
                    [
                      { id: "continuing", label: "FOREVER" },
                      { id: "7", label: "7D" },
                      { id: "14", label: "14D" },
                      { id: "30", label: "30D" },
                      { id: "custom", label: "END DATE" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={durationPreset === opt.id}
                      className={`quick-add__pill ${durationPreset === opt.id ? "quick-add__pill--active" : ""}`}
                      onClick={() => {
                        playMechanicalClick();
                        setDurationPreset(opt.id);
                        if (opt.id === "custom" && !customEndDate) {
                          setCustomEndDate(calculateEndDateFromDays(todayStr, 7));
                        }
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {durationPreset === "custom" && (
                  <div className="quick-add__custom-date">
                    <label htmlFor={endDateInputId} className="sr-only">
                      Custom end date
                    </label>
                    <input
                      id={endDateInputId}
                      type="date"
                      className={`quick-add__input ${endDateError ? "quick-add__input--invalid" : ""}`}
                      min={todayStr}
                      value={customEndDate}
                      onChange={(e) => setCustomEndDate(e.target.value)}
                      aria-invalid={Boolean(endDateError) || undefined}
                      aria-describedby={endDateError ? endDateErrorId : undefined}
                    />
                    {endDateError && (
                      <p id={endDateErrorId} className="quick-add__error" role="alert">
                        {endDateError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="quick-add__field">
              <span className="quick-add__label t-label">STRIP COLOR</span>
              <div
                className="quick-add__color-grid"
                role="radiogroup"
                aria-label="Directive strip color"
              >
                {SWATCH_COLORS.map((c) => {
                  const isSelected = color.toLowerCase() === c.toLowerCase();
                  return (
                    <button
                      key={c}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      aria-label={`Color ${c}`}
                      className={`quick-add__color-swatch ${
                        isSelected ? "quick-add__color-swatch--selected" : ""
                      }`}
                      style={{
                        borderColor: isSelected ? c : "rgba(255, 255, 255, 0.12)",
                      }}
                      onClick={() => {
                        playMechanicalClick();
                        setColor(c);
                      }}
                    >
                      <span
                        className="quick-add__color-dot"
                        style={{
                          background: c,
                          boxShadow: isSelected ? `0 0 8px ${c}` : "none",
                        }}
                      >
                        {isSelected && (
                          <CheckmarkDraw size={11} strokeWidth={3} color="#0b0c0e" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </form>
      </div>
    </BottomSheet>
  );
}
