import { motion } from "framer-motion";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import "./ConsistencyScore.css";

interface Props {
  rate: number; // 0-100
  label?: string;
  size?: number;
}

export function ConsistencyScore({ rate, label = "CONSISTENCY", size = 120 }: Props) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(rate) ? rate : 0));
  const stroke = 6;
  const radius = (size - stroke) / 2;
  const circumference = radius * 2 * Math.PI;
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div
      className="consistency-score"
      style={{ width: size, height: size }}
      role="img"
      aria-label={`${label}: ${Math.round(clamped)}%`}
    >
      <svg width={size} height={size} aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--bg-overlay)"
          strokeWidth={stroke}
        />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={stroke}
          strokeDasharray={circumference}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          initial={{ strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: offset }}
          transition={{ duration: 0.75, ease: [0.16, 1, 0.3, 1] }}
        />
      </svg>
      <div className="consistency-text">
        <span className="t-display">
          <OdometerNumber value={Math.round(clamped)} suffix="%" />
        </span>
        <span className="t-meta text-muted">{label}</span>
      </div>
    </div>
  );
}
