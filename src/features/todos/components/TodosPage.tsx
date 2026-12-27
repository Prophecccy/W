import { useState, useEffect, useRef } from "react";
import { useOutletContext } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { ListTodo, ChevronUp, ChevronDown } from "lucide-react";
import { ELASTIC_PILL_TRANSITION, ICON_BLUR_SWAP_VARIANTS, SHEET_MOBILE_VARIANTS, SPRING_LAYOUT, SPRING_MODAL } from "../../../shared/constants/motion";
import { useDeviceContext } from "../../../shared/hooks/useDeviceContext";
import { useScrollMemory } from "../../../shared/hooks/useScrollMemory";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";
import { EmptyState } from "../../../shared/components/EmptyState/EmptyState";
import { useToast } from "../../../shared/components/Toast/Toast";
import { Todo } from "../types";
import { HabitGroup } from "../../habits/types";
import { getTodos, getCompletedTodos, completeTodo, completeNumberedTodoFull, incrementNumberedTodo, deleteTodo, toggleSubTodo } from "../services/todoService";
import { applySubTodoToggle, canCompleteParentTodo, hasSubTodos } from "../utils/subtodoUtils";
import { getGroups } from "../../habits/services/groupService";
import { HabitGroupHeader } from "../../habits/components/HabitGroupHeader/HabitGroupHeader";
import { TodoCard } from "./TodoCard/TodoCard";
import { TodoForm } from "./TodoForm/TodoForm";
import { getToday } from "../../../shared/utils/dateUtils";
import { LucideIcon } from "../../../shared/components/IconPicker/LucideIcon";
import { GroupManager } from "../../habits/components/GroupManager/GroupManager";
import "../../habits/components/HabitsPage.css";
import "./TodosPage.css";

type LayoutMode = 'default' | 'grouped';

