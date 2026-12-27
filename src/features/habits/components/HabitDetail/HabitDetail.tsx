import { useState, useEffect, useMemo, useRef } from "react";
import { motion } from "framer-motion";
import { Habit, HabitLog, HabitGroup } from "../../types";
import { getLogRange } from "../../services/logService";
import { getToday, subtractDays } from "../../../../shared/utils/dateUtils";
import { LucideIcon } from "../../../../shared/components/IconPicker/LucideIcon";
import { useToast } from "../../../../shared/components/Toast/Toast";
import { updateHabit, archiveHabit } from "../../services/habitService";
import { getGroups, createGroup } from "../../services/groupService";
import {
  isHabitScheduledToday,
  getHabitStartDate,
  getHabitEndDate,
  calculateDurationDays,
  calculateEndDateFromDays,
} from "../../utils/scheduleEngine";
import { DatePicker } from "../../../../shared/components/DatePicker/DatePicker";
import { OdometerNumber } from "../../../../shared/components/OdometerNumber/OdometerNumber";
import {
  ProgressActionButton,
  ProgressActionState,
} from "../../../../shared/components/ProgressActionButton/ProgressActionButton";
import { HoldToConfirmButton } from "../../../../shared/components/HoldToConfirmButton/HoldToConfirmButton";
import { useUserStore } from "../../../../shared/stores/userStore";
import { useDeviceContext } from "../../../../shared/hooks/useDeviceContext";
import { confirmDialog } from "../../../../shared/utils/tauri";
import { SHEET_MOBILE_VARIANTS, SPRING_MODAL } from "../../../../shared/constants/motion";
import { playMechanicalClick, playSubtleThud } from "../../../../shared/services/tactileAudioService";
import "./HabitDetail.css";

interface HabitDetailProps {
  habit: Habit;
  onClose: () => void;
  onUpdate: (updated: Habit) => void;
  onDeleteRequest: (habit: Habit) => void;
  userResetTime?: string;
  groups?: HabitGroup[];
  onGroupCreated?: (group: HabitGroup) => void;
}

