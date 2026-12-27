import { useState, useRef, useEffect, type CSSProperties } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { SubTodo, Todo } from "../../todos/types";
import { getToday } from "../../../shared/utils/dateUtils";
import { forceInteractive, sendStickyRegions } from "./StickyCanvas";
import { LucideIcon } from "../../../shared/components/IconPicker/LucideIcon";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { useSpotlightBorder } from "../../../shared/hooks/useSpotlightBorder";
import { HOLD_POWER_EASE } from "../../../shared/constants/motion";
import {
  playHoldHum,
  playMechanicalClick,
  playSubtleThud,
  stopHoldHum,
} from "../../../shared/services/tactileAudioService";
import {
  addPendingCompletion,
  removePendingCompletion,
} from "../../todos/services/todoService";
import {
  canCompleteParentTodo,
  canCompleteSubTodo,
  canUncheckSubTodo,
  getSubTodoProgress,
  hasSubTodos,
  resolveSubTodoConfig,
  sortSubTodos,
} from "../../todos/utils/subtodoUtils";

import "./StickyNote.css";

interface StickyNoteProps {
  todo: Todo;
  position: { x: number; y: number };
  dailyResetTime?: string;
  onDragEnd: (todoId: string, pos: { x: number; y: number }) => void;
  onComplete: (todoId: string) => void;
  onIncrement: (todoId: string) => void;
  onFullComplete: (todoId: string) => void;
  onToggleSubTodo?: (todoId: string, subtodoId: string) => void;
  onRegionsChange?: () => void;
}

type CompletionState = 'idle' | 'completing' | 'undoable';

async function safeInvoke(cmd: string, args?: any) {
  const { isTauri } = await import("../../../shared/utils/tauri");
  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke(cmd, args);
    } catch (err) {
      console.error(`Failed to invoke command ${cmd}:`, err);
    }
  }
}


function hexToRgb(hex?: string): string {
  if (!hex) return "91, 141, 239";
  const cleaned = hex.replace("#", "");
  if (cleaned.length === 3) {
    const r = parseInt(cleaned[0] + cleaned[0], 16);
    const g = parseInt(cleaned[1] + cleaned[1], 16);
    const b = parseInt(cleaned[2] + cleaned[2], 16);
    return `${r}, ${g}, ${b}`;
  }
  if (cleaned.length === 6) {
    const r = parseInt(cleaned.slice(0, 2), 16);
    const g = parseInt(cleaned.slice(2, 4), 16);
    const b = parseInt(cleaned.slice(4, 6), 16);
    return `${r}, ${g}, ${b}`;
  }
  return "91, 141, 239";
}

