import { useState, useEffect, useCallback, useRef } from "react";
import { db, collection, query, where, onSnapshot } from "../../../shared/config/firebase";
import { Todo } from "../../todos/types";
import { useAuthContext } from "../../auth/context";
import { loadPositions, savePositionLocal, removePositionLocal } from "../services/positionStore";
import { getToday } from "../../../shared/utils/dateUtils";

interface StickyNotesReturn {
  todos: Todo[];
  positions: Record<string, { x: number; y: number }>;
  loading: boolean;
  /**
   * Call this BEFORE writing a drag position to Firestore.
   * Suppresses onSnapshot position overwrites for this note ID
   * until the debounced Firestore write has had time to propagate.
   */
  suppressSnapshot: (todoId: string) => void;
}

/**
 * Real-time listener on active todos that have stickyPosition defined.
 * On mount: loads local position cache first (instant render),
 * then overwrites with Firestore data as it arrives.
 *
 * DRAG SUPPRESSION:
 * When a note is dragged, Firestore still has the OLD position until
 * the debounced write completes (~1s). Without suppression, the
 * onSnapshot callback would immediately overwrite the local position
 * with the stale DB value, causing the note to "jerk back".
 *
 * suppressSnapshot(todoId) blocks Firestore position overwrites for
 * that specific note for 3 seconds — enough time for the debounced
 * write (1s) to commit + propagate back via onSnapshot.
 */
export function useStickyNotes(): StickyNotesReturn {
  const { user } = useAuthContext();
  const [todos, setTodos] = useState<Todo[]>([]);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [loading, setLoading] = useState(true);
  const [todayStr, setTodayStr] = useState(() => {
    const dailyResetTime = typeof localStorage !== "undefined" ? localStorage.getItem("w_daily_reset_time") || undefined : undefined;
    return getToday(undefined, dailyResetTime);
  });

  // IDs currently suppressed from Firestore position overwrites
  const suppressedIdsRef = useRef<Set<string>>(new Set());
  const suppressTimersRef = useRef<Map<string, number>>(new Map());
  const positionsRef = useRef<Record<string, { x: number; y: number }>>({});

  useEffect(() => {
    positionsRef.current = positions;
  }, [positions]);

  // Periodically check for daily reset rollover so expired disappeared notes vanish promptly
  useEffect(() => {
    const checkRollover = () => {
      const dailyResetTime = typeof localStorage !== "undefined" ? localStorage.getItem("w_daily_reset_time") || undefined : undefined;
      const freshToday = getToday(undefined, dailyResetTime);
      setTodayStr((prev) => (prev !== freshToday ? freshToday : prev));
    };
    checkRollover();
    const interval = setInterval(checkRollover, 30_000);
    return () => clearInterval(interval);
  }, []);

  const suppressSnapshot = useCallback((todoId: string) => {
    // Clear any existing timer for this ID
    const existing = suppressTimersRef.current.get(todoId);
    if (existing) clearTimeout(existing);

    // Mark as suppressed
    suppressedIdsRef.current.add(todoId);

    // Auto-clear after 3 seconds (debounce write is 1s + network latency)
    const timer = window.setTimeout(() => {
      suppressedIdsRef.current.delete(todoId);
      suppressTimersRef.current.delete(todoId);
    }, 3000);
    suppressTimersRef.current.set(todoId, timer);
  }, []);

  useEffect(() => {
    console.log("[useStickyNotes] mount/user change. user:", user ? user.uid : "null");
    if (!user) {
      setTodos([]);
      setPositions({});
      setLoading(false);
      return;
    }

    // 1. Load local cache first (instant)
    const initialCachedPositions = loadPositions();
    console.log("[useStickyNotes] loaded cachedPositions:", initialCachedPositions);
    setPositions(initialCachedPositions);

    // 2. Real-time Firestore listener
    const todosRef = collection(db, "users", user.uid, "todos");
    const q = query(todosRef, where("status", "==", "active"));
    console.log("[useStickyNotes] subscribing to onSnapshot for query...");

    const unsub = onSnapshot(
      q,
      (snapshot) => {
        console.log("[useStickyNotes] onSnapshot callback fired, docs size:", snapshot.size);
        // Always read local cache fresh so drags/unpins since mount are respected
        const freshCachedPositions = loadPositions();
        const activeTodos: Todo[] = [];
        const resolvedPositions: Record<string, { x: number; y: number }> = {};
        const retainedPositionIds = new Set<string>();

        snapshot.docs.forEach((doc: any) => {
          const todo = { id: doc.id, ...doc.data() } as Todo;
          const isSuppressed = suppressedIdsRef.current.has(todo.id);
          const localPos = freshCachedPositions[todo.id];

          // Hide todo if it has expired and is configured to disappear
          const isExpiredAndDisappeared =
            todo.postDeadlineAction === "disappear" && todo.deadline && todo.deadline < todayStr;
          // Hide future-scheduled reminders/todos from desktop until their start date arrives
          const isFuture = Boolean(todo.future && todo.future > todayStr);

          if (!isExpiredAndDisappeared && todo.stickyPosition) {
            retainedPositionIds.add(todo.id);
            if (isFuture) {
              return;
            }
            // While drag suppression is active, keep the in-memory/local position instead of stale DB coords
            const finalPos =
              (isSuppressed ? positionsRef.current[todo.id] : undefined) ||
              localPos ||
              todo.stickyPosition ||
              { x: 100, y: 100 };

            activeTodos.push({
              ...todo,
              stickyPosition: finalPos,
            });

            // If note is new to local cache (and not suppressed), record initial position
            if (!localPos && !isSuppressed) {
              savePositionLocal(todo.id, finalPos);
            }
            resolvedPositions[todo.id] = finalPos;
          }
        });

        // Prune completed/deleted/unpinned positions from both local caches (preserve future scheduled notes)
        try {
          Object.keys(freshCachedPositions).forEach((id) => {
            if (!retainedPositionIds.has(id)) {
              removePositionLocal(id);
            }
          });
        } catch (e) {
          console.error("Failed to prune cached sticky positions:", e);
        }

        setTodos(activeTodos);

        // Merge: respect suppressedIdsRef during active drags so notes never snap back
        setPositions((prev) => {
          const cleaned: Record<string, { x: number; y: number }> = {};
          activeTodos.forEach((t) => {
            if (suppressedIdsRef.current.has(t.id) && prev[t.id]) {
              cleaned[t.id] = prev[t.id];
            } else if (resolvedPositions[t.id]) {
              cleaned[t.id] = resolvedPositions[t.id];
            } else if (prev[t.id]) {
              cleaned[t.id] = prev[t.id];
            }
          });
          return cleaned;
        });

        setLoading(false);
      },
      (err) => {
        console.error("[useStickyNotes] onSnapshot error:", err);
        setLoading(false);
      }
    );

    return () => {
      unsub();
      // Clean up all suppression timers and tracking refs
      suppressTimersRef.current.forEach((timer) => clearTimeout(timer));
      suppressTimersRef.current.clear();
      suppressedIdsRef.current.clear();
    };
  }, [user, todayStr]);

  return { todos, positions, loading, suppressSnapshot };
}