export function HabitDetail({
  habit,
  onClose,
  onUpdate,
  onDeleteRequest,
  userResetTime,
  groups: propGroups,
  onGroupCreated,
}: HabitDetailProps) {
  const { userDoc } = useUserStore();
  const { isMobile } = useDeviceContext();
  const [logs, setLogs] = useState<HabitLog[]>([]);
  const { showToast } = useToast();

  // Edit states
  const [title, setTitle] = useState(habit.title);
  const [desc, setDesc] = useState(habit.description);
  const [selectedGroup, setSelectedGroup] = useState<string | null>(habit.group || null);
  const [durationType, setDurationType] = useState<"continuing" | "endpoint">(
    habit.duration?.type === "endpoint" ? "endpoint" : "continuing"
  );
  const [endDate, setEndDate] = useState<string>(getHabitEndDate(habit) || "");
  const [isCreatingNewGroup, setIsCreatingNewGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [groups, setGroups] = useState<HabitGroup[]>(propGroups || []);
  const [isSaving, setIsSaving] = useState(false);
  const [saveState, setSaveState] = useState<ProgressActionState>("idle");
  const [undoState, setUndoState] = useState<ProgressActionState>("idle");
  const [selectedHeatmapDate, setSelectedHeatmapDate] = useState<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (propGroups) {
      setGroups(propGroups);
    } else {
      getGroups()
        .then(setGroups)
        .catch((err) => console.error("Failed to load groups in HabitDetail", err));
    }
  }, [propGroups]);

  useEffect(() => {
    setTitle(habit.title);
    setDesc(habit.description);
    setSelectedGroup(habit.group || null);
    setDurationType(habit.duration?.type === "endpoint" ? "endpoint" : "continuing");
    setEndDate(getHabitEndDate(habit) || "");
    setIsCreatingNewGroup(false);
    setNewGroupName("");
    setSelectedHeatmapDate(null);
  }, [habit]);

  const today = getToday(undefined, userResetTime);
  const past28Days = subtractDays(today, 27);

  useEffect(() => {
    let active = true;
    async function loadLogs() {
      try {
        const data = await getLogRange(past28Days, today);
        if (active) setLogs(data);
      } catch (err) {
        console.error("Failed to load habit details", err);
      }
    }
    loadLogs();
    return () => { active = false; };
  }, [habit.id, today, past28Days]);

  // Generate trailing 28 days layout for Heatmap (7 days x 4 weeks)
  const heatmapCells = useMemo(() => {
    const weeklyResetDay = userDoc?.settings?.weeklyResetDay ?? 1;
    const completedDatesDesc =
      habit.period === "interval"
        ? logs
            .filter((l) => l.habits?.[habit.id]?.completed)
            .map((l) => l.date)
            .sort((a, b) => (a > b ? -1 : 1))
        : [];
    const cells = [];
    for (let i = 27; i >= 0; i--) {
      const d = subtractDays(today, i);
      const dayLog = logs.find((l) => l.date === d);
      const historicalHabit: Habit =
        habit.period === "interval"
          ? { ...habit, lastCompletedDate: completedDatesDesc.find((cd) => cd < d) ?? null }
          : { ...habit, lastCompletedDate: null };
      const isScheduled = isHabitScheduledToday(historicalHabit, d, weeklyResetDay);
      const entry = dayLog?.habits?.[habit.id];
      const hasActivity = Boolean(
        entry && ((entry.completions?.length ?? 0) > 0 || (entry.value ?? 0) > 0)
      );
      let isCompleted = false;
      if (habit.type === "limiter") {
        if (isScheduled) {
          if (habit.period === "weekly" || habit.period === "monthly" || habit.period === "interval") {
            const target = habit.metric?.targetValue ?? entry?.target;
            isCompleted = target === undefined ? true : (entry?.value ?? 0) <= target;
          } else {
            isCompleted = entry ? entry.value <= entry.target : true;
          }
        }
      } else if (habit.period === "weekly" || habit.period === "monthly" || habit.period === "interval") {
        isCompleted = Boolean(entry?.completed || hasActivity);
      } else {
        isCompleted = Boolean(entry?.completed || (hasActivity && isScheduled));
      }
      const status = isCompleted
        ? "Completed"
        : isScheduled
          ? "Missed"
          : "Rest Day (Not Scheduled)";
      cells.push({
        date: d,
        isCompleted,
        isScheduled,
        value: entry?.value ?? 0,
        status,
      });
    }
    return cells;
  }, [logs, habit, today, userDoc]);

  const selectedCell = heatmapCells.find((c) => c.date === selectedHeatmapDate) || null;

  // Generate path data for SVG sparkline (last 14 days)
  const sparklineData = useMemo(() => {
    if (habit.type === "standard") return null;
    const points = [];
    for (let i = 13; i >= 0; i--) {
      const d = subtractDays(today, i);
      const dayLog = logs.find((l) => l.date === d);
      const val = dayLog?.habits?.[habit.id]?.value || 0;
      points.push(val);
    }

    const max = Math.max(...points, habit.metric?.targetValue || 1);
    const min = 0;
    const range = max - min || 1;

    const svgPoints = points.map((p, index) => {
      const x = (index / 13) * 200;
      const y = 50 - ((p - min) / range) * 50;
      return `${x},${y}`;
    });

    return { points, polyline: svgPoints.join(" "), max };
  }, [logs, habit.id, today, habit]);

  const habitStartDate = getHabitStartDate(habit);
  const initialDurationType = habit.duration?.type === "endpoint" ? "endpoint" : "continuing";
  const initialEndDate = getHabitEndDate(habit) || "";

  const hasChanges =
    title !== habit.title ||
    desc !== habit.description ||
    selectedGroup !== (habit.group || null) ||
    durationType !== initialDurationType ||
    (durationType === "endpoint" && endDate !== initialEndDate) ||
    (isCreatingNewGroup && newGroupName.trim().length > 0);

  async function handleSave() {
    if (!hasChanges || isSaving) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      showToast("[ HABIT NAME CANNOT BE EMPTY ]");
      setSaveState("error");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => setSaveState("idle"), 1400);
      return;
    }
    if (durationType === "endpoint" && (!endDate || endDate < habitStartDate)) {
      showToast("[ END DATE MUST BE ON OR AFTER START DATE ]");
      setSaveState("error");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => setSaveState("idle"), 1400);
      return;
    }

    setIsSaving(true);
    setSaveState("busy");
    try {
      let finalGroupId = selectedGroup;

      if (isCreatingNewGroup && newGroupName.trim()) {
        try {
          const created = await createGroup(newGroupName.trim(), groups.length);
          finalGroupId = created.id;
          setGroups((prev) => [...prev, created]);
          onGroupCreated?.(created);
          setIsCreatingNewGroup(false);
          setNewGroupName("");
          setSelectedGroup(created.id);
        } catch (groupErr: any) {
          console.error("Failed to create new group:", groupErr);
          showToast(groupErr?.message ? `[ ${groupErr.message.toUpperCase()} ]` : "[ GROUP CREATION FAILED ]");
          setSaveState("error");
          setIsSaving(false);
          if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
          saveTimerRef.current = setTimeout(() => setSaveState("idle"), 1400);
          return;
        }
      }

      const nextDuration =
        durationType === "endpoint"
          ? { type: "endpoint" as const, endDate }
          : { type: "continuing" as const, endDate: null };

      const updated: Habit = {
        ...habit,
        title: trimmedTitle,
        description: desc,
        group: finalGroupId,
        duration: nextDuration,
      };
      await updateHabit(habit.id, {
        title: trimmedTitle,
        description: desc,
        group: finalGroupId,
        duration: nextDuration,
      });
      setTitle(trimmedTitle);
      onUpdate(updated);
      playMechanicalClick();
      setSaveState("success");
      showToast("[ HABIT UPDATED ]");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => setSaveState("idle"), 1100);
    } catch (err) {
      console.error("Failed to update habit:", err);
      setSaveState("error");
      showToast("[ FAILED TO SAVE ]");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => setSaveState("idle"), 1500);
    } finally {
      setIsSaving(false);
    }
  }

  async function handleUndo() {
    if (isSaving) return;
    try {
      setIsSaving(true);
      setUndoState("busy");
      const { uncompleteHabit } = await import("../../services/logService");
      const updates = await uncompleteHabit(habit.id, userResetTime);
      if (updates) {
        onUpdate({ ...habit, ...updates });
        playSubtleThud();
        setUndoState("success");
        showToast("[ LOG COMPILATION UNDONE ]");
      } else {
        setUndoState("idle");
        showToast("[ NOTHING TO UNDO ]");
      }
      onClose();
    } catch (err) {
      console.error("Failed to undo habit completion in detail modal:", err);
      setUndoState("error");
      showToast("[ FAILED TO UNDO ]");
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      undoTimerRef.current = setTimeout(() => setUndoState("idle"), 1400);
    } finally {
      setIsSaving(false);
    }
  }

  async function handleArchive() {
    const confirmed = await confirmDialog("Soft-delete (Archive) this habit? It won't appear, but data remains.");
    if (!confirmed) return;
    try {
      setIsSaving(true);
      await archiveHabit(habit.id);
      playSubtleThud();
      showToast("[ ARCHIVED ]");
      onUpdate({ ...habit, isArchived: true });
      onClose();
    } catch (err) {
      console.error("Failed to archive habit:", err);
      showToast("[ FAILED TO ARCHIVE ]");
      setIsSaving(false);
    }
  }

  const panelMotionProps = isMobile
    ? { variants: SHEET_MOBILE_VARIANTS, initial: "hidden", animate: "visible", exit: "exit" }
    : {
        initial: { x: "100%", opacity: 0.6 },
        animate: { x: 0, opacity: 1 },
        exit: { x: "100%", opacity: 0 },
        transition: SPRING_MODAL,
      };

  return (
    <motion.div
      className="habit-detail-overlay"
      onClick={() => {
        playSubtleThud();
        onClose();
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
    >
      <motion.div
        className="habit-detail-panel"
        onClick={(e) => e.stopPropagation()}
        {...panelMotionProps}
      >
        <div className="habit-detail__header">
          <h2 className="t-display">[ {habit.title.toUpperCase()} ]</h2>
          <button
            type="button"
            className="habit-detail__close"
            aria-label="Close habit details"
            onClick={() => {
              playSubtleThud();
              onClose();
            }}
          >
            <LucideIcon name="X" size={24} />
          </button>
        </div>

        <div className="habit-detail__content">
          {/* Analytics Section */}
          <section className="habit-detail__section">
            <h3 className="t-label habit-detail__section-heading">[ ANALYTICS ]</h3>

            <div className="habit-detail__stats-grid">
              <div className="habit-detail__stat-box">
                <span className="t-meta">LEVEL</span>
                <span className="t-display">
                  <OdometerNumber value={habit.level} />
                </span>
              </div>
              <div className="habit-detail__stat-box">
                <span className="t-meta">STREAK</span>
                <span className="t-display">
                  <OdometerNumber value={habit.currentStreak} />
                </span>
              </div>
              <div className="habit-detail__stat-box">
                <span className="t-meta">TOTAL</span>
                <span className="t-display">
                  <OdometerNumber value={habit.totalCompletions} />
                </span>
              </div>
            </div>

            <div className="habit-detail__heatmap-container">
              <div className="habit-detail__heatmap-header">
                <span className="t-meta">LAST 28 DAYS</span>
                <span className="t-meta habit-detail__heatmap-hint">TAP A DAY</span>
              </div>
              <div className="habit-detail__heatmap" role="grid" aria-label="Last 28 days activity">
                {heatmapCells.map((c) => {
                  const isSelected = selectedHeatmapDate === c.date;
                  const tooltip = `${c.date}: ${c.status}`;
                  let cellClass = "heatmap-cell";
                  if (c.isCompleted) {
                    cellClass += " completed";
                  } else if (c.isScheduled) {
                    cellClass += " missed";
                  } else {
                    cellClass += " rest-day";
                  }
                  if (isSelected) cellClass += " is-selected";

                  return (
                    <button
                      key={c.date}
                      type="button"
                      className={cellClass}
                      style={{
                        backgroundColor: c.isCompleted ? habit.color : "transparent",
                        borderColor: !c.isScheduled && !c.isCompleted ? "rgba(255, 255, 255, 0.05)" : undefined,
                        opacity: !c.isScheduled && !c.isCompleted ? 0.35 : 1,
                      }}
                      title={tooltip}
                      aria-label={tooltip}
                      aria-pressed={isSelected}
                      onClick={() =>
                        setSelectedHeatmapDate((prev) => (prev === c.date ? null : c.date))
                      }
                    />
                  );
                })}
              </div>
              {selectedCell && (
                <div className="habit-detail__heatmap-popover t-meta" role="status">
                  <span>
                    {selectedCell.date} · {selectedCell.status.toUpperCase()}
                    {habit.type !== "standard" && selectedCell.value > 0
                      ? ` (${selectedCell.value} ${habit.metric?.unit || ""})`
                      : ""}
                  </span>
                  <button
                    type="button"
                    className="habit-detail__popover-close t-meta"
                    aria-label="Dismiss day summary"
                    onClick={() => setSelectedHeatmapDate(null)}
                  >
                    [ X ]
                  </button>
                </div>
              )}
            </div>

            {sparklineData && (
              <div className="habit-detail__chart-container">
                <div className="habit-detail__chart-header">
                  <span className="t-meta">LAST 14 DAYS TREND</span>
                  <span
                    className="t-meta"
                    style={{ color: habit.type === "limiter" ? "var(--strike-red)" : habit.color }}
                  >
                    MAX: {sparklineData.max}
                  </span>
                </div>
                <svg viewBox="0 0 200 50" className="habit-detail__sparkline" aria-label="14 day trend chart">
                  {habit.type === "limiter" && habit.metric?.targetValue && (
                    <line
                      x1="0"
                      y1={50 - (habit.metric.targetValue / Math.max(sparklineData.max, 1)) * 50}
                      x2="200"
                      y2={50 - (habit.metric.targetValue / Math.max(sparklineData.max, 1)) * 50}
                      stroke="var(--strike-red)"
                      strokeDasharray="4 4"
                      strokeWidth="1"
                    />
                  )}
                  <motion.polyline
                    points={sparklineData.polyline}
                    fill="none"
                    stroke={habit.type === "limiter" ? "var(--text-secondary)" : habit.color}
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    initial={{ pathLength: 0, opacity: 0.25 }}
                    animate={{ pathLength: 1, opacity: 1 }}
                    transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
                  />
                  {habit.type === "metric" && habit.metric?.targetValue && (
                    <line
                      x1="0"
                      y1={50 - (habit.metric.targetValue / sparklineData.max) * 50}
                      x2="200"
                      y2={50 - (habit.metric.targetValue / sparklineData.max) * 50}
                      stroke="rgba(255, 255, 255, 0.25)"
                      strokeDasharray="2 2"
                      strokeWidth="1"
                    />
                  )}
                </svg>
              </div>
            )}
          </section>

          {/* Configuration Section */}
          <section className="habit-detail__section">
            <h3 className="t-label habit-detail__section-heading">[ CONFIGURATION ]</h3>

            <div className="habit-detail__form">
              <div className="form-group">
                <label htmlFor="habit-detail-name" className="t-meta">NAME</label>
                <input
                  id="habit-detail-name"
                  type="text"
                  className="t-body"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label htmlFor="habit-detail-desc" className="t-meta">DESCRIPTION</label>
                <textarea
                  id="habit-detail-desc"
                  className="t-body"
                  value={desc}
                  onChange={(e) => setDesc(e.target.value)}
                  rows={2}
                />
              </div>

              <div className="form-group">
                <label htmlFor="habit-detail-group" className="t-meta">GROUP</label>
                <div className="habit-detail__group-selector">
                  <select
                    id="habit-detail-group"
                    className="habit-detail__group-select t-body"
                    value={isCreatingNewGroup ? "__NEW__" : selectedGroup || ""}
                    onChange={(e) => {
                      if (e.target.value === "__NEW__") {
                        setIsCreatingNewGroup(true);
                      } else {
                        setIsCreatingNewGroup(false);
                        setSelectedGroup(e.target.value ? e.target.value : null);
                      }
                    }}
                  >
                    <option value="">[ NO GROUP / UNGROUPED ]</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name.toUpperCase()}
                      </option>
                    ))}
                    <option value="__NEW__">+ NEW GROUP...</option>
                  </select>

                  {isCreatingNewGroup && (
                    <div className="habit-detail__new-group-input-wrap">
                      <label htmlFor="habit-detail-new-group" className="sr-only">
                        New group name
                      </label>
                      <input
                        id="habit-detail-new-group"
                        type="text"
                        className="habit-detail__new-group-input t-body"
                        placeholder="ENTER NEW GROUP NAME"
                        value={newGroupName}
                        onChange={(e) => setNewGroupName(e.target.value)}
                        autoFocus
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="form-group">
                <span className="t-meta">DURATION / END DATE</span>
                <div className="habit-detail__duration-toggle">
                  <button
                    type="button"
                    aria-pressed={durationType === "continuing"}
                    className={`habit-detail__duration-btn ${durationType === "continuing" ? "habit-detail__duration-btn--active" : ""}`}
                    onClick={() => {
                      playMechanicalClick();
                      setDurationType("continuing");
                    }}
                  >
                    FOREVER
                  </button>
                  <button
                    type="button"
                    aria-pressed={durationType === "endpoint"}
                    className={`habit-detail__duration-btn ${durationType === "endpoint" ? "habit-detail__duration-btn--active" : ""}`}
                    onClick={() => {
                      playMechanicalClick();
                      setDurationType("endpoint");
                      if (!endDate || endDate < habitStartDate) {
                        const baseAnchor = habitStartDate > today ? habitStartDate : today;
                        setEndDate(calculateEndDateFromDays(baseAnchor, 7));
                      }
                    }}
                  >
                    FIXED END DATE
                  </button>
                </div>

                {durationType === "endpoint" && (() => {
                  const minEndDate = habitStartDate > today ? habitStartDate : today;
                  const resolvedEnd = endDate && endDate >= habitStartDate ? endDate : minEndDate;
                  const spanDays = calculateDurationDays(habitStartDate, resolvedEnd);
                  return (
                    <>
                      <DatePicker
                        value={resolvedEnd}
                        onChange={setEndDate}
                        min={minEndDate}
                        placeholder="SELECT END DATE..."
                        dailyResetTime={userResetTime}
                      />
                      <span className="habit-detail__duration-meta t-meta">
                        ENDS {resolvedEnd} ({spanDays} {spanDays === 1 ? "DAY" : "DAYS"} TOTAL • AUTO-ARCHIVES AFTER)
                      </span>
                    </>
                  );
                })()}
              </div>

              <div className="habit-detail__locked-props">
                <div className="locked-prop">
                  <LucideIcon name="Lock" size={12} />
                  <span className="t-meta">START DATE: {habitStartDate}</span>
                </div>
                <div className="locked-prop">
                  <LucideIcon name="Lock" size={12} />
                  <span className="t-meta">
                    PERIOD: {habit.period === "specific_days"
                      ? `SPECIFIC DAYS (${(habit.daysOfWeek || []).map((d: number) => ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][d]).join(", ")})`
                      : habit.period.toUpperCase()}
                  </span>
                </div>
                <div className="locked-prop">
                  <LucideIcon name="Lock" size={12} />
                  <span className="t-meta">TYPE: {habit.type.toUpperCase()}</span>
                </div>
                {habit.metric && (
                  <div className="locked-prop">
                    <LucideIcon name="Lock" size={12} />
                    <span className="t-meta">TARGET: {habit.metric.targetValue} {habit.metric.unit.toUpperCase()}</span>
                  </div>
                )}
              </div>

              <div className="habit-detail__actions">
                <ProgressActionButton
                  state={saveState}
                  busyLabel="[ SAVING... ]"
                  successLabel="[ SAVED ]"
                  errorLabel="[ RETRY ]"
                  className="btn-save t-label"
                  onClick={handleSave}
                  disabled={isSaving || !hasChanges}
                  ariaDescribedBy={!hasChanges ? "habit-save-hint" : undefined}
                >
                  [ SAVE EDITS ]
                </ProgressActionButton>
                <ProgressActionButton
                  state={undoState}
                  busyLabel="[ UNDOING... ]"
                  successLabel="[ UNDONE ]"
                  errorLabel="[ RETRY ]"
                  className="btn-undo t-label"
                  onClick={handleUndo}
                  disabled={isSaving}
                >
                  [ UNDO LOG ]
                </ProgressActionButton>
              </div>
              {!hasChanges && (
                <p id="habit-save-hint" className="habit-detail__save-hint t-meta">
                  No changes to save.
                </p>
              )}
            </div>
          </section>

          {/* Separated Archive vs Hold-to-Confirm Delete */}
          <section className="habit-detail__section danger-zone">
            <div className="habit-detail__archive-block">
              <div className="habit-detail__zone-copy">
                <span className="t-label">ARCHIVE</span>
                <span className="t-meta">Hide from active lists while keeping historical logs.</span>
              </div>
              <button
                type="button"
                className="t-label btn-archive"
                onClick={handleArchive}
                disabled={isSaving}
              >
                [ ARCHIVE HABIT ]
              </button>
            </div>

            <div className="habit-detail__delete-block">
              <div className="habit-detail__zone-copy">
                <span className="t-label habit-detail__delete-label">PERMANENT DELETE</span>
                <span className="t-meta">Hold to permanently purge this habit.</span>
              </div>
              <HoldToConfirmButton
                variant="danger"
                className="btn-delete"
                holdingLabel="[ KEEP HOLDING... ]"
                onConfirm={() => onDeleteRequest(habit)}
                disabled={isSaving}
              >
                [ HOLD TO DELETE ]
              </HoldToConfirmButton>
            </div>
          </section>
        </div>
      </motion.div>
    </motion.div>
  );
}
