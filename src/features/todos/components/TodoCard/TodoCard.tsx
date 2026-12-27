import { useState, useRef, useEffect, CSSProperties, PointerEvent } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Check, ChevronDown, ChevronUp, Trash2 } from "lucide-react";
import { SubTodo, Todo } from "../../types";
import { LucideIcon } from "../../../../shared/components/IconPicker/LucideIcon";
import { getToday } from "../../../../shared/utils/dateUtils";
import { CheckmarkDraw } from "../../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { OdometerNumber } from "../../../../shared/components/OdometerNumber/OdometerNumber";
import { useDeviceContext } from "../../../../shared/hooks/useDeviceContext";
import { SwipeActionRow } from "../../../../mobile/components/SwipeActionRow/SwipeActionRow";
import {
  DELETE_COLLAPSE_VARIANTS,
  HOLD_POWER_EASE,
  ICON_BLUR_SWAP_VARIANTS,
  SPRING_LAYOUT,
} from "../../../../shared/constants/motion";
import { useSpotlightBorder } from "../../../../shared/hooks/useSpotlightBorder";
import {
  playMechanicalClick,
  playSubtleThud,
  playHoldHum,
  stopHoldHum,
} from "../../../../shared/services/tactileAudioService";
import {
  canCompleteParentTodo,
  canCompleteSubTodo,
  canUncheckSubTodo,
  getSubTodoProgress,
  hasSubTodos,
  resolveSubTodoConfig,
  sortSubTodos,
} from "../../utils/subtodoUtils";
import "./TodoCard.css";

interface TodoCardProps {
  todo: Todo;
  onComplete: () => void;
  onClick: () => void;
  onToggleSubTodo?: (subtodoId: string) => void;
  onDelete?: () => void;
  onEdit?: () => void;
  onToggleExpand?: () => void;
  expanded?: boolean;
  dailyResetTime?: string;
  disableSwipe?: boolean;
}

const DEADZONE_PX = 12;

