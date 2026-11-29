import { useState, useEffect } from "react";
import { getToday } from "../utils/dateUtils";

/**
 * Tracks W's current logical YYYY-MM-DD date using `dailyResetTime`
 * and updates immediately on window focus, visibility restore, or timer tick.
 */
export function useLogicalToday(dailyResetTime?: string, enabled: boolean = true): string {
  const [today, setToday] = useState(() => getToday(undefined, dailyResetTime));

  useEffect(() => {
    if (!enabled) return;

    const checkRollover = () => {
      const freshToday = getToday(undefined, dailyResetTime);
      setToday((prev) => {
        if (prev !== freshToday) {
          console.log(`[Dashboard Date Rollover] Rolled over from ${prev} to ${freshToday}`);
          return freshToday;
        }
        return prev;
      });
    };

    checkRollover();

    const interval = setInterval(checkRollover, 10000);
    const hasWindow = typeof window !== "undefined";
    const hasDocument = typeof document !== "undefined";

    const handleVisibilityChange = () => {
      if (hasDocument && document.visibilityState === "visible") {
        checkRollover();
      }
    };

    if (hasWindow) {
      window.addEventListener("focus", checkRollover);
    }
    if (hasDocument) {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      clearInterval(interval);
      if (hasWindow) {
        window.removeEventListener("focus", checkRollover);
      }
      if (hasDocument) {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [dailyResetTime, enabled]);

  return today;
}