export function StickyNote({
  todo,
  position,
  dailyResetTime,
  onDragEnd,
  onComplete,
  onIncrement,
  onFullComplete,
  onToggleSubTodo,
  onRegionsChange,
}: StickyNoteProps) {
  const isGoal = hasSubTodos(todo);
  const orderedSubTodos = sortSubTodos(todo.subtodos || []);
  const subConfig = resolveSubTodoConfig(todo.subtodoConfig);
  const subProgress = getSubTodoProgress(orderedSubTodos);
  const parentCompletable = canCompleteParentTodo(todo);

  const [pos, setPos] = useState(position);
  const [isHolding, setIsHolding] = useState(false);
  const [completionState, setCompletionState] = useState<CompletionState>('idle');
  const [isExiting, setIsExiting] = useState(false);
  const [expanded, setExpanded] = useState(isGoal);
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const spotlight = useSpotlightBorder<HTMLDivElement>();

  const noteRef = useRef<HTMLDivElement>(null);
  const livePosRef = useRef(position);
  const isDraggingRef = useRef(false);
  const holdTimeoutRef = useRef<number | null>(null);
  const hasHeldRef = useRef(false);

  const completionStateRef = useRef<CompletionState>('idle');
  const undoTimerRef = useRef<number | null>(null);
  const fillTimerRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);

  const setCompState = (state: CompletionState) => {
    completionStateRef.current = state;
    setCompletionState(state);
  };

  // ─── Stable callback refs ─────────────────────────────────────
  // The native drag useEffect must NEVER tear down mid-drag.
  // Storing callbacks in refs lets us depend only on [todo.id]
  // so Firestore-triggered re-renders don't kill active listeners.
  const todoRef = useRef(todo);
  todoRef.current = todo;
  const onDragEndRef = useRef(onDragEnd);
  onDragEndRef.current = onDragEnd;
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const onIncrementRef = useRef(onIncrement);
  onIncrementRef.current = onIncrement;
  const onFullCompleteRef = useRef(onFullComplete);
  onFullCompleteRef.current = onFullComplete;
  const onRegionsChangeRef = useRef(onRegionsChange);
  onRegionsChangeRef.current = onRegionsChange;

  const showNotice = (msg: string) => {
    setLockNotice(msg);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setLockNotice(null);
    }, 1800);
  };

  useEffect(() => {
    if (!onRegionsChangeRef.current) return;
    const t = window.setTimeout(() => {
      onRegionsChangeRef.current?.();
    }, 180);
    return () => clearTimeout(t);
  }, [expanded, orderedSubTodos.length]);

  const HOLD_DURATION = 500;

  // Sync external position changes — but NEVER during an active drag.
  // If Firestore fires onSnapshot mid-drag, we must ignore it so the
  // note doesn't teleport to the stale DB position.
  useEffect(() => {
    if (isDraggingRef.current) return;
    setPos(position);
    livePosRef.current = position;
  }, [position]);

  // ─── FULLY NATIVE drag system ─────────────────────────────────
  // Bypasses React synthetic events entirely for maximum performance.
  // Uses window-level listeners for move/up so the cursor is tracked
  // even when it leaves the note's bounding box mid-drag.
  //
  // CRITICAL: setPointerCapture DOES NOT WORK in WebView2 transparent
  // windows because the OS stops delivering WM_POINTER* messages when
  // WS_EX_TRANSPARENT is set. Instead, we tell Rust to keep the window
  // interactive (DRAG_MODE = true) the moment the user presses down,
  // BEFORE any movement threshold. This prevents the polling thread
  // from ever toggling transparency during an active interaction.
  useEffect(() => {
    const el = noteRef.current;
    if (!el) return;

    let dragStart: { x: number; y: number; ox: number; oy: number } | null = null;
    let hasMoved = false;
    let latestDx = 0;
    let latestDy = 0;
    let dragModeEngaged = false;
    let regionsTimer: ReturnType<typeof setTimeout> | null = null;

    const onVisibilityTearDown = () => {
      if (document.hidden && dragStart) {
        onUp(new PointerEvent("pointercancel"));
      }
    };

    const onBlurTearDown = () => {
      if (dragStart) {
        onUp(new PointerEvent("pointercancel"));
      }
    };

    // Detach window listeners (safe to call even if not attached)
    const detachWindowListeners = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", onBlurTearDown);
      document.removeEventListener("visibilitychange", onVisibilityTearDown);
    };

    const onMove = (e: PointerEvent) => {
      if (!dragStart) return;

      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;

      // 15px threshold to cancel hold and visually start drag
      if (!hasMoved && (Math.abs(dx) > 15 || Math.abs(dy) > 15)) {
        hasMoved = true;
        isDraggingRef.current = true;
        // Direct DOM class manipulation — zero React re-render mid-drag
        el.classList.add("sticky-note--dragging");
        el.classList.remove("sticky-note--holding");
        stopHoldHum();
        // Clear hold timer directly without React setState to preserve inline transform
        if (holdTimeoutRef.current) {
          clearTimeout(holdTimeoutRef.current);
          holdTimeoutRef.current = null;
        }
      }

      if (hasMoved) {
        // Clamp to viewport
        const width = el.offsetWidth || 220;
        const height = el.offsetHeight || 120;
        const maxDx = window.innerWidth - width - dragStart.ox;
        const minDx = -dragStart.ox;
        const maxDy = window.innerHeight - height - dragStart.oy;
        const minDy = -dragStart.oy;
        latestDx = Math.max(minDx, Math.min(maxDx, dx));
        latestDy = Math.max(minDy, Math.min(maxDy, dy));

        // Apply immediately to trace the hardware cursor synchronously with subtle GPU drag-lift
        el.style.transform = `translate3d(${latestDx}px, ${latestDy}px, 0) scale(1.02)`;

        // Update ref for final position
        livePosRef.current = {
          x: dragStart.ox + latestDx,
          y: dragStart.oy + latestDy,
        };
      }
    };

    const onUp = (_e: PointerEvent) => {
      // Remove window listeners immediately
      detachWindowListeners();

      const t = todoRef.current;
      const clicked = !hasMoved && !hasHeldRef.current;

      if (hasMoved) {
        const finalPos = livePosRef.current;

        // CRITICAL ORDER: Apply these while .sticky-note--dragging
        // is still present (transition: none !important is active).
        el.classList.remove("sticky-note--holding");

        // Set final left/top
        el.style.left = `${finalPos.x}px`;
        el.style.top = `${finalPos.y}px`;
        el.style.transform = "";

        // Sync React state OPTIMISTICALLY
        setPos(finalPos);
        onDragEndRef.current(t.id, finalPos);

        // Defer Rust hit-test regions update
        if (regionsTimer) clearTimeout(regionsTimer);
        regionsTimer = setTimeout(async () => {
          regionsTimer = null;
          let offsetX = 0;
          let offsetY = 0;
          try {
            const { isTauri } = await import("../../../shared/utils/tauri");
            if (isTauri()) {
              const { getCurrentWindow } = await import("@tauri-apps/api/window");
              const winPos = await getCurrentWindow().outerPosition();
              offsetX = winPos.x;
              offsetY = winPos.y;
            }
          } catch (err) {
            console.error("Failed to get window position for hit test:", err);
          }

          const notes = document.querySelectorAll(".sticky-note");
          const regions: Array<{ left: number; top: number; right: number; bottom: number }> = [];
          notes.forEach((n) => {
            const r = n.getBoundingClientRect();
            const dpr = window.devicePixelRatio;
            regions.push({
              left: Math.round(r.left * dpr) + offsetX,
              top: Math.round(r.top * dpr) + offsetY,
              right: Math.round(r.right * dpr) + offsetX,
              bottom: Math.round(r.bottom * dpr) + offsetY,
            });
          });
          sendStickyRegions(regions);
        }, 50);
      } else if (clicked) {
        // Handle click (without drag or hold)
        if (t.type === "numbered") {
          onIncrementRef.current(t.id);
        } else {
          setExpanded(prev => !prev);
        }
      }

      // ALWAYS clean up dragging classes and state on pointer up
      el.classList.remove("sticky-note--dragging");
      el.classList.remove("sticky-note--holding");
      isDraggingRef.current = false;

      // ALWAYS release drag mode on pointer up
      dragModeEngaged = false;
      safeInvoke("set_sticky_drag_mode", { dragging: false }).catch(() => {});

      cancelHold();
      dragStart = null;
      hasMoved = false;
      latestDx = 0;
      latestDy = 0;
    };

    const onDown = (e: PointerEvent) => {
      // Disable interaction if in purgatory or completing
      if (completionStateRef.current !== 'idle') return;

      // Only handle primary (left) button
      if (e.button !== 0) return;

      // Sub-todo buttons handle their own clicks without dragging or holding the note
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest?.(".sticky-note__subtodos, .sticky-note__subtodo-btn")) {
        forceInteractive();
        return;
      }

      // IMMEDIATELY tell Rust to keep the overlay interactive for the
      // entire duration of this pointer interaction.
      forceInteractive();
      dragModeEngaged = true;
      safeInvoke("set_sticky_drag_mode", { dragging: true }).catch(() => {});

      dragStart = {
        x: e.clientX,
        y: e.clientY,
        ox: livePosRef.current.x,
        oy: livePosRef.current.y,
      };
      hasMoved = false;

      // Use WINDOW-level listeners
      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      window.addEventListener("blur", onBlurTearDown);
      document.addEventListener("visibilitychange", onVisibilityTearDown);

      // Start hold-to-complete detection for standard and numbered todos
      const t = todoRef.current;
      hasHeldRef.current = false;

      if (!canCompleteParentTodo(t)) {
        holdTimeoutRef.current = window.setTimeout(() => {
          if (hasMoved) return;
          hasHeldRef.current = true;
          playSubtleThud();
          showNotice("COMPLETE SUB-TODOS FIRST");
        }, 220);
        return;
      }

      setIsHolding(true);
      playHoldHum();

      holdTimeoutRef.current = window.setTimeout(() => {
        if (hasMoved) return; // drag/move cancels hold
        stopHoldHum();
        hasHeldRef.current = true;
        setIsHolding(false);

        if (t.type === "numbered") {
          triggerCompletion(() => onFullCompleteRef.current(t.id));
        } else {
          triggerCompletion(() => onCompleteRef.current(t.id));
        }
      }, HOLD_DURATION);
    };

    console.log("[StickyNote] Attaching pointerdown listener to:", el, "todo:", todo.id);
    el.addEventListener("pointerdown", onDown);

    return () => {
      el.removeEventListener("pointerdown", onDown);
      detachWindowListeners();
      stopHoldHum();
      if (regionsTimer) {
        clearTimeout(regionsTimer);
        regionsTimer = null;
      }
      // Safety release: if note unmounts mid-drag (e.g. remote completion/delete), never leave OS hook locked
      if (isDraggingRef.current || dragModeEngaged) {
        isDraggingRef.current = false;
        dragModeEngaged = false;
        safeInvoke("set_sticky_drag_mode", { dragging: false }).catch(() => {});
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todo.id]); // ONLY re-attach listeners when the note identity changes

  const cancelHold = () => {
    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }
    stopHoldHum();
    setIsHolding(false);
  };

  const triggerCompletion = (callback: () => void) => {
    cancelHold();
    playMechanicalClick();
    setCompState('completing');

    const t = todoRef.current;
    addPendingCompletion(t.id, t.type === "numbered" ? t.numbered : undefined);

    if (fillTimerRef.current) clearTimeout(fillTimerRef.current);
    fillTimerRef.current = window.setTimeout(() => {
      if (completionStateRef.current !== 'completing') return;
      
      setCompState('undoable');
      
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      undoTimerRef.current = window.setTimeout(() => {
        if (completionStateRef.current === 'undoable') {
          setIsExiting(true);
          
          if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
          exitTimerRef.current = window.setTimeout(() => {
            removePendingCompletion(t.id);
            callback();
          }, 300); // wait for exit animation
        }
      }, 3500); // 3.5s undo window
    }, 300); // 300ms fill phase
  };

  const handleUndo = () => {
    playSubtleThud();
    if (fillTimerRef.current) {
      clearTimeout(fillTimerRef.current);
      fillTimerRef.current = null;
    }
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    setCompState('idle');

    // Revert pending completion
    removePendingCompletion(todoRef.current.id);
  };

  useEffect(() => {
    return () => {
      cancelHold();
      if (fillTimerRef.current) clearTimeout(fillTimerRef.current);
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (completionStateRef.current !== "idle") {
        removePendingCompletion(todoRef.current.id);
      }
    };
  }, []);

  const handleSubTodoClick = (step: SubTodo) => {
    if (!onToggleSubTodo || completionStateRef.current !== "idle") return;
    if (!step.completed) {
      if (!canCompleteSubTodo(orderedSubTodos, step.id, subConfig)) {
        playSubtleThud();
        showNotice("COMPLETE PREVIOUS STEP FIRST");
        return;
      }
    } else {
      if (!canUncheckSubTodo(orderedSubTodos, step.id, subConfig)) {
        playSubtleThud();
        showNotice("UNCHECK LATER STEPS FIRST");
        return;
      }
    }
    playMechanicalClick();
    onToggleSubTodo(todo.id, step.id);
  };

  // ─── Render Data ────────────────────────────────────────────────
  const today = getToday(undefined, dailyResetTime);
  let deadlineText: string | null = null;
  let isOverdue = false;

  if (todo.deadline) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(todo.deadline)) {
      const [y, m, d] = todo.deadline.split("-");
      const formattedDeadline = `${d}-${m}-${y}`;

      if (todo.deadline < today) {
        deadlineText = `DUE: ${formattedDeadline}`;
        isOverdue = true;
      } else if (todo.deadline === today) {
        deadlineText = "DUE: TODAY";
      } else {
        deadlineText = `DUE: ${formattedDeadline}`;
      }
    } else {
      deadlineText = `DUE: ${todo.deadline}`;
    }
  }

  let progressPercent = 0;
  if (todo.type === "numbered" && todo.numbered) {
    progressPercent = Math.min(100, (todo.numbered.current / todo.numbered.target) * 100);
  } else if (isGoal && subProgress.totalCount > 0) {
    progressPercent = subProgress.percent;
  }

  const cardStyle = {
    "--card-accent": todo.color,
    "--card-accent-rgb": hexToRgb(todo.color),
    left: `${pos.x}px`,
    top: `${pos.y}px`,
  } as CSSProperties;

  const baseClassName = [
    "sticky-note",
    isHolding && "sticky-note--holding",
    isExiting && "sticky-note--exiting",
  ].filter(Boolean).join(" ");

  // Ensure we don't wipe the native dragging class during a render
  const isNativeDragging = noteRef.current?.classList.contains("sticky-note--dragging");
  const finalClassName = isNativeDragging ? `${baseClassName} sticky-note--dragging` : baseClassName;

  let initiatedLabel = "INIT";
  let initiatedStr = "";
  if (todo.future && /^\d{4}-\d{2}-\d{2}$/.test(todo.future)) {
    const [fy, fm, fd] = todo.future.split("-");
    initiatedLabel = "START";
    initiatedStr = `${fd}-${fm}-${fy}`;
  } else {
    const initiatedDateObj = new Date(todo.createdAt);
    initiatedStr = `${initiatedDateObj.getDate().toString().padStart(2, '0')}-${(initiatedDateObj.getMonth() + 1).toString().padStart(2, '0')}-${initiatedDateObj.getFullYear()}`;
  }

  return (
    <div
      ref={noteRef}
      className={finalClassName}
      style={cardStyle}
      onPointerEnter={(e) => {
        if (!isDraggingRef.current && !noteRef.current?.classList.contains("sticky-note--dragging")) {
          spotlight.onPointerEnter(e);
        }
      }}
      onPointerMove={(e) => {
        if (isDraggingRef.current || noteRef.current?.classList.contains("sticky-note--dragging")) {
          return;
        }
        spotlight.onPointerMove(e);
      }}
      onPointerLeave={spotlight.onPointerLeave}
      onContextMenu={(e) => e.preventDefault()}
      draggable={false}
    >
      {/* Dynamic accelerated hold fill (GPU scaleX) */}
      {isHolding && completionState === 'idle' && (
        <motion.div
          className="sticky-note__hold-fill"
          initial={{ scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ duration: HOLD_DURATION / 1000, ease: HOLD_POWER_EASE }}
          style={{ transformOrigin: "left center", width: "100%" }}
        />
      )}

      {/* Completion & Undo fill overlay (GPU scaleX) */}
      {(completionState === 'completing' || completionState === 'undoable') && (
        <motion.div
          className={`sticky-note__fill ${
            completionState === 'completing' ? 'sticky-note__fill--completing' :
            completionState === 'undoable' ? 'sticky-note__fill--undoable' : ''
          }`}
          initial={{ scaleX: 0 }}
          animate={{
            scaleX: completionState === 'completing' ? 1 : 0
          }}
          transition={{
            duration: completionState === 'completing' ? 0.3
                    : completionState === 'undoable' ? 3.5
                    : 0,
            ease: completionState === 'completing' ? "easeOut"
                : completionState === 'undoable' ? "linear"
                : "linear"
          }}
          style={{ transformOrigin: "left center", width: "100%" }}
        />
      )}

      <div className={`sticky-note__content ${completionState === 'undoable' ? 'sticky-note__content--hidden' : ''}`}>
        <div className="sticky-note__header">
          <div className="sticky-note__checkbox-pod">
            <div className={`sticky-note__checkbox ${completionState === 'completing' || completionState === 'undoable' ? 'sticky-note__checkbox--checked' : ''}`}>
              {(completionState === 'completing' || completionState === 'undoable') && (
                <CheckmarkDraw size={11} strokeWidth={2.8} color="#0c0d0f" pulse />
              )}
            </div>
          </div>
          <div className="sticky-note__title" style={{ flex: 1 }}>{todo.title}</div>
          {(todo.description || orderedSubTodos.length > 0) && (
            <div style={{ color: "var(--text-muted)", display: "flex", alignItems: "center", marginLeft: "6px" }}>
              <LucideIcon name={expanded ? "ChevronUp" : "ChevronDown"} size={12} />
            </div>
          )}
        </div>

        <AnimatePresence initial={false}>
          {expanded && (todo.description || orderedSubTodos.length > 0) && (
            <motion.div
              className="sticky-note__expanded"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.15, ease: "easeInOut" }}
              style={{ overflow: "hidden" }}
            >
              {todo.description && (
                <div className="sticky-note__description">{todo.description}</div>
              )}
              {orderedSubTodos.length > 0 && (
                <div
                  className={`sticky-note__subtodos ${orderedSubTodos.length > 4 ? "scroll-fade-y" : ""}`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    forceInteractive();
                  }}
                >
                  {orderedSubTodos.map((step, idx) => {
                    const isSeqLocked =
                      !step.completed &&
                      !canCompleteSubTodo(orderedSubTodos, step.id, subConfig);
                    const isUncheckLocked =
                      step.completed &&
                      !canUncheckSubTodo(orderedSubTodos, step.id, subConfig);
                    const isNextStep =
                      !step.completed &&
                      subConfig.mode === "sequential" &&
                      subProgress.nextPendingId === step.id;
                    const stepTooltip = isUncheckLocked
                      ? "Strict sequential mode: uncheck later steps first"
                      : isSeqLocked
                        ? "Strict sequential mode: complete previous steps first"
                        : step.completed
                          ? "Click to mark incomplete"
                          : "Click to complete step";

                    return (
                      <button
                        key={step.id}
                        type="button"
                        aria-pressed={step.completed}
                        aria-disabled={isSeqLocked || isUncheckLocked || undefined}
                        title={stepTooltip}
                        className={[
                          "sticky-note__subtodo-btn",
                          step.completed ? "is-done" : "",
                          isSeqLocked ? "is-locked" : "",
                          isNextStep ? "is-next" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSubTodoClick(step);
                        }}
                      >
                        <span
                          className={`sticky-note__subtodo-box ${
                            step.completed ? "is-checked" : isSeqLocked ? "is-locked" : ""
                          }`}
                        >
                          {step.completed ? (
                            <LucideIcon name="Check" size={9} />
                          ) : isSeqLocked ? (
                            <LucideIcon name="Lock" size={8} />
                          ) : null}
                        </span>
                        {subConfig.mode === "sequential" && (
                          <span className="sticky-note__subtodo-index">
                            {String(idx + 1).padStart(2, "0")}
                          </span>
                        )}
                        <span className="sticky-note__subtodo-label">{step.title}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {lockNotice && (
          <div className="sticky-note__lock-notice">[ {lockNotice} ]</div>
        )}

        {((todo.type === "numbered" && todo.numbered) || (isGoal && subProgress.totalCount > 0)) && (
           <div className="sticky-note__progress-footer">
              <div className="sticky-note__badge sticky-note__badge--numbered">
                {todo.type === "numbered" && todo.numbered
                  ? `${todo.numbered.current}/${todo.numbered.target}`
                  : `${subProgress.completedCount}/${subProgress.totalCount} · ${
                      subConfig.mode === "sequential" ? "SEQ" : "RANDOM"
                    }${!parentCompletable ? " · LOCKED" : ""}`}
              </div>
              <div className="sticky-note__progress">
                <div
                  className="sticky-note__progress-fill"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
           </div>
        )}

        <div className="sticky-note__divider" />

        <div className="sticky-note__footer">
          <div className="sticky-note__footer-chip">
            <span className="sticky-note__chip-label">{initiatedLabel}</span>
            <span className="sticky-note__chip-val">{initiatedStr}</span>
          </div>
          <div className="sticky-note__footer-divider" />
          <div className={`sticky-note__footer-chip ${isOverdue ? 'sticky-note__footer-chip--overdue' : ''}`}>
            <span className="sticky-note__chip-label">{deadlineText ? 'DUE' : 'STATUS'}</span>
            <span className="sticky-note__chip-val">{deadlineText ? deadlineText.replace('DUE: ', '') : 'NO DEADLINE'}</span>
          </div>
        </div>
      </div>

      {completionState === 'undoable' && (
        <div 
          className="sticky-note__undo-overlay"
          onPointerDown={(e) => {
            e.stopPropagation();
            forceInteractive();
            handleUndo();
          }}
        >
          [ UNDO ]
        </div>
      )}
    </div>
  );
}
