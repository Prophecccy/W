import { useState, useEffect, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { getHistory, undoAction, purgeOldEntries } from "../../services/undoService";
import { UndoAction } from "../../services/undoTypes";
import { getToday } from "../../../../shared/utils/dateUtils";
import { useUserStore } from "../../../../shared/stores/userStore";
import { useToast } from "../../../../shared/components/Toast/Toast";
import { useAuthContext } from "../../../auth/context";
import { SkeletonCard } from "../../../../shared/components/Skeleton/Skeleton";
import { EmptyState } from "../../../../shared/components/EmptyState/EmptyState";
import { ProgressActionButton } from "../../../../shared/components/ProgressActionButton/ProgressActionButton";
import { SwipeActionRow } from "../../../../mobile/components/SwipeActionRow/SwipeActionRow";
import { DELETE_COLLAPSE_VARIANTS } from "../../../../shared/constants/motion";
import {
  CheckCircle,
  XCircle,
  PlusCircle,
  Trash2,
  AlertTriangle,
  RotateCcw,
  History,
  Lock,
} from "lucide-react";
import "./UndoHistory.css";

const ICON_MAP: Record<string, ReactNode> = {
  habit_complete: <CheckCircle size={14} strokeWidth={1.5} color="var(--accent)" />,
  habit_uncomplete: <XCircle size={14} strokeWidth={1.5} color="var(--text-muted)" />,
  todo_create: <PlusCircle size={14} strokeWidth={1.5} color="var(--accent)" />,
  todo_delete: <Trash2 size={14} strokeWidth={1.5} color="var(--strike-red)" />,
  todo_complete: <CheckCircle size={14} strokeWidth={1.5} color="var(--accent)" />,
  todo_subtodo_toggle: <CheckCircle size={14} strokeWidth={1.5} color="var(--accent)" />,
  strike_added: <AlertTriangle size={14} strokeWidth={1.5} color="var(--strike-red)" />,
};

// Non-undoable action types
const NON_UNDOABLE = new Set(["strike_added"]);

export function UndoHistory() {
  const { showToast } = useToast();
  const { user } = useAuthContext();
  const { userDoc } = useUserStore();
  const todayStr = getToday(undefined, userDoc?.settings?.dailyResetTime);
  const [actions, setActions] = useState<UndoAction[]>([]);
  const [loading, setLoading] = useState(true);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      loadHistory();
      // Purge old entries on mount
      purgeOldEntries().catch(() => {});
    }
  }, [user]);

  async function loadHistory() {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await getHistory(7);
      setActions(data);
    } catch (err) {
      console.error("Failed to load undo history:", err);
      setLoadError("Could not load recent actions. Reopen Settings or check local storage.");
    } finally {
      setLoading(false);
    }
  }

  async function handleUndo(actionId: string) {
    setUndoing(actionId);
    try {
      await undoAction(actionId);
      showToast("[ ACTION UNDONE ]");
      setActions((prev) => prev.filter((a) => a.id !== actionId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      showToast(`[ UNDO FAILED: ${msg.toUpperCase()} — REFRESH HISTORY & RETRY ]`);
    } finally {
      setUndoing(null);
    }
  }

  // Group actions by day
  const grouped = groupByDay(actions);

  return (
    <div className="settings-section" id="settings-undo">
      <h2 className="settings-section__header t-label">[ UNDO HISTORY ]</h2>

      <div className="settings-section__content">
        {loading ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <SkeletonCard rows={2} height={74} />
            <SkeletonCard rows={2} height={74} />
          </div>
        ) : loadError ? (
          <div role="alert" className="undo-error t-meta prose-measure">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{loadError}</span>
            <button type="button" className="settings-btn" onClick={loadHistory}>
              [ RETRY ]
            </button>
          </div>
        ) : actions.length === 0 ? (
          <EmptyState
            icon={<History size={22} strokeWidth={1.2} />}
            title="NO RECENT ACTIONS"
            description="Completed habits, new or deleted todos, and sub-todo toggles stay undoable here for 7 days. Older entries purge automatically."
          />
        ) : (
          <div className="undo-timeline scroll-fade-y">
            {Object.entries(grouped).map(([dayLabel, dayActions]) => (
              <div key={dayLabel} className="undo-day">
                <div className="undo-day__header t-label">{dayLabel}</div>
                <div className="undo-day__entries">
                  <AnimatePresence mode="popLayout" initial={false}>
                    {dayActions.map((action) => {
                      const isLockedStrike = NON_UNDOABLE.has(action.type);
                      const actionDate =
                        typeof action.reverseData?.date === "string"
                          ? action.reverseData.date
                          : undefined;
                      const isPastHabitAction =
                        (action.type === "habit_complete" || action.type === "habit_uncomplete") &&
                        Boolean(actionDate && actionDate !== todayStr);
                      const isNonUndoable = isLockedStrike || isPastHabitAction;
                      const rowContent = (
                        <div className="undo-entry">
                          <div className="undo-entry__icon">
                            {ICON_MAP[action.type] || <History size={14} />}
                          </div>
                          <div className="undo-entry__content">
                            <span className="t-body">{action.description}</span>
                            <span className="t-meta">{formatTime(action.timestamp)}</span>
                          </div>
                          {isNonUndoable ? (
                            <span
                              className="undo-entry__locked t-meta"
                              title={
                                isPastHabitAction
                                  ? `Completed on ${actionDate}; past-day habit completions cannot be undone safely here.`
                                  : "Strikes are enforced by Discipline rules and cannot be undone here. Resolve them via Discipline or Freeze Protocol."
                              }
                            >
                              <Lock size={10} aria-hidden="true" />
                              <span>{isPastHabitAction ? "PAST DAY" : "LOCKED"}</span>
                            </span>
                          ) : (
                            <ProgressActionButton
                              className="undo-entry__btn t-label"
                              state={undoing === action.id ? "busy" : "idle"}
                              busyLabel="UNDOING"
                              onClick={() => handleUndo(action.id)}
                              disabled={undoing === action.id}
                            >
                              <RotateCcw size={10} strokeWidth={2} />
                              <span>[ UNDO ]</span>
                            </ProgressActionButton>
                          )}
                        </div>
                      );

                      return (
                        <motion.div
                          key={action.id}
                          layout
                          variants={DELETE_COLLAPSE_VARIANTS}
                          initial="initial"
                          animate="animate"
                          exit="exit"
                        >
                          {isNonUndoable ? (
                            rowContent
                          ) : (
                            <SwipeActionRow
                              disabled={undoing === action.id}
                              leftAction={{
                                label: "UNDO",
                                icon: <RotateCcw size={14} />,
                                tone: "accent",
                                onTrigger: () => handleUndo(action.id),
                              }}
                            >
                              {rowContent}
                            </SwipeActionRow>
                          )}
                        </motion.div>
                      );
                    })}
                  </AnimatePresence>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────────

function groupByDay(actions: UndoAction[]): Record<string, UndoAction[]> {
  const groups: Record<string, UndoAction[]> = {};
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  const todayStr = today.toDateString();
  const yesterdayStr = yesterday.toDateString();

  for (const action of actions) {
    const actionDate = new Date(action.timestamp);
    const actionDateStr = actionDate.toDateString();

    let label: string;
    if (actionDateStr === todayStr) {
      label = "[ TODAY ]";
    } else if (actionDateStr === yesterdayStr) {
      label = "[ YESTERDAY ]";
    } else {
      const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
      label = `[ ${months[actionDate.getMonth()]} ${actionDate.getDate()} ]`;
    }

    if (!groups[label]) groups[label] = [];
    groups[label].push(action);
  }

  return groups;
}

function formatTime(timestamp: number): string {
  const d = new Date(timestamp);
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 || 12;
  return `${h12}:${m} ${ampm}`;
}