export function TodoCard({
  todo,
  onComplete,
  onClick,
  onToggleSubTodo,
  onDelete,
  onEdit,
  onToggleExpand,
  expanded,
  dailyResetTime,
  disableSwipe = false,
}: TodoCardProps) {
  const { isMobile } = useDeviceContext();
  const isGoal = hasSubTodos(todo);
  const orderedSubTodos = sortSubTodos(todo.subtodos || []);
  const subConfig = resolveSubTodoConfig(todo.subtodoConfig);
  const subProgress = getSubTodoProgress(orderedSubTodos);
  const parentCompletable = canCompleteParentTodo(todo);

  const [internalExpanded, setInternalExpanded] = useState<boolean>(isGoal);
  const isExpanded = expanded !== undefined ? expanded : internalExpanded;

  const [isHolding, setIsHolding] = useState(false);
  const [completeTriggered, setCompleteTriggered] = useState(false);
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const holdTimeoutRef = useRef<number | null>(null);
  const noticeTimeoutRef = useRef<number | null>(null);
  const hasHeldRef = useRef(false);
  const pointerStartCoordsRef = useRef<{ x: number; y: number } | null>(null);
  const spotlight = useSpotlightBorder<HTMLDivElement>();

  const HOLD_DURATION = 500;
  const isCompleted = todo.status === "done";
  const hasDescription = Boolean(todo.description && todo.description.trim() !== "");
  const hasExpandableContent = hasDescription || orderedSubTodos.length > 0;
  const isClickable = todo.type === "numbered" || hasExpandableContent;

  const cardStyle = {
    "--card-accent": todo.color || "#5B8DEF",
    cursor: isClickable ? "pointer" : "default",
  } as CSSProperties;

  const showNotice = (msg: string) => {
    setLockNotice(msg);
    if (noticeTimeoutRef.current) clearTimeout(noticeTimeoutRef.current);
    noticeTimeoutRef.current = window.setTimeout(() => {
      setLockNotice(null);
    }, 1800);
  };

  // ─── Interaction Handlers ───────────────────────────────────────
  const startHold = (e: PointerEvent<HTMLDivElement>) => {
    if (isCompleted) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }

    pointerStartCoordsRef.current = { x: e.clientX, y: e.clientY };

    if (!parentCompletable) {
      hasHeldRef.current = false;
      holdTimeoutRef.current = window.setTimeout(() => {
        hasHeldRef.current = true;
        playSubtleThud();
        showNotice("COMPLETE SUB-TODOS FIRST");
      }, 220);
      return;
    }

    setIsHolding(true);
    setCompleteTriggered(false);
    hasHeldRef.current = false;
    playHoldHum();

    holdTimeoutRef.current = window.setTimeout(() => {
      stopHoldHum();
      setCompleteTriggered(true);
      setIsHolding(false);
      hasHeldRef.current = true;
      holdTimeoutRef.current = null;
      playMechanicalClick();
      onComplete();
    }, HOLD_DURATION);
  };

  const cancelHold = () => {
    stopHoldHum();
    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }
    setIsHolding(false);
    pointerStartCoordsRef.current = null;
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    spotlight.onPointerMove(e);
    if (!pointerStartCoordsRef.current) return;

    const deltaX = Math.abs(e.clientX - pointerStartCoordsRef.current.x);
    const deltaY = Math.abs(e.clientY - pointerStartCoordsRef.current.y);

    if (deltaX > DEADZONE_PX || deltaY > DEADZONE_PX) {
      cancelHold();
    }
  };

  const handlePointerLeave = (e: PointerEvent<HTMLDivElement>) => {
    spotlight.onPointerLeave(e);
    cancelHold();
  };

  useEffect(() => {
    return () => {
      cancelHold();
      if (noticeTimeoutRef.current) clearTimeout(noticeTimeoutRef.current);
    };
  }, []);

  const handleToggleSection = () => {
    if (onToggleExpand) {
      onToggleExpand();
    } else {
      setInternalExpanded((prev) => !prev);
    }
  };

  const handlePointerUp = () => {
    const shouldClick = !hasHeldRef.current && pointerStartCoordsRef.current !== null;
    cancelHold();
    if (shouldClick && isClickable) {
      if (todo.type === "numbered") {
        onClick();
      } else if (hasExpandableContent) {
        if (onToggleExpand) {
          onClick();
        } else {
          setInternalExpanded((prev) => !prev);
        }
      }
    }
  };

  const handleSubTodoClick = (item: SubTodo) => {
    if (isCompleted || !onToggleSubTodo) return;

    if (!item.completed) {
      if (!canCompleteSubTodo(orderedSubTodos, item.id, subConfig)) {
        playSubtleThud();
        showNotice("COMPLETE PREVIOUS STEP FIRST");
        return;
      }
    } else {
      if (!canUncheckSubTodo(orderedSubTodos, item.id, subConfig)) {
        playSubtleThud();
        showNotice("UNCHECK LATER STEPS FIRST");
        return;
      }
    }

    playMechanicalClick();
    onToggleSubTodo(item.id);
  };

  // ─── Render Logic ───────────────────────────────────────────────
  let deadlineText = null;
  if (todo.deadline && !isCompleted) {
    const today = getToday(undefined, dailyResetTime);
    if (todo.deadline < today) {
      deadlineText = "OVERDUE";
    } else if (todo.deadline === today) {
      deadlineText = "DUE TODAY";
    } else {
      deadlineText = `DUE ${todo.deadline}`;
    }
  }

  let progressPercent = 0;
  if (todo.type === "numbered" && todo.numbered) {
    progressPercent = Math.min(100, (todo.numbered.current / todo.numbered.target) * 100);
  } else if (isGoal && subProgress.totalCount > 0) {
    progressPercent = subProgress.percent;
  }

  const typeBadgeLabel = isGoal
    ? `GOAL · ${subConfig.mode === "sequential" ? "SEQ" : "RANDOM"}`
    : todo.type.toUpperCase();

  const cardElement = (
    <motion.div
      layout
      variants={DELETE_COLLAPSE_VARIANTS}
      initial={false}
      animate="animate"
      exit="exit"
      transition={SPRING_LAYOUT}
      whileTap={{ scale: 0.985 }}
      className={`todo-card ${isCompleted ? "todo-card--completed" : ""} ${isHolding ? "todo-card--holding" : ""}`}
      style={cardStyle}
      onPointerEnter={spotlight.onPointerEnter}
      onPointerDown={startHold}
      onPointerUp={handlePointerUp}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onPointerCancel={handlePointerLeave}
      onContextMenu={(e) => {
        e.preventDefault();
      }}
    >
      {/* GPU scaleX hold fill with drain-back on early release */}
      <motion.div
        aria-hidden="true"
        className="todo-card__fill"
        initial={false}
        animate={{ scaleX: isHolding && !completeTriggered ? 1 : 0 }}
        transition={
          isHolding && !completeTriggered
            ? { duration: HOLD_DURATION / 1000, ease: HOLD_POWER_EASE }
            : { duration: 0.18, ease: [0.16, 1, 0.3, 1] }
        }
      />

      <div className="todo-card__content">
        <div className="todo-card__header">
          <div className="todo-card__title-group">
            <LucideIcon
              name={isGoal ? "ListChecks" : "CheckCircle"}
              size={20}
              className="todo-card__icon"
              style={{ color: isCompleted ? "var(--text-muted)" : "var(--card-accent)" }}
            />
            <span className="todo-card__title t-body">{todo.title}</span>
            {hasExpandableContent && (
              <button
                type="button"
                className="todo-card__expand-btn"
                aria-expanded={isExpanded}
                aria-label={isExpanded ? "Collapse details" : "Expand details"}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  handleToggleSection();
                }}
                title={isExpanded ? "Collapse details" : "Expand details"}
              >
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span
                    key={isExpanded ? "up" : "down"}
                    variants={ICON_BLUR_SWAP_VARIANTS}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="todo-card__icon-swap"
                    aria-hidden="true"
                  >
                    {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </motion.span>
                </AnimatePresence>
              </button>
            )}
          </div>
          <div className="todo-card__actions">
            {onEdit && !isCompleted && (
              <button
                type="button"
                className="todo-card__edit-btn"
                aria-label={`Edit ${todo.title}`}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit();
                }}
                title="Edit Todo"
              >
                <LucideIcon name="Pencil" size={14} />
              </button>
            )}
            {onEdit && !isCompleted && onDelete && (
              <span className="todo-card__actions-divider" aria-hidden="true" />
            )}
            {onDelete && (
              <button
                type="button"
                className="todo-card__delete-btn"
                aria-label={`Delete ${todo.title}`}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  playSubtleThud();
                  onDelete();
                }}
                title="Delete Todo"
              >
                <LucideIcon name="Trash2" size={14} />
              </button>
            )}
          </div>
        </div>

        <AnimatePresence initial={false}>
          {isExpanded && hasExpandableContent && (
            <motion.div
              className="todo-card__expanded-body"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={SPRING_LAYOUT}
              style={{ overflow: "hidden" }}
            >
              {hasDescription && (
                <div className="todo-card__description prose-measure t-body">{todo.description}</div>
              )}

              {orderedSubTodos.length > 0 && (
                <div
                  className="todo-card__subtodos"
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                >
                  {orderedSubTodos.map((step, index) => {
                    const isSeqLocked =
                      !step.completed &&
                      !canCompleteSubTodo(orderedSubTodos, step.id, subConfig);
                    const isStrictUncheckLocked =
                      step.completed &&
                      !canUncheckSubTodo(orderedSubTodos, step.id, subConfig);
                    const isNextStep =
                      !step.completed &&
                      subConfig.mode === "sequential" &&
                      subProgress.nextPendingId === step.id;

                    return (
                      <button
                        key={step.id}
                        type="button"
                        aria-pressed={step.completed}
                        aria-disabled={isSeqLocked || isStrictUncheckLocked || undefined}
                        disabled={isCompleted || !onToggleSubTodo}
                        onClick={() => handleSubTodoClick(step)}
                        className={[
                          "todo-card__subtodo-item",
                          step.completed ? "todo-card__subtodo-item--done" : "",
                          isSeqLocked ? "todo-card__subtodo-item--locked" : "",
                          isNextStep ? "todo-card__subtodo-item--next" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        title={
                          isSeqLocked
                            ? "Complete previous sub-todo first"
                            : isStrictUncheckLocked
                              ? "Uncheck later sub-todos first"
                              : step.completed
                                ? "Mark step incomplete"
                                : "Complete step"
                        }
                      >
                        <span
                          className={`todo-card__subtodo-box ${
                            step.completed ? "is-checked" : isSeqLocked ? "is-locked" : ""
                          }`}
                        >
                          {step.completed ? (
                            <CheckmarkDraw size={11} strokeWidth={2.6} />
                          ) : isSeqLocked ? (
                            <LucideIcon name="Lock" size={10} />
                          ) : null}
                        </span>
                        {subConfig.mode === "sequential" && (
                          <span className="todo-card__subtodo-step t-meta">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                        )}
                        <span className="todo-card__subtodo-title t-body">{step.title}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {lockNotice && (
          <div className="todo-card__lock-notice t-meta" role="status">[ {lockNotice} ]</div>
        )}

        <div className="todo-card__footer">
          <div className="todo-card__badges">
            <span className="badge t-meta">[ {typeBadgeLabel} ]</span>
            {!parentCompletable && !isCompleted && (
              <span className="badge t-meta" title="Parent cannot be completed until sub-todos finish">
                [ LOCKED ]
              </span>
            )}
            {deadlineText && (
              <span
                className="badge t-meta"
                style={{
                  color: deadlineText === "OVERDUE" ? "var(--strike-red)" : "var(--text-secondary)",
                }}
              >
                [ {deadlineText} ]
              </span>
            )}
            {todo.future && <span className="badge t-meta">[ STARTS {todo.future} ]</span>}
          </div>

          {todo.type === "numbered" && todo.numbered && (
            <div className="todo-card__progress-display t-meta">
              <OdometerNumber value={todo.numbered.current} />
              <span>/</span>
              <OdometerNumber value={todo.numbered.target} />
            </div>
          )}

          {isGoal && subProgress.totalCount > 0 && !isCompleted && (
            <div className="todo-card__progress-display t-meta">
              <OdometerNumber value={subProgress.completedCount} />
              <span>/</span>
              <OdometerNumber value={subProgress.totalCount} />
            </div>
          )}

          {isCompleted && (
            <div className="todo-card__complete-check">
              <CheckmarkDraw size={15} pulse={completeTriggered} />
            </div>
          )}
        </div>
      </div>

      {((todo.type === "numbered" && todo.numbered) || (isGoal && subProgress.totalCount > 0)) && (
        <div className="todo-card__progress-track">
          <div className="todo-card__progress-fill" style={{ width: `${progressPercent}%` }} />
        </div>
      )}
    </motion.div>
  );

  if (isMobile && !disableSwipe) {
    return (
      <SwipeActionRow
        leftAction={
          !isCompleted && parentCompletable
            ? {
                label: "DONE",
                icon: <Check size={14} />,
                onTrigger: () => {
                  playMechanicalClick();
                  onComplete();
                },
                tone: "accent",
              }
            : undefined
        }
        rightAction={
          onDelete
            ? {
                label: "DELETE",
                icon: <Trash2 size={14} />,
                onTrigger: onDelete,
                tone: "danger",
              }
            : undefined
        }
      >
        {cardElement}
      </SwipeActionRow>
    );
  }

  return cardElement;
}
