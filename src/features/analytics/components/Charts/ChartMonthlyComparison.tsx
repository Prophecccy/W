import { useId, useState } from "react";
import { motion } from "framer-motion";
import { TrendingUp } from "lucide-react";
import { MonthlySummary } from "../../types";
import { EmptyState } from "../../../../shared/components/EmptyState/EmptyState";
import "./ChartMonthlyComparison.css";

interface Props {
  currentMonth: MonthlySummary | null;
  height?: number;
}

function formatShortDate(iso: string): string {
  const dt = new Date(iso + "T00:00:00");
  if (isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function ChartMonthlyComparison({ currentMonth, height = 180 }: Props) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const rawGradientId = useId();
  const gradientId = `monthlyTrendFill-${rawGradientId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  if (!currentMonth || currentMonth.days.length === 0) {
    return (
      <EmptyState
        icon={<TrendingUp size={22} />}
        title="No 30-day trend yet"
        description="Log a few days of habit activity to visualize your rolling completion curve."
        className="chart-monthly-empty"
      />
    );
  }

  const days = currentMonth.days;
  const vbW = 100;
  const vbH = 100;

  const coords = days.map((day, i) => {
    const xPct = days.length === 1 ? 50 : (i / (days.length - 1)) * 100;
    const rawRate = Number.isFinite(day.completionRate) ? day.completionRate : 0;
    const clampedRate = Math.max(0, Math.min(100, rawRate));
    const yPct = 100 - clampedRate;
    return { xPct, yPct, day };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"} ${((c.xPct / 100) * vbW).toFixed(2)},${((c.yPct / 100) * vbH).toFixed(2)}`)
    .join(" ");

  const areaPath =
    coords.length > 0
      ? `${linePath} L ${((coords[coords.length - 1].xPct / 100) * vbW).toFixed(2)},${vbH} L ${((coords[0].xPct / 100) * vbW).toFixed(2)},${vbH} Z`
      : "";

  const active = activeIdx !== null ? coords[activeIdx] : null;
  const midIdx = Math.floor((days.length - 1) / 2);

  return (
    <div
      className="chart-monthly"
      style={{ height: `${height}px` }}
      onMouseLeave={() => setActiveIdx(null)}
    >
      {active && (
        <div className="chart-monthly__tooltip t-meta" role="status" aria-live="polite">
          <span>{formatShortDate(active.day.date)}</span>
          <span className="chart-monthly__tooltip-rate">{active.day.completionRate}%</span>
          <span className="chart-monthly__tooltip-count">
            ({active.day.totalCompleted}/{active.day.totalScheduled})
          </span>
        </div>
      )}

      {/* Y-axis crisp HTML labels (never distorted by SVG aspect ratio) */}
      <div className="chart-monthly__y-axis" aria-hidden="true">
        <span className="axis-label">100%</span>
        <span className="axis-label">50%</span>
        <span className="axis-label">0%</span>
      </div>

      {/* Plot container: stretched SVG only draws line/area/grid; dots & hit targets are HTML */}
      <div className="chart-monthly__plot">
        <svg
          viewBox={`0 0 ${vbW} ${vbH}`}
          preserveAspectRatio="none"
          className="monthly-svg"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.24" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          <line x1={0} y1={0} x2={vbW} y2={0} className="grid-line" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          <line x1={0} y1={50} x2={vbW} y2={50} className="grid-line" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          <line x1={0} y1={100} x2={vbW} y2={100} className="grid-line" vectorEffect="non-scaling-stroke" />

          {areaPath && <path d={areaPath} fill={`url(#${gradientId})`} />}

          <motion.path
            d={linePath}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
          />
        </svg>

        {/* Crisp undistorted HTML guide line + active marker */}
        {active && (
          <>
            <div
              className="chart-monthly__guide"
              style={{ left: `${active.xPct}%` }}
              aria-hidden="true"
            />
            <div
              className="chart-monthly__dot"
              style={{ left: `${active.xPct}%`, top: `${active.yPct}%` }}
              aria-hidden="true"
            />
          </>
        )}

        {/* Touch, hover, and keyboard hit targets */}
        <div className="chart-monthly__hits">
          {coords.map((c, i) => (
            <button
              key={c.day.date}
              type="button"
              className="chart-monthly__hit"
              aria-label={`${formatShortDate(c.day.date)}: ${c.day.completionRate}% (${c.day.totalCompleted}/${c.day.totalScheduled})`}
              aria-pressed={activeIdx === i}
              onMouseEnter={() => setActiveIdx(i)}
              onFocus={() => setActiveIdx(i)}
              onClick={(e) => {
                e.stopPropagation();
                setActiveIdx((prev) => (prev === i ? null : i));
              }}
            />
          ))}
        </div>
      </div>

      {/* X-axis crisp HTML date labels */}
      <div className="chart-monthly__x-axis" aria-hidden="true">
        <span className="axis-label">{formatShortDate(days[0].date)}</span>
        {days.length > 4 && (
          <span className="axis-label">{formatShortDate(days[midIdx].date)}</span>
        )}
        <span className="axis-label">{formatShortDate(days[days.length - 1].date)}</span>
      </div>
    </div>
  );
}
