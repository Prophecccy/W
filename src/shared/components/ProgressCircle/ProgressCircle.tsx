import { CheckmarkDraw } from "../CheckmarkDraw/CheckmarkDraw";
import { OdometerNumber } from "../OdometerNumber/OdometerNumber";
import "./ProgressCircle.css";

interface ProgressCircleProps {
  completedCount: number;
  totalScheduled: number;
  tiny?: boolean;
  size?: number;
}

export function ProgressCircle({
  completedCount,
  totalScheduled,
  tiny = false,
  size,
}: ProgressCircleProps) {
  const rawProgress = totalScheduled > 0 ? completedCount / totalScheduled : 0;
  const progress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(1, rawProgress)) : 0;
  const pct = Math.round(progress * 100);
  const isComplete = pct >= 100;

  if (tiny) {
    const defaultSize = size || 32;
    const radius = 12;
    const circumference = 2 * Math.PI * radius;
    const dashOffset = circumference * (1 - progress);

    return (
      <div
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${pct}% complete`}
        className={`progress-circle progress-circle--tiny${isComplete ? " progress-circle--complete" : ""}`}
        style={{ width: defaultSize, height: defaultSize }}
      >
        <svg className="progress-circle__svg" width="100%" height="100%" viewBox="0 0 32 32" aria-hidden="true">
          <circle
            cx="16"
            cy="16"
            r={radius}
            fill="none"
            stroke="rgba(255, 255, 255, 0.12)"
            strokeWidth="3"
          />
          <circle
            cx="16"
            cy="16"
            r={radius}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className="progress-circle__progress-track"
          />
        </svg>
        {isComplete && (
          <span className="progress-circle__check" aria-hidden="true">
            <CheckmarkDraw size={Math.max(10, Math.round(defaultSize * 0.42))} strokeWidth={2.8} color="var(--accent)" />
          </span>
        )}
      </div>
    );
  }

  const defaultSize = size || 52;
  const radius = 22;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progress);
  const isCompact = defaultSize < 40;

  return (
    <div
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`${pct}% complete`}
      className={`progress-circle${isComplete ? " progress-circle--complete" : ""}`}
      style={{ width: defaultSize, height: defaultSize }}
    >
      <svg className="progress-circle__svg" width="100%" height="100%" viewBox="0 0 52 52" aria-hidden="true">
        <circle
          cx="26"
          cy="26"
          r={radius}
          fill="none"
          stroke="rgba(255, 255, 255, 0.1)"
          strokeWidth="4"
        />
        <circle
          cx="26"
          cy="26"
          r={radius}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="progress-circle__progress-track"
        />
      </svg>
      <div className="progress-circle__center-text">
        {isComplete ? (
          <CheckmarkDraw
            size={isCompact ? 14 : 20}
            strokeWidth={2.6}
            pulse={!isCompact}
            color="var(--accent)"
          />
        ) : (
          <OdometerNumber value={pct} suffix="%" />
        )}
      </div>
    </div>
  );
}