export function TodosPage() {
  const { userDoc } = useOutletContext<{ userDoc: any }>();
  const { isMobile } = useDeviceContext();
  const { showToast } = useToast();
  const scrollMem = useScrollMemory<HTMLDivElement>('todos-page');
  const [activeTodos, setActiveTodos] = useState<Todo[]>([]);
  const [completedTodos, setCompletedTodos] = useState<Todo[]>([]);
  const [groups, setGroups] = useState<HabitGroup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isGroupManagerOpen, setIsGroupManagerOpen] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('default');
  const [expandedTodoIds, setExpandedTodoIds] = useState<Record<string, boolean>>({});
  const [todoToEdit, setTodoToEdit] = useState<Todo | undefined>(undefined);
  const skipRefreshUntilRef = useRef(0);

  const armSkipRefresh = () => {
    skipRefreshUntilRef.current = Date.now() + 2000;
  };
  const clearSkipRefresh = () => {
    skipRefreshUntilRef.current = 0;
  };

  const loadData = async (isBackground = false) => {
    if (!isBackground) {
      setIsLoading(true);
    }
    try {
      const [todos, completed, fetchedGroups] = await Promise.all([
        getTodos(),
        getCompletedTodos(),
        getGroups(),
      ]);

      setActiveTodos(todos);
      setCompletedTodos(completed);
      setGroups(fetchedGroups);
    } catch (e) {
      console.error(e);
    } finally {
      if (!isBackground) {
        setIsLoading(false);
      }
    }
  };

  useEffect(() => {
    loadData();
  }, [userDoc?.settings?.dailyResetTime]);

  // ── Custom event listener (N key / CommandPalette) ──
  useEffect(() => {
    const handleOpenForm = () => setIsFormOpen(true);
    const handleSkipRefresh = () => { armSkipRefresh(); };
    const handleResetSkipRefresh = () => { clearSkipRefresh(); };
    window.addEventListener("w:open-todo-form", handleOpenForm);
    window.addEventListener("w:skip-todo-refresh", handleSkipRefresh);
    window.addEventListener("w:reset-todo-refresh", handleResetSkipRefresh);

    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.get("action") === "new") {
      setIsFormOpen(true);
      const newUrl = window.location.pathname;
      window.history.replaceState({}, "", newUrl);
    }

    return () => {
      window.removeEventListener("w:open-todo-form", handleOpenForm);
      window.removeEventListener("w:skip-todo-refresh", handleSkipRefresh);
      window.removeEventListener("w:reset-todo-refresh", handleResetSkipRefresh);
    };
  }, []);

  useEffect(() => {
    if (!isFormOpen && !isGroupManagerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        if (isFormOpen) {
          setIsFormOpen(false);
          setTodoToEdit(undefined);
        } else if (isGroupManagerOpen) {
          setIsGroupManagerOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isFormOpen, isGroupManagerOpen]);

  useEffect(() => {
    let active = true;
    let unsubPromise: Promise<(() => void)[]> | null = null;

    const handleDataSynced = () => {
      console.log('TodosPage: Received w:data-synced event, refreshing...');
      if (active) loadData(true);
    };

    if (typeof window !== "undefined") {
      window.addEventListener("w:data-synced", handleDataSynced);
    }

    async function setupListeners() {
      try {
        const { isTauri } = await import("../../../shared/utils/tauri");
        if (!isTauri() || !active) return [];

        const { listen } = await import("@tauri-apps/api/event");
        if (!active) return [];

        const unsubHabit = await listen("widget-habit-updated", () => {
          if (active) loadData(true);
        });
        const unsubTodo = await listen("widget-todo-updated", () => {
          if (active) {
            if (Date.now() < skipRefreshUntilRef.current) {
              clearSkipRefresh();
              return;
            }
            loadData(true);
          }
        });

        const unsubSynced = await listen("w_data_synced", () => {
          if (active) loadData(true);
        });
        const unsubLocalDb = await listen("w_localdb_write", () => {
          if (active) loadData(true);
        });

        return [unsubHabit, unsubTodo, unsubSynced, unsubLocalDb];
      } catch (err) {
        console.error("Failed to setup Tauri listeners in TodosPage:", err);
        return [];
      }
    }

    unsubPromise = setupListeners();
    return () => {
      active = false;
      if (typeof window !== "undefined") {
        window.removeEventListener("w:data-synced", handleDataSynced);
      }
      if (unsubPromise) {
        unsubPromise.then((unsubs) => unsubs.forEach((unsub) => unsub())).catch(() => {});
      }
    };
  }, []);

  const handleComplete = async (todoId: string, updatedTodo?: Todo) => {
    try {
      // Optimistic update
      const completedTodo = updatedTodo || activeTodos.find(t => t.id === todoId);
      if (completedTodo) {
        if (!canCompleteParentTodo(completedTodo)) {
          return;
        }
        setActiveTodos(prev => prev.filter(t => t.id !== todoId));
        setCompletedTodos(prev => [{...completedTodo, status: "done", completedAt: Date.now()}, ...prev]);
        
        // Skip the next Tauri event re-fetch since we initiated this change
        armSkipRefresh();

        if (completedTodo.type === "numbered") {
           await completeNumberedTodoFull(todoId, completedTodo);
        } else {
           await completeTodo(todoId);
        }

        // Show global toast with undo action
        showToast(`[ TODO COMPLETED ] - ${completedTodo.title}`, {
          actionLabel: "UNDO",
          onAction: () => {
            void handleUndoComplete(completedTodo);
          },
        });
      }
    } catch (e) {
      console.error(e);
      clearSkipRefresh();
      loadData(true); // revert silently or update
    }
  };

  const handleToggleSubTodo = async (todoId: string, subtodoId: string) => {
    const todo = activeTodos.find(t => t.id === todoId);
    if (!todo) return;

    const prevSubtodos = todo.subtodos || [];
    const preview = applySubTodoToggle(todo, subtodoId);
    if (!preview.ok) return;

    const optimisticTodo: Todo = {
      ...todo,
      subtodos: preview.subtodos,
      updatedAt: Date.now(),
      ...(preview.shouldCompleteParent ? { status: "done", completedAt: Date.now() } : {}),
    };

    if (preview.shouldCompleteParent) {
      setActiveTodos(prev => prev.filter(t => t.id !== todoId));
      setCompletedTodos(prev => [optimisticTodo, ...prev]);
      showToast(`[ TODO COMPLETED ] - ${optimisticTodo.title}`, {
        actionLabel: "UNDO",
        onAction: () => {
          void handleUndoComplete({ ...todo, status: "active", completedAt: null }, prevSubtodos);
        },
      });
    } else {
      setActiveTodos(prev => prev.map(t => (t.id === todoId ? optimisticTodo : t)));
    }

    try {
      armSkipRefresh();
      const res = await toggleSubTodo(todoId, subtodoId);
      if (!res.ok) {
        clearSkipRefresh();
        loadData(true);
      }
    } catch (e) {
      console.error("Failed to toggle sub-todo:", e);
      clearSkipRefresh();
      loadData(true);
    }
  };

  const handleUndoComplete = async (targetTodo: Todo, restoreSubtodos?: Todo["subtodos"]) => {
    try {
      const todoId = targetTodo.id;
      const { updateTodo } = await import("../services/todoService");
      armSkipRefresh();
      const updates: Partial<Todo> = { status: "active", completedAt: null };
      if (restoreSubtodos) {
        updates.subtodos = restoreSubtodos;
      }
      if (targetTodo.type === "numbered" && targetTodo.numbered) {
        updates.numbered = { ...targetTodo.numbered };
      }
      await updateTodo(todoId, updates);
      
      setCompletedTodos(prev => prev.filter(t => t.id !== todoId));
      setActiveTodos(prev => [
        ...prev,
        {
          ...targetTodo,
          status: "active",
          completedAt: null,
          ...(restoreSubtodos ? { subtodos: restoreSubtodos } : {}),
        },
      ]);
    } catch (e) {
      console.error("Failed to undo todo completion:", e);
      clearSkipRefresh();
      showToast("[ UNDO FAILED — RETRY ]");
      loadData(true);
    }
  };

  const handleReactivateCompleted = async (todo: Todo) => {
    try {
      const todoId = todo.id;
      const { updateTodo } = await import("../services/todoService");
      armSkipRefresh();
      await updateTodo(todoId, { status: "active", completedAt: null });
      
      setCompletedTodos(prev => prev.filter(t => t.id !== todoId));
      setActiveTodos(prev => [...prev, { ...todo, status: "active", completedAt: null }]);
    } catch (e) {
      console.error("Failed to reactivate completed todo:", e);
      clearSkipRefresh();
      loadData(true);
    }
  };

  const handleDelete = async (todoId: string) => {
    const { confirmDialog } = await import("../../../shared/utils/tauri");
    if (await confirmDialog("Are you sure you want to delete this todo?")) {
      try {
        // Optimistic delete
        setActiveTodos(prev => prev.filter(t => t.id !== todoId));
        armSkipRefresh();
        await deleteTodo(todoId);
      } catch (e) {
        console.error(e);
        window.dispatchEvent(new CustomEvent("w:toast", { detail: "[ DELETE FAILED — RETRY ]" }));
        clearSkipRefresh();
        loadData(true);
      }
    }
  };

  const handleEdit = (todo: Todo) => {
    setTodoToEdit(todo);
    setIsFormOpen(true);
  };

  const handleCardClick = async (todoId: string) => {
    const todo = activeTodos.find(t => t.id === todoId);
    if (!todo) return;

    if (todo.type === "numbered" && todo.numbered) {
       try {
          const newCurrent = todo.numbered.current + 1;
          
          if (newCurrent >= todo.numbered.target) {
            const finishedTodo: Todo = {
              ...todo,
              numbered: { ...todo.numbered, current: newCurrent }
            };
            handleComplete(todoId, finishedTodo);
          } else {
            // Optimistic increment
            const updatedTodo: Todo = {
              ...todo,
              numbered: { ...todo.numbered, current: newCurrent }
            };
            setActiveTodos(prev => prev.map(t => 
              t.id === todoId ? updatedTodo : t
            ));
            await incrementNumberedTodo(todoId, updatedTodo);
          }
       } catch (e) {
          console.error(e);
          loadData(true);
       }
    } else {
       // Toggle description expansion
       setExpandedTodoIds(prev => ({
         ...prev,
         [todoId]: !(prev[todoId] ?? hasSubTodos(todo))
       }));
    }
  };

  const today = getToday(undefined, userDoc?.settings?.dailyResetTime);
  const currentTodos = activeTodos.filter(t => !t.future || t.future <= today);
  const futureTodos = activeTodos.filter(t => t.future && t.future > today);



  const modalMotionProps = isMobile
    ? { variants: SHEET_MOBILE_VARIANTS, initial: "hidden", animate: "visible", exit: "exit" }
    : {
        initial: { scale: 0.95, y: -10, opacity: 0 },
        animate: { scale: 1, y: 0, opacity: 1 },
        exit: { scale: 0.96, y: -8, opacity: 0 },
        transition: SPRING_MODAL,
      };

  const handleLayoutChange = (mode: LayoutMode) => {
    scrollMem.save();
    setLayoutMode(mode);
    scrollMem.restore();
  };

  return (
    <div className="todos-page">
      <header className="todos-page__header">
        <div className="habits-page__layout-toggle" role="tablist" aria-label="Todos layout mode">
          <button
            type="button"
            role="tab"
            aria-selected={layoutMode === 'default'}
            className={`t-label preset-btn ${layoutMode === 'default' ? 'preset-btn--active' : ''}`}
            onClick={() => handleLayoutChange('default')}
          >
            {layoutMode === 'default' && (
              <motion.span
                layoutId="todos-layout-pill"
                className="preset-btn__pill"
                transition={ELASTIC_PILL_TRANSITION}
              />
            )}
            <span className="preset-btn__label">
              <LucideIcon name="List" size={16} /> DEFAULT
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={layoutMode === 'grouped'}
            className={`t-label preset-btn ${layoutMode === 'grouped' ? 'preset-btn--active' : ''}`}
            onClick={() => handleLayoutChange('grouped')}
          >
            {layoutMode === 'grouped' && (
              <motion.span
                layoutId="todos-layout-pill"
                className="preset-btn__pill"
                transition={ELASTIC_PILL_TRANSITION}
              />
            )}
            <span className="preset-btn__label">
              <LucideIcon name="Folder" size={16} /> GROUPED
            </span>
          </button>
        </div>
        <div className="todos-page__actions">
          <button
            type="button"
            className="btn-action btn-action--secondary todos-page__action-btn"
            onClick={() => setIsGroupManagerOpen(true)}
          >
            [ GROUPS ]
          </button>
          <button
            type="button"
            className="btn-action btn-action--primary todos-page__action-btn"
            onClick={() => setIsFormOpen(true)}
          >
            [ + NEW TODO ]
          </button>
        </div>
      </header>

      <div className="todos-page__content" ref={scrollMem.ref}>
        {isLoading ? (
          <div className="todos-page__loading" role="status" aria-busy="true" aria-label="Loading todos">
            <SkeletonCard rows={2} height={84} />
            <SkeletonCard rows={2} height={84} />
            <SkeletonCard rows={2} height={84} />
          </div>
        ) : (
          <>
            <div style={{ maxWidth: "800px", margin: "0 auto", width: "100%", display: "flex", flexDirection: "column" }}>
              {currentTodos.length === 0 ? (
                <div className="todos-empty-wrapper">
                  <EmptyState
                    icon={<ListTodo size={22} strokeWidth={1.6} />}
                    title="NO ACTIVE TODOS"
                    description="Capture a single action, numbered repetition target, or multi-step goal."
                    actionLabel="[ + NEW TODO ]"
                    onAction={() => setIsFormOpen(true)}
                  />
                </div>
              ) : (
                <section style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  {layoutMode === "default" ? (
                    <AnimatePresence mode="popLayout" initial={false}>
                      {currentTodos.map(todo => (
                        <TodoCard 
                          key={todo.id} 
                          todo={todo} 
                          onComplete={() => handleComplete(todo.id)}
                          onClick={() => handleCardClick(todo.id)}
                          onDelete={() => handleDelete(todo.id)}
                          onEdit={() => handleEdit(todo)}
                          onToggleExpand={() => setExpandedTodoIds(prev => ({ ...prev, [todo.id]: !(prev[todo.id] ?? hasSubTodos(todo)) }))}
                          expanded={expandedTodoIds[todo.id] ?? hasSubTodos(todo)}
                          onToggleSubTodo={(subtodoId) => handleToggleSubTodo(todo.id, subtodoId)}
                          dailyResetTime={userDoc?.settings?.dailyResetTime}
                        />
                      ))}
                    </AnimatePresence>
                  ) : (
                    <div className="habits-grouped">
                      {groups.map(g => {
                        const groupTodos = currentTodos.filter(t => t.group === g.id);
                        if (groupTodos.length === 0) return null;
                        return (
                          <HabitGroupHeader key={g.id} title={g.name} count={groupTodos.length}>
                            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                              <AnimatePresence mode="popLayout" initial={false}>
                               {groupTodos.map(todo => (
                                <TodoCard 
                                  key={todo.id} 
                                  todo={todo} 
                                  onComplete={() => handleComplete(todo.id)}
                                  onClick={() => handleCardClick(todo.id)}
                                  onDelete={() => handleDelete(todo.id)}
                                  onEdit={() => handleEdit(todo)}
                                  onToggleExpand={() => setExpandedTodoIds(prev => ({ ...prev, [todo.id]: !(prev[todo.id] ?? hasSubTodos(todo)) }))}
                                  expanded={expandedTodoIds[todo.id] ?? hasSubTodos(todo)}
                          onToggleSubTodo={(subtodoId) => handleToggleSubTodo(todo.id, subtodoId)}
                                  dailyResetTime={userDoc?.settings?.dailyResetTime}
                                />
                              ))}
                              </AnimatePresence>
                            </div>
                          </HabitGroupHeader>
                        );
                      })}
                      {(() => {
                         const ungrouped = currentTodos.filter(t => !t.group || !groups.some(g => g.id === t.group));
                         if (ungrouped.length === 0) return null;
                         return (
                            <HabitGroupHeader title="UNGROUPED" count={ungrouped.length}>
                              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                                <AnimatePresence mode="popLayout" initial={false}>
                                 {ungrouped.map(todo => (
                                  <TodoCard 
                                    key={todo.id} 
                                    todo={todo} 
                                    onComplete={() => handleComplete(todo.id)}
                                    onClick={() => handleCardClick(todo.id)}
                                    onDelete={() => handleDelete(todo.id)}
                                    onEdit={() => handleEdit(todo)}
                                    onToggleExpand={() => setExpandedTodoIds(prev => ({ ...prev, [todo.id]: !(prev[todo.id] ?? hasSubTodos(todo)) }))}
                                    expanded={expandedTodoIds[todo.id] ?? hasSubTodos(todo)}
                          onToggleSubTodo={(subtodoId) => handleToggleSubTodo(todo.id, subtodoId)}
                                    dailyResetTime={userDoc?.settings?.dailyResetTime}
                                  />
                                ))}
                                </AnimatePresence>
                              </div>
                            </HabitGroupHeader>
                         )
                      })()}
                    </div>
                  )}
                </section>
              )}
 
                <div style={{ display: "flex", flexDirection: "column", gap: "32px", marginTop: "32px" }}>
                  {futureTodos.length > 0 && (
                    <section>
                       <h2 className="t-label" style={{ color: "var(--text-muted)", marginBottom: "16px" }}>[ UPCOMING ]</h2>
                       <div style={{ display: "flex", flexDirection: "column", gap: "12px", opacity: 0.6 }}>
                         <AnimatePresence mode="popLayout" initial={false}>
                         {futureTodos.map(todo => (
                           <TodoCard 
                             key={todo.id} 
                             todo={todo} 
                             onComplete={() => handleComplete(todo.id)}
                             onClick={() => handleCardClick(todo.id)}
                             onDelete={() => handleDelete(todo.id)}
                             onEdit={() => handleEdit(todo)}
                             onToggleExpand={() => setExpandedTodoIds(prev => ({ ...prev, [todo.id]: !(prev[todo.id] ?? hasSubTodos(todo)) }))}
                             expanded={expandedTodoIds[todo.id] ?? hasSubTodos(todo)}
                          onToggleSubTodo={(subtodoId) => handleToggleSubTodo(todo.id, subtodoId)}
                             dailyResetTime={userDoc?.settings?.dailyResetTime}
                           />
                         ))}
                         </AnimatePresence>
                       </div>
                    </section>
                  )}

                  {completedTodos.length > 0 && (
                    <section style={{ borderTop: "1px solid var(--border-default)", paddingTop: "16px", marginBottom: "32px" }}>
                      <button
                        type="button"
                        aria-expanded={showCompleted}
                        onClick={() => setShowCompleted(!showCompleted)}
                        className="todos-completed-toggle t-label"
                      >
                        <AnimatePresence mode="wait" initial={false}>
                          <motion.span
                            key={showCompleted ? "up" : "down"}
                            variants={ICON_BLUR_SWAP_VARIANTS}
                            initial="initial"
                            animate="animate"
                            exit="exit"
                            className="todos-completed-chevron"
                            aria-hidden="true"
                          >
                            {showCompleted ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                          </motion.span>
                        </AnimatePresence>
                        [ COMPLETED ({completedTodos.length}) ]
                        <span className="todos-completed-meta">AUTO-PURGES AFTER 50</span>
                      </button>

                      <AnimatePresence initial={false}>
                        {showCompleted && (
                          <motion.div
                            key="completed-list"
                            className="todos-completed-list"
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={SPRING_LAYOUT}
                          >
                            {completedTodos.map(todo => (
                              <button
                                key={todo.id}
                                type="button"
                                className="todos-completed-item"
                                onClick={() => handleReactivateCompleted(todo)}
                                title="Click to reactivate todo"
                              >
                                <LucideIcon name="RefreshCw" size={16} style={{ color: "var(--text-muted)", opacity: 0.7 }} />
                                <span className="t-body todos-completed-title">{todo.title}</span>
                                <span className="t-meta todos-completed-cta">[ REACTIVATE ]</span>
                              </button>
                            ))}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </section>
                  )}
                </div>
              </div>
          </>
        )}
      </div>

      <AnimatePresence>
        {isFormOpen && (
          <motion.div 
            className="habits-modal-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={() => {
              setIsFormOpen(false);
              setTodoToEdit(undefined);
            }}
          >
            <motion.div
              className="habits-modal-content"
              style={{ maxWidth: "680px", width: "100%", padding: 0, background: "transparent", border: "none", boxShadow: "none" }}
              {...modalMotionProps}
              onClick={(e) => e.stopPropagation()}
            >
              <TodoForm 
                key={todoToEdit?.id ?? "new"}
                groups={groups} 
                onClose={() => {
                  setIsFormOpen(false);
                  setTodoToEdit(undefined);
                }} 
                onSuccess={() => loadData(true)} 
                dailyResetTime={userDoc?.settings?.dailyResetTime}
                todoToEdit={todoToEdit}
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isGroupManagerOpen && (
          <motion.div 
            className="habits-modal-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={() => setIsGroupManagerOpen(false)}
          >
            <motion.div
              className="habits-modal-content"
              style={{ padding: "24px", background: "var(--bg-elevated)", borderRadius: "8px", maxWidth: "600px", width: "100%", maxHeight: "90vh", overflowY: "auto", border: "1px solid var(--border-subtle)" }}
              {...modalMotionProps}
              onClick={e => e.stopPropagation()}
            >
              <GroupManager onClose={() => setIsGroupManagerOpen(false)} />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
