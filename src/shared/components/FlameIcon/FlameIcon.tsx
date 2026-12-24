import "./FlameIcon.css";

interface FlameIconProps {
  streak: number;
  width?: number;
  height?: number;
  className?: string;
  lowGraphics?: boolean;
}

const TIER_LABELS: Record<number, string> = {
  1: "spark",
  2: "ember",
  3: "blaze",
  4: "surge",
  5: "gold",
  6: "inferno",
  7: "apex",
};

export function FlameIcon({
  streak,
  width = 14,
  height = 14,
  className = "",
  lowGraphics = false,
}: FlameIconProps) {
  let tier = 1;
  if (streak >= 365) tier = 7;
  else if (streak >= 200) tier = 6;
  else if (streak >= 100) tier = 5;
  else if (streak >= 60) tier = 4;
  else if (streak >= 30) tier = 3;
  else if (streak >= 7) tier = 2;

  const baseClass = `flame-icon flame-tier-${tier} ${lowGraphics ? "low-graphics" : ""} ${className}`;
  const label = `Streak flame: ${streak} ${streak === 1 ? "day" : "days"}, tier ${tier} (${TIER_LABELS[tier]})`;

  return (
    <div
      className={baseClass}
      style={{ width, height }}
      role="img"
      aria-label={label}
      title={label}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="flame-svg-outer"
        aria-hidden="true"
      >
        <path
          d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"
          fill="currentColor"
        />
        {tier >= 3 && !lowGraphics && (
          <path
            className="flame-svg-inner"
            d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"
            transform="translate(6, 6) scale(0.5)"
            fill="#FFF"
          />
        )}
      </svg>
      {!lowGraphics && tier >= 4 && (
        <div className="flame-particles" aria-hidden="true">
          <div className="particle p1" />
          <div className="particle p2" />
          <div className="particle p3" />
        </div>
      )}
    </div>
  );
}
