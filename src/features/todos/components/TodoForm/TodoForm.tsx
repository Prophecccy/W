import { useState, CSSProperties, FormEvent } from "react";
import { AnimatePresence, motion, Reorder, useDragControls } from "framer-motion";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  GripVertical,
  ListChecks,
  Pipette,
  Plus,
  Trash2,
} from "lucide-react";
import {
  DEFAULT_SUBTODO_CONFIG,
  SequentialUncheckMode,
  SubTodo,
  SubTodoMode,
  Todo,
  TodoType,
} from "../../types";
import { createTodo, updateTodo } from "../../services/todoService";
import {
  createSubTodoItem,
  MAX_SUBTODOS,
  resolveSubTodoConfig,
  sortSubTodos,
} from "../../utils/subtodoUtils";
import { HabitGroup } from "../../../habits/types";
import { createGroup, sanitizeGroupName } from "../../../habits/services/groupService";
import { getToday } from "../../../../shared/utils/dateUtils";
import { sanitizeText } from "../../../../shared/utils/security";
import { DatePicker } from "../../../../shared/components/DatePicker/DatePicker";
import {
  DELETE_COLLAPSE_VARIANTS,
  SPRING_LAYOUT,
  SPRING_TACTILE,
} from "../../../../shared/constants/motion";
import { playMechanicalClick, playSubtleThud } from "../../../../shared/services/tactileAudioService";
import "./TodoForm.css";

export const TODO_STRIP_COLORS = [
  "#5B8DEF", // Endfield Blue
  "#4ADE80", // Emerald Green
  "#E8736C", // Rose Red
  "#F59E0B", // Amber Orange
  "#C084FC", // Violet Purple
  "#2DD4BF", // Cyan Teal
  "#F472B6", // Pink
  "#6B7280", // Slate Gray
];

type CreationMode = "choose" | "single" | "goal";

interface SubTodoReorderRowProps {
  step: SubTodo;
  index: number;
  total: number;
  mode: SubTodoMode;
  isSubmitting: boolean;
  onUpdateTitle: (id: string, value: string) => void;
  onMove: (index: number, direction: -1 | 1) => void;
  onRemove: (id: string) => void;
}

function SubTodoReorderRow({
  step,
  index,
  total,
  mode,
  isSubmitting,
  onUpdateTitle,
  onMove,
  onRemove,
}: SubTodoReorderRowProps) {
  const dragControls = useDragControls();
  return (
    <Reorder.Item
      value={step}
      dragListener={false}
      dragControls={dragControls}
      variants={DELETE_COLLAPSE_VARIANTS}
      initial="initial"
      animate="animate"
      exit="exit"
      whileDrag={{ scale: 1.02, zIndex: 10 }}
      transition={SPRING_TACTILE}
      className="todo-form__subtodo-row"
    >
      <button
        type="button"
        className="todo-form__subtodo-drag"
        aria-label={`Drag to reorder sub-todo ${index + 1}`}
        title="Drag to reorder"
        disabled={isSubmitting}
        onPointerDown={(e) => {
          if (!isSubmitting) dragControls.start(e);
        }}
      >
        <GripVertical size={13} aria-hidden="true" />
      </button>
      <span className="todo-form__subtodo-index t-meta">
        {mode === "sequential" ? String(index + 1).padStart(2, "0") : "::"}
      </span>
      <input
        type="text"
        maxLength={200}
        className={`todo-form__subtodo-edit-input t-body ${step.completed ? "is-done" : ""}`}
        value={step.title}
        onChange={(e) => onUpdateTitle(step.id, e.target.value)}
        disabled={isSubmitting}
        aria-label={`Sub-todo ${index + 1}`}
      />
      <div className="todo-form__subtodo-row-actions">
        <button
          type="button"
          className="todo-form__subtodo-icon-btn"
          onClick={() => onMove(index, -1)}
          disabled={index === 0 || isSubmitting}
          title="Move up"
          aria-label={`Move sub-todo ${index + 1} up`}
        >
          <ArrowUp size={12} />
        </button>
        <button
          type="button"
          className="todo-form__subtodo-icon-btn"
          onClick={() => onMove(index, 1)}
          disabled={index === total - 1 || isSubmitting}
          title="Move down"
          aria-label={`Move sub-todo ${index + 1} down`}
        >
          <ArrowDown size={12} />
        </button>
        <span className="todo-form__subtodo-divider" aria-hidden="true" />
        <button
          type="button"
          className="todo-form__subtodo-icon-btn todo-form__subtodo-icon-btn--delete"
          onClick={() => onRemove(step.id)}
          disabled={isSubmitting}
          title="Remove sub-todo"
          aria-label={`Remove sub-todo ${index + 1}`}
        >
          <Trash2 size={12} />
        </button>
      </div>
    </Reorder.Item>
  );
}

interface TodoFormProps {
  onClose: () => void;
  onSuccess?: () => void | Promise<void>;
  groups?: HabitGroup[];
  dailyResetTime?: string;
  todoToEdit?: Todo;
}

