import { useState, useEffect, useMemo, memo, type PointerEvent } from "react";
import { motion } from "framer-motion";
import { PunishmentChoice, PUNISHMENT_OPTIONS } from "../types";
import { LucideIcon } from "../../../shared/components/IconPicker/LucideIcon";
import { Habit, HabitGroup } from "../../habits/types";
import { getHabits, createHabit } from "../../habits/services/habitService";
import { getGroups } from "../../habits/services/groupService";
import { resetStrikes } from "../services/strikeService";
import { HabitForm, type HabitFormProps } from "../../habits/components/HabitForm/HabitForm";
import { TodoForm } from "../../todos/components/TodoForm/TodoForm";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { ProgressActionButton } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { SPRING_MODAL } from "../../../shared/constants/motion";
import { isTauri } from "../../../shared/utils/tauri";
import { playMechanicalClick, playSubtleThud, playLockLatch } from "../../../shared/services/tactileAudioService";
import "./PunishmentModal.css";

interface ProposedDeltaInfo {
  currentTarget: number;
  newTarget: number;
  delta: number;
  unit: string;
  isLimiter: boolean;
}

const getProposedDeltaInfo = (habit: Habit): ProposedDeltaInfo | null => {
  if (!habit.metric) return null;
  const currentTarget = habit.metric.targetValue;
  const unit = habit.metric.unit || "reps";
  if (habit.type === "limiter") {
    const decrease = Math.max(1, Math.round(currentTarget / 3));
    const newTarget = Math.max(1, currentTarget - decrease);
    return { currentTarget, newTarget, delta: decrease, unit, isLimiter: true };
  } else {
    const increase = Math.max(1, Math.round(currentTarget / 3));
    const newTarget = currentTarget + increase;
    return { currentTarget, newTarget, delta: increase, unit, isLimiter: false };
  }
};

interface HabitPenanceCardProps {
  habit: Habit;
  isSelected: boolean;
  deltaInfo: ProposedDeltaInfo | null;
  onSelect: (id: string) => void;
}

const HabitPenanceCard = memo(function HabitPenanceCard({
  habit,
  isSelected,
  deltaInfo,
  onSelect,
}: HabitPenanceCardProps) {
  return (
    <button
      type="button"
      className={`punishment-card ${isSelected ? "punishment-card--selected" : ""}`}
      aria-pressed={isSelected}
      onClick={() => {
        playMechanicalClick();
        onSelect(habit.id);
      }}
    >
      <div className="punishment-card__icon" style={{ color: habit.type === "limiter" ? "var(--strike-red)" : habit.color }}>
        <LucideIcon name={habit.icon || "Activity"} size={24} />
      </div>
      <div className="punishment-card__text">
        <span className="t-label">{habit.title}</span>
        <span className="t-meta" style={{ color: "var(--text-muted)", marginTop: 4 }}>
          {habit.type.toUpperCase()}
          {deltaInfo && (
            <>
              {" | "}
              <OdometerNumber value={deltaInfo.currentTarget} /> →{" "}
              <OdometerNumber value={deltaInfo.newTarget} suffix={` ${deltaInfo.unit}`} />{" "}
              [{" "}
              {deltaInfo.isLimiter ? "-" : "+"}
              <OdometerNumber value={deltaInfo.delta} />{" "}
              {deltaInfo.isLimiter ? "limit" : "target"} ]
            </>
          )}
        </span>
      </div>
      {isSelected && (
        <div className="punishment-card__check">
          <CheckmarkDraw size={18} withCircle pulse color="var(--strike-red)" />
        </div>
      )}
    </button>
  );
});

interface PunishmentModalProps {
  onConfirm: (choice: PunishmentChoice, habitId?: string, completedInline?: boolean) => void;
  onCancel: () => void;
  userResetTime?: string;
}

type PunishmentStep = "select_penance" | "select_habit" | "habit_form" | "todo_form";

