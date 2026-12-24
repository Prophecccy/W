import { useState, useEffect } from "react";
import { db, doc, onSnapshot } from "../../../shared/config/firebase";
import { StrikeState, MAX_STRIKES } from "../types";
import { addStrike, resetStrikes } from "../services/strikeService";
import { useAuthContext } from "../../auth/context";

interface UseStrikesReturn {
  strikes: StrikeState;
  isLocked: boolean;
  strikeSystemEnabled: boolean;
  loading: boolean;
  addStrike: (
    habitId: string,
    habitTitle: string,
    reason?: "missed" | "manual" | "lockdown_violation" | "snoozed_high_stakes" | "limiter_exceeded"
  ) => Promise<void>;
  resolve: () => Promise<void>;
}

const DEFAULT_STATE: StrikeState = {
  current: 0,
  total: 0,
  lastStrikeDate: null,
  history: [],
};

export function useStrikes(): UseStrikesReturn {
  const { user } = useAuthContext();
  const [strikes, setStrikes] = useState<StrikeState>(DEFAULT_STATE);
  const [strikeSystemEnabled, setStrikeSystemEnabled] = useState(true);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) {
      setStrikes(DEFAULT_STATE);
      setStrikeSystemEnabled(true);
      setLoading(false);
      return;
    }

    setLoading(true);
    const unsub = onSnapshot(
      doc(db, "users", user.uid),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          setStrikes((data.strikes ?? DEFAULT_STATE) as StrikeState);
          setStrikeSystemEnabled(data.settings?.strikeSystemEnabled ?? true);
        } else {
          setStrikes(DEFAULT_STATE);
          setStrikeSystemEnabled(true);
        }
        setLoading(false);
      },
      (err) => {
        console.error("[useStrikes] Snapshot listener error:", err);
        setLoading(false);
      }
    );

    return unsub;
  }, [user]);

  const handleAddStrike = async (
    habitId: string,
    habitTitle: string,
    reason?: "missed" | "manual" | "lockdown_violation" | "snoozed_high_stakes" | "limiter_exceeded"
  ) => {
    await addStrike(habitId, habitTitle, reason || "missed");
    // State updates via onSnapshot listener automatically
  };

  const handleResolve = async () => {
    await resetStrikes();
    // State updates via onSnapshot listener automatically
  };

  const effectiveStrikes = strikeSystemEnabled ? strikes : { ...strikes, current: 0 };
  const isLocked = strikeSystemEnabled && strikes.current >= MAX_STRIKES;

  return {
    strikes: effectiveStrikes,
    isLocked,
    strikeSystemEnabled,
    loading,
    addStrike: handleAddStrike,
    resolve: handleResolve,
  };
}
