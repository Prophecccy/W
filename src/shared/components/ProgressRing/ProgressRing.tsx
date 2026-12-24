import type { CSSProperties } from "react";
import "./ProgressRing.css";

interface ProgressRingProps {
  radius: number;
  stroke: number;
  progress: number; // 0 to 100
  color?: string;
  className?: string;
}

export function ProgressRing({
  radius,
  stroke,
  progress,
  color,
  className = "",
}: ProgressRingProps) {
  const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : 0;
  const pct = Math.round(clamped);
  const normalizedRadius = Math.max(0, radius - stroke * 2);
  const circumference = normalizedRadius * 2 * Math.PI;
  const strokeDashoffset = circumference - (clamped / 100) * circumference;

  return (
    <svg
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`${pct}% progress`}
      height={radius * 2}
      width={radius * 2}
      className={`progress-ring${pct >= 100 ? " progress-ring--complete" : ""} ${className}`}
      style={{ "--stroke-color": color } as CSSProperties}
    >
      <circle
        className="progress-ring__circle-bg"
        stroke="var(--border-default)"
        strokeWidth={stroke}
        fill="transparent"
        r={normalizedRadius}
        cx={radius}
        cy={radius}
      />
      <circle
        className="progress-ring__circle-fg"
        stroke="var(--stroke-color, var(--accent))"
        strokeWidth={stroke}
        strokeDasharray={`${circumference} ${circumference}`}
        style={{ strokeDashoffset }}
        fill="transparent"
        r={normalizedRadius}
        cx={radius}
        cy={radius}
      />
    </svg>
  );
}
