import { useState, useEffect } from 'react';

export interface TimeLeftResult {
  percent: number;      // Waking Fuel (100% -> 0%)
  progress: number;     // Day Progress (0% -> 100%)
  minutesPassed: number;
  totalMinutes: number;
  phase: 'awake' | 'day-ended' | 'sleeping';
}

export function useTimeLeft(
  wakeUpTime: string = "07:00", 
  bedTime: string = "23:00"
): TimeLeftResult {
  const [data, setData] = useState<TimeLeftResult>({
    percent: 100,
    progress: 0,
    minutesPassed: 0,
    totalMinutes: 960,
    phase: 'awake'
  });

  useEffect(() => {
    const calculate = () => {
      const now = new Date();
      const currentMinutes = now.getHours() * 60 + now.getMinutes();

      const wakeVal = wakeUpTime || "07:00";
      const bedVal = bedTime || "23:00";

      const [wakeH, wakeM] = (wakeVal.includes(':') ? wakeVal : "07:00").split(':').map(Number);
      const wakeMinutes =
        (Number.isFinite(wakeH) ? wakeH : 7) * 60 + (Number.isFinite(wakeM) ? wakeM : 0);

      const [bedH, bedM] = (bedVal.includes(':') ? bedVal : "23:00").split(':').map(Number);
      const rawBedMinutes =
        (Number.isFinite(bedH) ? bedH : 23) * 60 + (Number.isFinite(bedM) ? bedM : 0);
      let bedMinutes = rawBedMinutes;

      // Night-Owl Logic: if bedTime is earlier than wakeUpTime, it falls on the next day.
      // When bedTime === wakeUpTime, treat explicitly as a 24-hour waking cycle (1440m).
      if (rawBedMinutes === wakeMinutes) {
        bedMinutes = wakeMinutes + 24 * 60;
      } else if (rawBedMinutes < wakeMinutes) {
        bedMinutes = rawBedMinutes + 24 * 60;
      }

      let totalAwakeMinutes = bedMinutes - wakeMinutes;
      if (!Number.isFinite(totalAwakeMinutes) || totalAwakeMinutes <= 0) {
        totalAwakeMinutes = 960; // Default to 16 hours awake fallback
      }
      
      // Calculate current position relative to the wake window
      let adjustedNow = currentMinutes;
      
      // If we are currently before the wake time BUT the window ends after midnight
      // (or within a 1-hour past-bedtime buffer crossing midnight, e.g. 23:01-00:00),
      // shift now forward by 24h only when still inside that post-midnight window.
      if (currentMinutes < wakeMinutes && bedMinutes + 60 > 1440) {
        const bedtimeMinutes = bedMinutes - 1440;
        if (currentMinutes < bedtimeMinutes + 60) {
          adjustedNow += 24 * 60;
        }
      }

      const elapsed = adjustedNow - wakeMinutes;

      let currentPhase: 'awake' | 'day-ended' | 'sleeping' = 'awake';
      
      if (elapsed < 0) {
        currentPhase = 'sleeping';
      } else if (elapsed >= totalAwakeMinutes) {
        currentPhase = 'day-ended';
      }

      // Progress: 0 to 100
      const progress = Math.min(100, Math.max(0, (elapsed / totalAwakeMinutes) * 100));
      
      // Fuel: 100 to 0 (Drainage)
      const percent = (currentPhase === 'sleeping' || currentPhase === 'day-ended') ? 0 : 100 - progress;

      setData({
        percent,
        progress,
        minutesPassed: elapsed,
        totalMinutes: totalAwakeMinutes,
        phase: currentPhase
      });
    };

    calculate();
    let interval: ReturnType<typeof setInterval> | null = null;
    const msUntilNextMinute = 60000 - (Date.now() % 60000);
    const alignTimeout = setTimeout(() => {
      calculate();
      interval = setInterval(calculate, 60000);
    }, msUntilNextMinute);
    return () => {
      clearTimeout(alignTimeout);
      if (interval) clearInterval(interval);
    };
  }, [wakeUpTime, bedTime]);

  return data;
}
