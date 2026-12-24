import { OdometerNumber } from "../OdometerNumber/OdometerNumber";
import "./LevelBadge.css";

interface LevelBadgeProps {
  level: number;
  className?: string;
  lowGraphics?: boolean;
}

export function LevelBadge({ level, className = "", lowGraphics = false }: LevelBadgeProps) {
  const tier = Math.min(Math.max(level, 0), 10);
  const baseClass = `level-badge level-tier-${tier} ${lowGraphics ? "low-graphics" : ""} ${className}`;

  return (
    <div
      className={baseClass}
      role="img"
      aria-label={`Level ${level}, tier ${tier}`}
      title={`Level ${level}`}
    >
      <span className="level-badge__text" aria-hidden="true">
        Lv.<OdometerNumber value={level} instant={lowGraphics} />
      </span>
      {!lowGraphics && tier >= 6 && <div className="level-badge__shimmer" aria-hidden="true" />}
    </div>
  );
}