export function PunishmentModal({ onConfirm, onCancel, userResetTime }: PunishmentModalProps) {
  const [step, setStep] = useState<PunishmentStep>("select_penance");
  const [selected, setSelected] = useState<PunishmentChoice | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.target instanceof Element && (
      e.target.closest("button") ||
      e.target.closest("input") ||
      e.target.closest("textarea") ||
      e.target.closest("select") ||
      e.target.closest("label") ||
      e.target.closest("a") ||
      e.target.closest("[role='button']") ||
      e.target.closest(".punishment-card") ||
      e.target.closest(".punishment-modal--form") ||
      e.target.closest(".todo-form") ||
      e.target.closest(".habit-form")
    )) return;

    if (isTauri()) {
      import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
        getCurrentWindow().startDragging();
      }).catch(() => {});
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setErrorMsg(null);
        if (step === "select_penance") {
          onCancel();
        } else {
          setStep("select_penance");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [step, onCancel]);

  // Difficulty Increase Selection
  const [habits, setHabits] = useState<Habit[]>([]);
  const [loadingHabits, setLoadingHabits] = useState(false);
  const [selectedHabitId, setSelectedHabitId] = useState<string | null>(null);

  // Groups for Form Creation
  const [groups, setGroups] = useState<HabitGroup[]>([]);

  useEffect(() => {
    if (step !== "select_habit") return;
    let active = true;
    setLoadingHabits(true);
    setErrorMsg(null);
    getHabits()
      .then((data) => {
        if (!active) return;
        const eligible = data.filter(
          (h) =>
            (h.type === "metric" || h.type === "limiter") &&
            h.isActive &&
            h.metric &&
            (h.type !== "limiter" || h.metric.targetValue > 1)
        );
        setHabits(eligible);
        setSelectedHabitId(eligible.length > 0 ? eligible[0].id : null);
      })
      .catch((err) => {
        if (!active) return;
        console.error("Error loading habits for penance:", err);
        setErrorMsg("Failed to load eligible habits. Go back and retry, or choose a different penance.");
      })
      .finally(() => {
        if (active) setLoadingHabits(false);
      });
    return () => { active = false; };
  }, [step]);

  useEffect(() => {
    if (step !== "habit_form" && step !== "todo_form") return;
    let active = true;
    setErrorMsg(null);
    getGroups()
      .then((data) => {
        if (active) setGroups(data);
      })
      .catch((err) => {
        if (!active) return;
        console.error("Error loading groups for penance:", err);
        setErrorMsg("Could not load habit groups. You can still submit without a group.");
      });
    return () => { active = false; };
  }, [step]);

  const handleConfirm = () => {
    if (!selected) return;
    setErrorMsg(null);

    if (selected === "increase_difficulty") {
      if (step === "select_penance") {
        setStep("select_habit");
      } else if (step === "select_habit" && selectedHabitId) {
        setConfirming(true);
        onConfirm("increase_difficulty", selectedHabitId);
      }
    } else if (selected === "add_habit") {
      setStep("habit_form");
    } else if (selected === "add_todo") {
      setStep("todo_form");
    }
  };

  const handleHabitSubmit = async (data: Parameters<HabitFormProps["onSubmit"]>[0]) => {
    setErrorMsg(null);
    try {
      setConfirming(true);
      const allHabits = await getHabits();
      const newHabit = {
        title: data.title,
        description: data.description,
        icon: data.icon,
        color: data.color,
        period: data.period,
        type: data.type,
        frequency: data.frequency,
        daysOfWeek: data.daysOfWeek,
        intervalDays: data.intervalDays,
        metric: data.metric,
        duration: data.duration,
        group: data.group,
        startDate: data.startDate,
        isActive: true,
        order: allHabits.length,
        createdAt: Date.now(),
        lastCompletedDate: null,
        archivedAt: null,
        level: 0,
        currentStreak: 0,
        longestStreak: 0,
        totalCompletions: 0,
        levelProgress: 0,
      };

      await createHabit(newHabit as unknown as Omit<Habit, "id" | "uid">);
      await resetStrikes();
      playLockLatch();
      onConfirm("add_habit", undefined, true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to create penance habit";
      console.error("Failed to create penance habit:", e);
      setErrorMsg(`${msg}. Check your fields and try submitting again.`);
      setConfirming(false);
    }
  };

  const handleTodoSuccess = async () => {
    setErrorMsg(null);
    try {
      setConfirming(true);
      await resetStrikes();
      playLockLatch();
      onConfirm("add_todo", undefined, true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to reset strikes";
      console.error("Failed to resolve strikes for penance todo:", e);
      setErrorMsg(`${msg}. Your todo was saved — retry resolving lockout.`);
      setConfirming(false);
      // Rethrow so TodoForm keeps the modal open with the retry error visible
      throw e;
    }
  };

  const proposedDeltas = useMemo(() => {
    const deltas: Record<string, ProposedDeltaInfo | null> = {};
    habits.forEach((h) => {
      deltas[h.id] = getProposedDeltaInfo(h);
    });
    return deltas;
  }, [habits]);

  // ── Render: Habit Form Step ─────────────────────────────────────
  if (step === "habit_form") {
    return (
      <div className="punishment-overlay" onPointerDown={handleDrag}>
        <div
          className="punishment-modal punishment-modal--form"
          role="dialog"
          aria-modal="true"
          aria-label="Create penance habit"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="punishment-modal__step-banner t-meta">STEP 2 OF 2 · CREATE PENANCE HABIT</div>
          {errorMsg && (
            <div role="alert" className="punishment-modal__error t-meta">{errorMsg}</div>
          )}
          <HabitForm
            groups={groups}
            onSubmit={handleHabitSubmit}
            onCancel={() => {
              setErrorMsg(null);
              setStep("select_penance");
            }}
            userResetTime={userResetTime}
          />
        </div>
      </div>
    );
  }

  // ── Render: Todo Form Step ──────────────────────────────────────
  if (step === "todo_form") {
    return (
      <div className="punishment-overlay" onPointerDown={handleDrag}>
        <div
          className="punishment-modal punishment-modal--form"
          role="dialog"
          aria-modal="true"
          aria-label="Create penance todo"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="punishment-modal__step-banner t-meta">STEP 2 OF 2 · CREATE PENANCE TODO</div>
          {errorMsg && (
            <div role="alert" className="punishment-modal__error t-meta">{errorMsg}</div>
          )}
          <TodoForm
            groups={groups}
            onClose={() => {
              setErrorMsg(null);
              setStep("select_penance");
            }}
            onSuccess={handleTodoSuccess}
            dailyResetTime={userResetTime}
          />
        </div>
      </div>
    );
  }

  const isStepTwo = step === "select_habit";
  const confirmDisabled = isStepTwo
    ? habits.length === 0 || !selectedHabitId || confirming
    : !selected || confirming;

  // ── Render: Selection Step ──────────────────────────────────────
  return (
    <div className="punishment-overlay" onClick={() => { playSubtleThud(); onCancel(); }} onPointerDown={handleDrag}>
      <motion.div
        layout
        transition={SPRING_MODAL}
        className="punishment-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isStepTwo ? "Select target habit" : "Choose your penance"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="punishment-modal__header" onPointerDown={handleDrag} style={{ cursor: "grab" }}>
          <div className="punishment-modal__step-cue t-meta">
            {isStepTwo ? "STEP 2 OF 2" : "STEP 1 OF 2"}
          </div>
          <h2 className="t-display">
            {isStepTwo ? "[ SELECT TARGET HABIT ]" : "[ CHOOSE YOUR PENANCE ]"}
          </h2>
          <p className="t-body prose-measure" style={{ color: "var(--text-muted)", marginTop: 8, marginInline: "auto" }}>
            {isStepTwo
              ? "Select an active habit to adjust its difficulty."
              : "Select one option to resolve your lockout and reset strikes to 0."}
          </p>
        </div>

        {errorMsg && (
          <div role="alert" className="punishment-modal__error t-meta">{errorMsg}</div>
        )}

        {!isStepTwo ? (
          <div className="punishment-modal__options">
            {PUNISHMENT_OPTIONS.map((opt) => {
              const isSelected = selected === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={isSelected}
                  className={`punishment-card ${isSelected ? "punishment-card--selected" : ""}`}
                  onClick={() => {
                    playMechanicalClick();
                    setSelected(opt.id);
                  }}
                >
                  <div className="punishment-card__icon">
                    <LucideIcon name={opt.icon} size={24} />
                  </div>
                  <div className="punishment-card__text">
                    <span className="t-label">{opt.title}</span>
                    <span className="t-meta" style={{ color: "var(--text-muted)", marginTop: 4 }}>
                      {opt.description}
                    </span>
                  </div>
                  {isSelected && (
                    <div className="punishment-card__check">
                      <CheckmarkDraw size={18} withCircle pulse color="var(--strike-red)" />
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="punishment-modal__options punishment-modal__options--scroll scroll-fade-y">
            {loadingHabits ? (
              <div className="punishment-modal__loading t-meta">[ RETRIEVING HABITS... ]</div>
            ) : habits.length === 0 ? (
              <div className="punishment-modal__empty">
                <span className="t-meta" style={{ color: "var(--strike-red)" }}>
                  [ NO ELIGIBLE HABITS FOUND ]
                </span>
                <span className="t-body mt-2 prose-measure" style={{ color: "var(--text-muted)", textAlign: "center", fontSize: "14px" }}>
                  Increasing difficulty requires active Metric or Limiter habits. Please go back and select another penance.
                </span>
              </div>
            ) : (
              habits.map((h) => (
                <HabitPenanceCard
                  key={h.id}
                  habit={h}
                  isSelected={selectedHabitId === h.id}
                  deltaInfo={proposedDeltas[h.id] || null}
                  onSelect={setSelectedHabitId}
                />
              ))
            )}
          </div>
        )}

        {confirmDisabled && !confirming && (
          <p className="t-meta punishment-modal__hint">
            {!isStepTwo
              ? "Select one penance card above to continue."
              : habits.length === 0
                ? "Go back to pick Add Habit or Add Todo instead."
                : "Select a habit above to apply the adjusted target."}
          </p>
        )}

        <div className="punishment-modal__footer">
          <button
            type="button"
            className="t-label punishment-modal__cancel"
            onClick={() => {
              setErrorMsg(null);
              if (isStepTwo) setStep("select_penance");
              else onCancel();
            }}
          >
            {isStepTwo ? "[ BACK ]" : "[ CANCEL ]"}
          </button>
          <ProgressActionButton
            className="t-label punishment-modal__confirm"
            state={confirming ? "busy" : "idle"}
            busyLabel={isStepTwo ? "[ APPLYING... ]" : "[ RESOLVING... ]"}
            onClick={handleConfirm}
            disabled={confirmDisabled}
          >
            {isStepTwo ? "[ CONFIRM ]" : "[ CONTINUE ]"}
          </ProgressActionButton>
        </div>
      </motion.div>
    </div>
  );
}