export function TodoForm({ onClose, onSuccess, groups = [], dailyResetTime, todoToEdit }: TodoFormProps) {
  const todayStr = getToday(undefined, dailyResetTime);

  const isEditingGoal = Boolean(
    todoToEdit && (todoToEdit.type === "goal" || (todoToEdit.subtodos && todoToEdit.subtodos.length > 0))
  );

  const [creationMode, setCreationMode] = useState<CreationMode>(() => {
    if (!todoToEdit) return "choose";
    return isEditingGoal ? "goal" : "single";
  });

  // Input fields
  const [title, setTitle] = useState(todoToEdit?.title ?? "");
  const [description, setDescription] = useState(todoToEdit?.description ?? "");
  const [singleType, setSingleType] = useState<"standard" | "numbered">(
    todoToEdit?.type === "numbered" ? "numbered" : "standard"
  );
  const [targetInput, setTargetInput] = useState(
    todoToEdit?.numbered?.target ? String(todoToEdit.numbered.target) : "5"
  );

  // Goal / Sub-todo state
  const initialConfig = resolveSubTodoConfig(todoToEdit?.subtodoConfig);
  const [subtodos, setSubtodos] = useState<SubTodo[]>(() =>
    todoToEdit?.subtodos ? sortSubTodos(todoToEdit.subtodos) : []
  );
  const [newStepTitle, setNewStepTitle] = useState("");
  const [subtodoMode, setSubtodoMode] = useState<SubTodoMode>(initialConfig.mode);
  const [autoCompleteParent, setAutoCompleteParent] = useState<boolean>(initialConfig.autoCompleteParent);
  const [allowEarlyParentCompletion, setAllowEarlyParentCompletion] = useState<boolean>(
    initialConfig.allowEarlyParentCompletion
  );
  const [sequentialUncheckMode, setSequentialUncheckMode] = useState<SequentialUncheckMode>(
    initialConfig.sequentialUncheckMode
  );
  const [showAdvancedRules, setShowAdvancedRules] = useState(false);

  // Strip Color Selection
  const [color, setColor] = useState<string>(() => todoToEdit?.color || "#5B8DEF");

  // Deadline selection
  const [deadlineMode, setDeadlineMode] = useState<"none" | "today" | "custom">(() => {
    if (!todoToEdit?.deadline) return "none";
    if (todoToEdit.deadline === todayStr) return "today";
    return "custom";
  });
  const [customDeadline, setCustomDeadline] = useState(
    todoToEdit?.deadline && todoToEdit.deadline !== todayStr ? todoToEdit.deadline : ""
  );
  const [postDeadlineAction, setPostDeadlineAction] = useState<"keep" | "disappear">(
    todoToEdit?.postDeadlineAction ?? "keep"
  );
  const [group, setGroup] = useState<string | null>(todoToEdit?.group ?? null);
  const [futureDate, setFutureDate] = useState(todoToEdit?.future ?? "");
  const [hasFutureDate, setHasFutureDate] = useState(todoToEdit ? !!todoToEdit.future : false);

  // Group creation state & errors
  const [newGroupName, setNewGroupName] = useState("");
  const [isCreatingGroup, setIsCreatingGroup] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const isGoalMode = creationMode === "goal";
  const effectiveType: TodoType = isGoalMode ? "goal" : singleType;

  const handleClose = () => {
    playSubtleThud();
    onClose();
  };

  const handleAddSubTodo = () => {
    const cleaned = sanitizeText(newStepTitle, 200);
    if (!cleaned) return;
    if (subtodos.length >= MAX_SUBTODOS) {
      playSubtleThud();
      setSubmitError(`Maximum of ${MAX_SUBTODOS} sub-todos reached.`);
      return;
    }
    playMechanicalClick();
    setSubtodos((prev) => [...prev, createSubTodoItem(cleaned, prev.length)]);
    setNewStepTitle("");
    setSubmitError(null);
  };

  const handleUpdateSubTodoTitle = (id: string, value: string) => {
    setSubtodos((prev) =>
      prev.map((item) => (item.id === id ? { ...item, title: value } : item))
    );
  };

  const handleReorderSubTodos = (reordered: SubTodo[]) => {
    setSubtodos((prev) => {
      if (
        prev.length === reordered.length &&
        prev.every((item, idx) => item.id === reordered[idx]?.id && item.order === idx)
      ) {
        return prev;
      }
      return reordered.map((item, idx) =>
        item.order === idx ? item : { ...item, order: idx }
      );
    });
  };

  const handleMoveSubTodo = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= subtodos.length) return;
    playMechanicalClick();
    setSubtodos((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(targetIndex, 0, moved);
      return copy.map((item, idx) => ({ ...item, order: idx }));
    });
  };

  const handleRemoveSubTodo = (id: string) => {
    playSubtleThud();
    setSubtodos((prev) =>
      prev
        .filter((item) => item.id !== id)
        .map((item, idx) => ({ ...item, order: idx }))
    );
  };

  const sanitizedGoalSteps = subtodos
    .map((item, idx) => ({
      ...item,
      title: sanitizeText(item.title, 200),
      order: idx,
    }))
    .filter((item) => item.title.length > 0);

  const resolvedDeadlineForValidation =
    deadlineMode === "today" ? todayStr : deadlineMode === "custom" ? customDeadline : null;
  const parsedTargetForValidation = parseInt(targetInput, 10);
  const clampedTargetForValidation = isNaN(parsedTargetForValidation)
    ? 5
    : Math.max(2, Math.min(999, parsedTargetForValidation));

  const disabledReason = !title.trim()
    ? `Enter a ${isGoalMode ? "goal" : "todo"} title to continue.`
    : deadlineMode === "custom" && !customDeadline
      ? "Select a custom deadline date."
      : hasFutureDate && !futureDate
        ? "Select a future start date."
        : hasFutureDate &&
            futureDate &&
            resolvedDeadlineForValidation &&
            resolvedDeadlineForValidation < futureDate
          ? "Deadline cannot be earlier than the start date."
          : !isGoalMode &&
              singleType === "numbered" &&
              todoToEdit?.numbered &&
              clampedTargetForValidation < todoToEdit.numbered.current
            ? `Target cannot be below current progress (${todoToEdit.numbered.current}).`
            : isGoalMode && sanitizedGoalSteps.length === 0
              ? "Add at least 1 sub-todo step."
              : null;

  const canSubmit = disabledReason === null && !isSubmitting;

  const handleSubmit = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!canSubmit) {
      if (disabledReason) setSubmitError(disabledReason);
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);
    playMechanicalClick();
    try {
      let finalGroup = group;
      if (group && group.startsWith("new_")) {
        if (newGroupName.trim()) {
          const sanitized = sanitizeGroupName(newGroupName);
          if (sanitized) {
            const lower = sanitized.toLowerCase();
            const existingGroup = groups.find(
              (g) => sanitizeGroupName(g.name).toLowerCase() === lower
            );
            if (existingGroup) {
              finalGroup = existingGroup.id;
            } else {
              const created = await createGroup(sanitized, groups.length);
              finalGroup = created.id;
            }
          } else {
            finalGroup = null;
          }
        } else {
          finalGroup = null;
        }
      }

      let deadlineVal: string | null = null;
      if (deadlineMode === "today") {
        deadlineVal = todayStr;
      } else if (deadlineMode === "custom" && customDeadline) {
        deadlineVal = customDeadline;
      }

      const todoData: any = {
        title: sanitizeText(title, 200),
        description: description ? sanitizeText(description, 2000) : "",
        color: color || "#5B8DEF",
        deadline: deadlineVal,
        future: hasFutureDate && futureDate ? futureDate : null,
        group: finalGroup,
        postDeadlineAction: deadlineVal ? postDeadlineAction : null,
      };

      if (effectiveType === "numbered") {
        const parsed = parseInt(targetInput, 10);
        const clampedTarget = isNaN(parsed) ? 5 : Math.max(2, Math.min(999, parsed));
        todoData.numbered = {
          current: todoToEdit?.numbered
            ? Math.min(todoToEdit.numbered.current, clampedTarget)
            : 0,
          target: clampedTarget,
        };
      }

      if (isGoalMode) {
        todoData.subtodos = sanitizedGoalSteps;
        todoData.subtodoConfig = {
          mode: subtodoMode,
          autoCompleteParent,
          allowEarlyParentCompletion,
          sequentialUncheckMode,
        };
      }

      window.dispatchEvent(new CustomEvent("w:skip-todo-refresh"));

      if (todoToEdit) {
        await updateTodo(todoToEdit.id, todoData);
      } else {
        todoData.type = effectiveType;
        todoData.order = Date.now();
        const stagger = Math.floor(Math.random() * 8) * 20;
        todoData.stickyPosition = { x: 100 + stagger, y: 100 + stagger };
        await createTodo(todoData);
        if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
          import("@tauri-apps/api/event")
            .then(({ emit }) => emit("w:launch-sticky"))
            .catch(() => {});
        } else {
          window.dispatchEvent(new CustomEvent("w:launch-sticky"));
        }
      }

      if (onSuccess) await onSuccess();
      setTitle("");
      setDescription("");
      setColor("#5B8DEF");
      setDeadlineMode("none");
      setCustomDeadline("");
      setPostDeadlineAction("keep");
      setTargetInput("5");
      setSubtodos([]);
      setNewStepTitle("");
      setSubtodoMode(DEFAULT_SUBTODO_CONFIG.mode);
      setAutoCompleteParent(DEFAULT_SUBTODO_CONFIG.autoCompleteParent);
      setAllowEarlyParentCompletion(DEFAULT_SUBTODO_CONFIG.allowEarlyParentCompletion);
      setSequentialUncheckMode(DEFAULT_SUBTODO_CONFIG.sequentialUncheckMode);

      onClose();
    } catch (err) {
      window.dispatchEvent(new CustomEvent("w:reset-todo-refresh"));
      console.error("Failed to save todo:", err);
      playSubtleThud();
      setSubmitError("Failed to save todo: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="todo-form todo-form--single">
      <AnimatePresence mode="wait" initial={false}>
        {creationMode === "choose" ? (
          <motion.div
            key="choose"
            className="todo-form__stage"
            initial={{ opacity: 0, x: -16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -16 }}
            transition={SPRING_TACTILE}
          >
            <div className="todo-form__header">
              <div className="todo-form__header-left">
                <span className="todo-form__step-badge t-meta">STEP 1 OF 2</span>
                <span className="t-label">[ SELECT DIRECTIVE TYPE ]</span>
              </div>
              <button
                type="button"
                className="todo-form__close t-label"
                onClick={handleClose}
                title="Close"
                aria-label="Close todo creator"
              >
                [ X ]
              </button>
            </div>

            <div className="todo-form__mode-chooser">
              <p className="t-meta todo-form__mode-subtitle">
                CHOOSE WHETHER THIS IS A SINGLE ACTION OR A MULTI-STEP GOAL WITH SUB-TODOS.
              </p>

              <div className="todo-form__mode-grid">
                <button
                  type="button"
                  className="todo-form__mode-card"
                  onClick={() => {
                    playMechanicalClick();
                    setCreationMode("single");
                    setSubmitError(null);
                  }}
                >
                  <div className="todo-form__mode-card-top">
                    <CheckSquare size={22} className="todo-form__mode-icon" aria-hidden="true" />
                    <span className="t-label">[ SINGLE TODO ]</span>
                  </div>
                  <span className="todo-form__mode-desc t-meta">
                    One standalone task or numbered repetition target. Clean, fast setup.
                  </span>
                </button>

                <button
                  type="button"
                  className="todo-form__mode-card todo-form__mode-card--goal"
                  onClick={() => {
                    playMechanicalClick();
                    setCreationMode("goal");
                    setSubmitError(null);
                  }}
                >
                  <div className="todo-form__mode-card-top">
                    <ListChecks size={22} className="todo-form__mode-icon" aria-hidden="true" />
                    <span className="t-label">[ GOAL / SUB-TODOS ]</span>
                  </div>
                  <span className="todo-form__mode-desc t-meta">
                    Group steps under one goal. Enforce strict sequence or complete in any order.
                  </span>
                </button>
              </div>
            </div>

            <div className="todo-form__action-row">
              <button type="button" className="btn-action btn-action--secondary" onClick={handleClose}>
                [ CANCEL ]
              </button>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key={creationMode}
            className="todo-form__stage"
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 16 }}
            transition={SPRING_TACTILE}
          >
            <div className="todo-form__header">
              <div className="todo-form__header-left">
                {!todoToEdit && (
                  <>
                    <button
                      type="button"
                      className="todo-form__back-btn t-meta"
                      onClick={() => {
                        playMechanicalClick();
                        setCreationMode("choose");
                        setSubmitError(null);
                      }}
                      title="Back to directive type selection"
                    >
                      <ArrowLeft size={13} aria-hidden="true" />
                      <span>BACK</span>
                    </button>
                    <span className="todo-form__step-badge t-meta">STEP 2 OF 2</span>
                  </>
                )}
                <span className="t-label">
                  {todoToEdit
                    ? isGoalMode
                      ? "[ EDIT GOAL ]"
                      : "[ EDIT TODO ]"
                    : isGoalMode
                      ? "[ GOAL CREATOR ]"
                      : "[ TODO CREATOR ]"}
                </span>
              </div>
              <button
                type="button"
                className="todo-form__close t-label"
                onClick={handleClose}
                title="Close"
                aria-label="Close todo creator"
              >
                [ X ]
              </button>
            </div>

            <form id="todo-form-main" onSubmit={handleSubmit} className="todo-form__body">
              {/* Title input (Prompt style) */}
              <div className="todo-form__field todo-form__field--title">
                <label htmlFor="todo-form-title" className="sr-only">
                  {isGoalMode ? "Goal title" : "Todo title"}
                </label>
                <span className="todo-form__prompt-char" aria-hidden="true">&gt;</span>
                <input
                  id="todo-form-title"
                  autoFocus
                  className="todo-form__title-input"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (submitError) setSubmitError(null);
                  }}
                  placeholder={isGoalMode ? "ENTER GOAL TITLE..." : "ENTER TODO TITLE..."}
                  disabled={isSubmitting}
                  aria-describedby={submitError ? "todo-form-error" : undefined}
                />
              </div>

              {/* Quick Notes/Details */}
              <div className="todo-form__field">
                <label htmlFor="todo-form-details" className="t-meta">DETAILS (OPTIONAL)</label>
                <textarea
                  id="todo-form-details"
                  className="todo-form__textarea t-body"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Add notes, bullet points, or context..."
                  disabled={isSubmitting}
                />
              </div>

              {/* GOAL MODE: Sub-Todos Builder & Sequence Rules */}
              {isGoalMode && (
                <div className="todo-form__goal-section">
                  <div className="todo-form__field">
                    <div className="todo-form__goal-header">
                      <label htmlFor="todo-form-subtodo-new" className="t-meta">
                        SUB-TODOS ({sanitizedGoalSteps.length}/{MAX_SUBTODOS})
                      </label>
                      <span className="t-meta" style={{ color: "var(--text-muted)" }}>
                        {subtodoMode === "sequential" ? "ORDERED 1 → N" : "ANY ORDER"}
                      </span>
                    </div>

                    <div className="todo-form__subtodo-add-row">
                      <input
                        id="todo-form-subtodo-new"
                        type="text"
                        className="todo-form__subtodo-input t-body"
                        value={newStepTitle}
                        onChange={(e) => setNewStepTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddSubTodo();
                          }
                        }}
                        placeholder="Add a sub-todo step and press Enter..."
                        disabled={isSubmitting}
                        aria-describedby={!newStepTitle.trim() ? "todo-subtodo-add-hint" : undefined}
                      />
                      <button
                        type="button"
                        className="todo-form__subtodo-add-btn t-meta"
                        onClick={handleAddSubTodo}
                        disabled={isSubmitting || !newStepTitle.trim() || subtodos.length >= MAX_SUBTODOS}
                        aria-describedby={!newStepTitle.trim() || subtodos.length >= MAX_SUBTODOS ? "todo-subtodo-add-hint" : undefined}
                      >
                        <Plus size={14} aria-hidden="true" />
                        <span>ADD</span>
                      </button>
                    </div>
                    {(!newStepTitle.trim() || subtodos.length >= MAX_SUBTODOS) && (
                      <span id="todo-subtodo-add-hint" className="todo-form__hint t-meta">
                        {subtodos.length >= MAX_SUBTODOS
                          ? `Limit of ${MAX_SUBTODOS} sub-todos reached.`
                          : "Type a step title to enable ADD."}
                      </span>
                    )}

                    {subtodos.length === 0 ? (
                      <div className="todo-form__subtodo-empty t-meta">
                        [ ADD AT LEAST 1 SUB-TODO TO CREATE THIS GOAL ]
                      </div>
                    ) : (
                      <Reorder.Group
                        axis="y"
                        values={subtodos}
                        onReorder={handleReorderSubTodos}
                        className="todo-form__subtodo-list"
                      >
                        <AnimatePresence initial={false}>
                          {subtodos.map((step, index) => (
                            <SubTodoReorderRow
                              key={step.id}
                              step={step}
                              index={index}
                              total={subtodos.length}
                              mode={subtodoMode}
                              isSubmitting={isSubmitting}
                              onUpdateTitle={handleUpdateSubTodoTitle}
                              onMove={handleMoveSubTodo}
                              onRemove={handleRemoveSubTodo}
                            />
                          ))}
                        </AnimatePresence>
                      </Reorder.Group>
                    )}
                  </div>

                  {/* Completion Order Choice */}
                  <div className="todo-form__field">
                    <span className="t-meta">COMPLETION ORDER</span>
                    <div className="todo-form__selector-group">
                      <button
                        type="button"
                        aria-pressed={subtodoMode === "sequential"}
                        className={`todo-form__selector-btn ${subtodoMode === "sequential" ? "active" : ""}`}
                        onClick={() => {
                          playMechanicalClick();
                          setSubtodoMode("sequential");
                        }}
                      >
                        {subtodoMode === "sequential" && <Check size={11} aria-hidden="true" />}
                        <span>SEQUENTIAL (IN ORDER)</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={subtodoMode === "random"}
                        className={`todo-form__selector-btn ${subtodoMode === "random" ? "active" : ""}`}
                        onClick={() => {
                          playMechanicalClick();
                          setSubtodoMode("random");
                        }}
                      >
                        {subtodoMode === "random" && <Check size={11} aria-hidden="true" />}
                        <span>RANDOM (ANY ORDER)</span>
                      </button>
                    </div>
                    <span className="t-meta todo-form__hint">
                      {subtodoMode === "sequential"
                        ? "Step N stays locked until Step N-1 is completed."
                        : "Complete sub-todos in any order you like."}
                    </span>
                  </div>

                  {/* Progressive Disclosure: Granular Behavior Options */}
                  <div className="todo-form__advanced-wrap">
                    <button
                      type="button"
                      aria-expanded={showAdvancedRules}
                      className="todo-form__advanced-toggle t-meta"
                      onClick={() => {
                        playMechanicalClick();
                        setShowAdvancedRules((prev) => !prev);
                      }}
                    >
                      <span>[ RULES &amp; OPTIONS ]</span>
                      <span className="todo-form__advanced-summary">
                        {autoCompleteParent ? "AUTO-DONE" : "MANUAL-DONE"} ·{" "}
                        {allowEarlyParentCompletion ? "EARLY-OK" : "LOCKED-PARENT"}
                        {subtodoMode === "sequential"
                          ? ` · ${sequentialUncheckMode === "cascade" ? "CASCADE-UNCHECK" : "STRICT-UNCHECK"}`
                          : ""}
                      </span>
                      {showAdvancedRules ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>

                    <AnimatePresence initial={false}>
                      {showAdvancedRules && (
                        <motion.div
                          key="advanced-rules"
                          className="todo-form__advanced-panel"
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={SPRING_LAYOUT}
                          style={{ overflow: "hidden" }}
                        >
                          <div className="todo-form__field">
                            <span className="t-meta">WHEN ALL SUB-TODOS ARE DONE</span>
                            <div className="todo-form__selector-group">
                              <button
                                type="button"
                                aria-pressed={autoCompleteParent}
                                className={`todo-form__selector-btn ${autoCompleteParent ? "active" : ""}`}
                                onClick={() => {
                                  playMechanicalClick();
                                  setAutoCompleteParent(true);
                                }}
                              >
                                {autoCompleteParent && <Check size={11} aria-hidden="true" />}
                                <span>AUTO-COMPLETE GOAL</span>
                              </button>
                              <button
                                type="button"
                                aria-pressed={!autoCompleteParent}
                                className={`todo-form__selector-btn ${!autoCompleteParent ? "active" : ""}`}
                                onClick={() => {
                                  playMechanicalClick();
                                  setAutoCompleteParent(false);
                                }}
                              >
                                {!autoCompleteParent && <Check size={11} aria-hidden="true" />}
                                <span>KEEP UNTIL HOLD</span>
                              </button>
                            </div>
                          </div>

                          <div className="todo-form__field">
                            <span className="t-meta">BEFORE ALL SUB-TODOS ARE DONE</span>
                            <div className="todo-form__selector-group">
                              <button
                                type="button"
                                aria-pressed={!allowEarlyParentCompletion}
                                className={`todo-form__selector-btn ${!allowEarlyParentCompletion ? "active" : ""}`}
                                onClick={() => {
                                  playMechanicalClick();
                                  setAllowEarlyParentCompletion(false);
                                }}
                              >
                                {!allowEarlyParentCompletion && <Check size={11} aria-hidden="true" />}
                                <span>BLOCK EARLY COMPLETE</span>
                              </button>
                              <button
                                type="button"
                                aria-pressed={allowEarlyParentCompletion}
                                className={`todo-form__selector-btn ${allowEarlyParentCompletion ? "active" : ""}`}
                                onClick={() => {
                                  playMechanicalClick();
                                  setAllowEarlyParentCompletion(true);
                                }}
                              >
                                {allowEarlyParentCompletion && <Check size={11} aria-hidden="true" />}
                                <span>ALLOW EARLY COMPLETE</span>
                              </button>
                            </div>
                          </div>

                          {subtodoMode === "sequential" && (
                            <div className="todo-form__field">
                              <span className="t-meta">WHEN UNCHECKING AN EARLIER STEP</span>
                              <div className="todo-form__selector-group">
                                <button
                                  type="button"
                                  aria-pressed={sequentialUncheckMode === "cascade"}
                                  className={`todo-form__selector-btn ${sequentialUncheckMode === "cascade" ? "active" : ""}`}
                                  onClick={() => {
                                    playMechanicalClick();
                                    setSequentialUncheckMode("cascade");
                                  }}
                                >
                                  {sequentialUncheckMode === "cascade" && <Check size={11} aria-hidden="true" />}
                                  <span>UNCHECK LATER STEPS TOO</span>
                                </button>
                                <button
                                  type="button"
                                  aria-pressed={sequentialUncheckMode === "strict"}
                                  className={`todo-form__selector-btn ${sequentialUncheckMode === "strict" ? "active" : ""}`}
                                  onClick={() => {
                                    playMechanicalClick();
                                    setSequentialUncheckMode("strict");
                                  }}
                                >
                                  {sequentialUncheckMode === "strict" && <Check size={11} aria-hidden="true" />}
                                  <span>REQUIRE UNCHECKING REVERSE</span>
                                </button>
                              </div>
                            </div>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              )}

              {/* Controls Grid: Single Task Type & Deadline */}
              <div
                className={`todo-form__controls-grid ${isGoalMode ? "todo-form__controls-grid--single-col" : ""}`}
              >
                {!isGoalMode && (
                  <div className="todo-form__field">
                    <span className="t-meta">TASK TYPE</span>
                    <div className="todo-form__selector-group">
                      <button
                        type="button"
                        aria-pressed={singleType === "standard"}
                        className={`todo-form__selector-btn ${singleType === "standard" ? "active" : ""}`}
                        onClick={() => {
                          playMechanicalClick();
                          setSingleType("standard");
                        }}
                        disabled={Boolean(todoToEdit)}
                      >
                        {singleType === "standard" && <Check size={11} aria-hidden="true" />}
                        <span>STANDARD</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={singleType === "numbered"}
                        className={`todo-form__selector-btn ${singleType === "numbered" ? "active" : ""}`}
                        onClick={() => {
                          playMechanicalClick();
                          setSingleType("numbered");
                        }}
                        disabled={Boolean(todoToEdit)}
                      >
                        {singleType === "numbered" && <Check size={11} aria-hidden="true" />}
                        <span>NUMBERED</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="todo-form__field">
                  <span className="t-meta">DEADLINE</span>
                  <div className="todo-form__selector-group">
                    {(["none", "today", "custom"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={deadlineMode === mode}
                        className={`todo-form__selector-btn ${deadlineMode === mode ? "active" : ""}`}
                        onClick={() => {
                          playMechanicalClick();
                          setDeadlineMode(mode);
                        }}
                      >
                        {deadlineMode === mode && <Check size={11} aria-hidden="true" />}
                        <span>{mode.toUpperCase()}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Custom Deadline Input */}
              {deadlineMode === "custom" && (
                <div className="todo-form__field todo-form__field--deadline">
                  <span className="t-meta">DEADLINE DATE</span>
                  <DatePicker
                    value={customDeadline}
                    onChange={setCustomDeadline}
                    min={getToday(undefined, dailyResetTime)}
                    disabled={isSubmitting}
                    placeholder="SELECT DEADLINE DATE..."
                    dailyResetTime={dailyResetTime}
                  />
                  <span className="t-meta" style={{ color: "var(--text-muted)", marginTop: "4px" }}>
                    Missing this deadline will issue a strike.
                  </span>
                </div>
              )}

              {/* Post-Deadline Action Selection */}
              {deadlineMode !== "none" && (
                <div className="todo-form__field todo-form__field--post-action">
                  <span className="t-meta">POST-DEADLINE ACTION</span>
                  <div className="todo-form__selector-group">
                    <button
                      type="button"
                      aria-pressed={postDeadlineAction === "keep"}
                      className={`todo-form__selector-btn ${postDeadlineAction === "keep" ? "active" : ""}`}
                      onClick={() => {
                        playMechanicalClick();
                        setPostDeadlineAction("keep");
                      }}
                      disabled={isSubmitting}
                    >
                      {postDeadlineAction === "keep" && <Check size={11} aria-hidden="true" />}
                      <span>KEEP ON BOARD</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={postDeadlineAction === "disappear"}
                      className={`todo-form__selector-btn todo-form__selector-btn--urgent ${postDeadlineAction === "disappear" ? "active" : ""}`}
                      onClick={() => {
                        playSubtleThud();
                        setPostDeadlineAction("disappear");
                      }}
                      disabled={isSubmitting}
                    >
                      {postDeadlineAction === "disappear" && <Check size={11} aria-hidden="true" />}
                      <span>VANISH FROM BOARD</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Numbered Repetitions Input */}
              {!isGoalMode && singleType === "numbered" && (
                <div className="todo-form__field todo-form__field--numbered">
                  <label htmlFor="todo-form-target-reps" className="t-meta">
                    TARGET REPETITIONS
                  </label>
                  <input
                    id="todo-form-target-reps"
                    type="number"
                    min="2"
                    max="999"
                    className="todo-form__number-input t-data"
                    value={targetInput}
                    onChange={(e) => setTargetInput(e.target.value)}
                    disabled={isSubmitting}
                  />
                </div>
              )}

              {/* Strip Color Selection */}
              <div className="todo-form__field todo-form__field--color">
                <div className="todo-form__color-header">
                  <span className="t-meta">STRIP COLOR</span>
                  <span className="t-meta todo-form__color-preview-badge" style={{ color }}>
                    [ {color.toUpperCase()} ]
                  </span>
                </div>
                <div className="todo-form__color-grid">
                  {TODO_STRIP_COLORS.map((c) => {
                    const isSelected = color.toLowerCase() === c.toLowerCase();
                    return (
                      <button
                        key={c}
                        type="button"
                        aria-pressed={isSelected}
                        className={`todo-form__color-btn ${isSelected ? "active" : ""}`}
                        style={{ "--swatch-color": c } as CSSProperties}
                        onClick={() => {
                          playMechanicalClick();
                          setColor(c);
                        }}
                        title={`Select strip color ${c}`}
                        aria-label={`Select strip color ${c}`}
                      >
                        <span className="todo-form__color-dot" style={{ backgroundColor: c }} />
                      </button>
                    );
                  })}

                  <label className="todo-form__custom-color-wrap" title="Custom color picker">
                    <span className="sr-only">Custom strip color</span>
                    <input
                      type="color"
                      className="todo-form__custom-color-input"
                      value={color}
                      onChange={(e) => setColor(e.target.value)}
                    />
                    <Pipette size={14} className="todo-form__pipette-icon" aria-hidden="true" />
                  </label>
                </div>
              </div>

              {/* Commencement Date Selector */}
              <div className="todo-form__field">
                <span className="t-meta">COMMENCEMENT</span>
                <div className="todo-form__selector-group">
                  <button
                    type="button"
                    aria-pressed={!hasFutureDate}
                    className={`todo-form__selector-btn ${!hasFutureDate ? "active" : ""}`}
                    onClick={() => {
                      playMechanicalClick();
                      setHasFutureDate(false);
                      setFutureDate("");
                    }}
                    disabled={isSubmitting}
                  >
                    {!hasFutureDate && <Check size={11} aria-hidden="true" />}
                    <span>IMMEDIATE</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={hasFutureDate}
                    className={`todo-form__selector-btn ${hasFutureDate ? "active" : ""}`}
                    onClick={() => {
                      playMechanicalClick();
                      setHasFutureDate(true);
                      setFutureDate(futureDate || getToday(undefined, dailyResetTime));
                    }}
                    disabled={isSubmitting}
                  >
                    {hasFutureDate && <Check size={11} aria-hidden="true" />}
                    <span>SCHEDULE START</span>
                  </button>
                </div>
              </div>

              {hasFutureDate && (
                <div className="todo-form__field todo-form__field--future">
                  <span className="t-meta">START DATE</span>
                  <DatePicker
                    value={futureDate || getToday(undefined, dailyResetTime)}
                    onChange={setFutureDate}
                    min={getToday(undefined, dailyResetTime)}
                    disabled={isSubmitting}
                    placeholder="SELECT START DATE..."
                    dailyResetTime={dailyResetTime}
                  />
                </div>
              )}

              {/* Group Selection */}
              <div className="todo-form__field">
                <span className="t-meta">GROUP CATEGORY</span>
                <div className="todo-form__groups-row">
                  <button
                    type="button"
                    aria-pressed={group === null && !isCreatingGroup}
                    className={`todo-form__group-tag ${group === null && !isCreatingGroup ? "active" : ""}`}
                    onClick={() => {
                      playMechanicalClick();
                      setGroup(null);
                      setIsCreatingGroup(false);
                      setNewGroupName("");
                    }}
                  >
                    {group === null && !isCreatingGroup && <Check size={10} aria-hidden="true" />}
                    <span>[ NONE ]</span>
                  </button>
                  {groups.map((g) => {
                    const active = group === g.id && !isCreatingGroup;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        aria-pressed={active}
                        className={`todo-form__group-tag ${active ? "active" : ""}`}
                        onClick={() => {
                          playMechanicalClick();
                          setGroup(g.id);
                          setIsCreatingGroup(false);
                          setNewGroupName("");
                        }}
                      >
                        {active && <Check size={10} aria-hidden="true" />}
                        <span>{`[ ${g.name.toUpperCase()} ]`}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-pressed={isCreatingGroup}
                    className={`todo-form__group-tag ${isCreatingGroup ? "active" : ""}`}
                    onClick={() => {
                      playMechanicalClick();
                      setIsCreatingGroup(true);
                      if (newGroupName.trim()) {
                        setGroup(`new_${newGroupName.trim().toLowerCase().replace(/\s+/g, "_")}`);
                      } else {
                        setGroup(null);
                      }
                    }}
                  >
                    {isCreatingGroup && <Check size={10} aria-hidden="true" />}
                    <span>[ + NEW ]</span>
                  </button>
                </div>
              </div>

              {isCreatingGroup && (
                <div className="todo-form__field todo-form__field--new-group">
                  <label htmlFor="todo-form-new-group" className="t-meta">
                    NEW GROUP NAME
                  </label>
                  <input
                    id="todo-form-new-group"
                    type="text"
                    maxLength={40}
                    className="todo-form__new-group-input t-body"
                    placeholder="Type new group name..."
                    value={newGroupName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewGroupName(val);
                      const cleaned = sanitizeGroupName(val);
                      setGroup(cleaned ? `new_${cleaned.toLowerCase().replace(/\s+/g, "_")}` : null);
                    }}
                    autoFocus
                    disabled={isSubmitting}
                  />
                </div>
              )}
            </form>

            {/* Sticky Bottom CTA Footer with inline error / disabled explanation */}
            <div className="todo-form__action-row">
              {(submitError || disabledReason) && (
                <p
                  id="todo-form-error"
                  role={submitError ? "alert" : "status"}
                  className={`todo-form__feedback t-meta ${submitError ? "todo-form__feedback--error" : ""}`}
                >
                  {submitError || disabledReason}
                </p>
              )}
              <div className="todo-form__action-buttons">
                <button type="button" className="btn-action btn-action--secondary" onClick={handleClose}>
                  [ CANCEL ]
                </button>
                <button
                  type="submit"
                  form="todo-form-main"
                  className="btn-action btn-action--primary"
                  disabled={!canSubmit}
                  aria-describedby={submitError || disabledReason ? "todo-form-error" : undefined}
                >
                  {isSubmitting
                    ? "[ SAVING... ]"
                    : todoToEdit
                      ? "[ SAVE CHANGES ]"
                      : isGoalMode
                        ? "[ CREATE GOAL ]"
                        : "[ CREATE TODO ]"}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
