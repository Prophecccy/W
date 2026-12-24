import { OdometerNumber } from "../../../../shared/components/OdometerNumber/OdometerNumber";
import "./StatsDeck.css";

interface StatsDeckProps {
  completedCount: number;
  totalScheduled: number;
  strikeCount: number;
  strikeSystemEnabled?: boolean;
  globalStreak: number;
  weeklyCompletions: number;
}

export function StatsDeck({
  completedCount,
  totalScheduled,
  strikeCount,
  strikeSystemEnabled = true,
  globalStreak,
  weeklyCompletions,
}: StatsDeckProps) {
  const progress = totalScheduled > 0 ? completedCount / totalScheduled : 0;
  const progressPercentage = Math.round(progress * 100);
  const isComplete = totalScheduled > 0 && progressPercentage >= 100;

  return (
    <div className={`stats-deck ${isComplete ? "stats-deck--complete" : ""}`}>
      {/* Horizontal Stats Row */}
      <div className="stats-deck__stats-row">
        <div
          className="stats-deck__stat-cell"
          title="Habits completed so far in today's active cycle"
        >
          <span className="stats-deck__stat-label">COMPLETED</span>
          <span className="stats-deck__stat-value t-data">
            <OdometerNumber value={completedCount} />
          </span>
        </div>

        <div className="stats-deck__stat-divider" />

        <div
          className="stats-deck__stat-cell"
          title="Total habits scheduled for today"
        >
          <span className="stats-deck__stat-label">TOTAL</span>
          <span className="stats-deck__stat-value t-data">
            <OdometerNumber value={totalScheduled} />
          </span>
        </div>

        <div className="stats-deck__stat-divider" />

        <div
          className="stats-deck__stat-cell"
          title="Today's completion percentage"
        >
          <span className="stats-deck__stat-label">PROGRESS</span>
          <span className={`stats-deck__stat-value t-data ${isComplete ? "stats-deck__stat-value--pulse" : ""}`}>
            <OdometerNumber value={progressPercentage} suffix="%" />
          </span>
        </div>
      </div>

      {/* Footer showing Streak, Weekly and Strikes */}
      <div className="stats-deck__footer">
        <span className="stats-deck__status" title="Consecutive days meeting your daily habit schedule">
          STREAK <OdometerNumber value={globalStreak} suffix="D" />
        </span>
        <div className="stats-deck__divider">|</div>
        <span className="stats-deck__status" title="Total habit completions logged this week">
          WEEKLY <OdometerNumber value={weeklyCompletions} />
        </span>
        {strikeSystemEnabled && (
          <>
            <div className="stats-deck__divider">|</div>
            <span
              className={`stats-deck__strikes ${strikeCount > 0 ? "stats-deck__strikes--active" : ""}`}
              title="Missed habits or exceeded limiters accrue strikes; 5/5 triggers lockout"
            >
              <OdometerNumber value={strikeCount} suffix=" STRIKES" />
            </span>
          </>
        )}
      </div>
    </div>
  );
}
