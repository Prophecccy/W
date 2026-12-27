import { useEffect, useRef } from "react";
import { useAuthContext } from "../../features/auth/context";
import { getUserDoc } from "../../features/auth/services/userService";
import { sendNotification } from "../services/notificationService";
import { getToday } from "../utils/dateUtils";
import { isHabitScheduledToday, isHabitResting } from "../../features/habits/utils/scheduleEngine";
import { getHabits } from "../../features/habits/services/habitService";
import { db, doc, getDoc } from "../config/firebase";
import { getDaySchedule, getTimetableSettings } from "../../features/timetable/services/timetableService";
import { DayOfWeek } from "../../features/timetable/types";
import { formatMinutes } from "../../features/timetable/utils/timetableUtils";
import type { HabitLog } from "../../features/habits/types";

function parseTimeOrDefault(value: string | undefined, fallbackH: number, fallbackM: number): [number, number] {
  if (typeof value !== "string") return [fallbackH, fallbackM];
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return [fallbackH, fallbackM];
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return [fallbackH, fallbackM];
  }
  return [h, m];
}

async function safeSendNotification(title: string, body: string): Promise<void> {
  try {
    await sendNotification(title, body);
  } catch (err) {
    console.warn("Notification dispatch failed:", err);
  }
}

export function useNotifications() {
  const { user } = useAuthContext();
  const lastNudgeKey = useRef<string | null>(null);
  const lastSummaryKey = useRef<string | null>(null);
  const lastTimetableMinuteKey = useRef<string | null>(null);

  useEffect(() => {
    if (!user) return;
    const uid = user.uid;
    let cancelled = false;
    let inFlight = false;

    const tick = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        let userDoc;
        try {
          userDoc = await getUserDoc(uid);
        } catch (err) {
          console.error("Failed to fetch user doc for notifications:", err);
          return;
        }
        if (cancelled || !userDoc) return;

        const settings = userDoc.settings;
        if (!settings || !settings.notifications) return;

        const now = new Date();
        const currentHour = now.getHours();
        const currentMinute = now.getMinutes();
        const nowTotalMinutes = currentHour * 60 + currentMinute;
        const today = getToday(undefined, settings.dailyResetTime);

        // 0. Timetable Block Transition Notifications
        const ttKey = `${uid}:${today}:${nowTotalMinutes}`;
        if (lastTimetableMinuteKey.current !== ttKey) {
          try {
            const ttSettings = await getTimetableSettings();
            if (cancelled) return;
            if (ttSettings.notificationsEnabled) {
              const blocks = await getDaySchedule(now.getDay() as DayOfWeek);
              if (cancelled) return;
              let ended = blocks.find((b) => b.endMin === nowTotalMinutes);
              if (!ended && nowTotalMinutes === 0) {
                const prevDay = ((now.getDay() + 6) % 7) as DayOfWeek;
                const prevBlocks = await getDaySchedule(prevDay);
                if (cancelled) return;
                ended = prevBlocks.find((b) => b.endMin === 1440);
              }
              const started = blocks.find((b) => b.startMin === nowTotalMinutes);

              if (ended && started) {
                await safeSendNotification(
                  `[ TIMETABLE // ${formatMinutes(nowTotalMinutes)} ]`,
                  `"${ended.title}" ended — Time for "${started.title}" (${formatMinutes(started.startMin)}–${formatMinutes(started.endMin)}).`
                );
              } else if (started) {
                await safeSendNotification(
                  `[ TIMETABLE // ${formatMinutes(nowTotalMinutes)} ]`,
                  `Starting "${started.title}" (${formatMinutes(started.startMin)}–${formatMinutes(started.endMin)}).`
                );
              } else if (ended) {
                await safeSendNotification(
                  `[ TIMETABLE // ${formatMinutes(nowTotalMinutes)} ]`,
                  `"${ended.title}" ended at ${formatMinutes(ended.endMin)}.`
                );
              }
            }
            // Mark minute processed only after fetch succeeded
            if (!cancelled) {
              lastTimetableMinuteKey.current = ttKey;
            }
          } catch (err) {
            console.error("Failed to evaluate timetable notifications:", err);
          }
        }

        if (cancelled) return;

        // 1. Evening Nudge
        // Trigger 2 hours before configured Bedtime (circadian sleep schedule)
        const nudgeKey = `${uid}:${today}`;
        if (settings.eveningNudge && lastNudgeKey.current !== nudgeKey) {
          const [bedH, bedM] = parseTimeOrDefault(settings.bedTime, 23, 0);
          let targetH = bedH - 2;
          if (targetH < 0) targetH += 24;
          const targetM = bedM;

          if (currentHour === targetH && currentMinute === targetM) {
            try {
              const [habits, todayLogSnap] = await Promise.all([
                getHabits(),
                getDoc(doc(db, "users", uid, "logs", today)),
              ]);
              if (cancelled) return;
              const todayLog = todayLogSnap.exists() ? (todayLogSnap.data() as HabitLog) : null;

              const weeklyResetDay = settings.weeklyResetDay ?? 1;
              const incompleteHabits = habits.filter((h) => {
                if (h.type === "limiter") return false; // Limiters are caps, not actionable checklist items
                if (isHabitResting(h, settings.dailyResetTime)) return false;
                if (!isHabitScheduledToday(h, today, weeklyResetDay)) return false;

                const entry = todayLog?.habits?.[h.id];
                const isDoneToday =
                  !!entry?.completed ||
                  (entry?.completions?.length ?? 0) > 0 ||
                  (entry?.value ?? 0) > 0;

                return !isDoneToday;
              });

              // Only notify if incomplete scheduled habits remain
              if (incompleteHabits.length > 0) {
                const countText =
                  incompleteHabits.length === 1
                    ? "1 remaining habit"
                    : `${incompleteHabits.length} remaining habits`;
                await safeSendNotification(
                  "🌙 Evening Nudge",
                  `Don't forget to complete your ${countText} before bed!`
                );
              }
              if (!cancelled) {
                lastNudgeKey.current = nudgeKey;
              }
            } catch (err) {
              console.error("Failed to evaluate evening nudge habits:", err);
            }
          }
        }

        if (cancelled) return;

        // 2. Weekly Summary
        // Triggers briefly after the weekly reset day begins, e.g., 9:00 AM on the reset day
        const summaryKey = `${uid}:${today}`;
        if (settings.weeklySummary && lastSummaryKey.current !== summaryKey) {
          const todayDay = now.getDay(); // 0 is Sunday

          if (todayDay === (settings.weeklyResetDay ?? 1) && currentHour === 9 && currentMinute < 5) {
            await safeSendNotification(
              "📊 Weekly Summary",
              "Your weekly report is ready. Open the Analytics tab to review your performance!"
            );
            if (!cancelled) {
              lastSummaryKey.current = summaryKey;
            }
          }
        }
      } finally {
        inFlight = false;
      }
    };

    // Poll every 15s to prevent skipping a minute boundary under timer drift/throttling
    const interval = setInterval(tick, 15_000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [user]);
}

