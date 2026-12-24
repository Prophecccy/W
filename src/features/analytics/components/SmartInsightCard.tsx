import type { CSSProperties, ElementType } from "react";
import * as LucideIcons from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { InsightCard } from "../types";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { SPRING_TACTILE } from "../../../shared/constants/motion";
import "./SmartInsightCard.css";

interface Props {
  insight: InsightCard;
  loading?: boolean;
  onClick?: () => void;
}

const NUMERIC_KPI_RE = /^(-?\d+(?:\.\d+)?)(%?)$/;

export function SmartInsightCard({ insight, loading = false, onClick }: Props) {
  const isSkeleton = loading || (!insight.title && !insight.value);
  const iconLookup = LucideIcons as unknown as Record<string, ElementType | undefined>;
  const Icon = iconLookup[insight.icon] ?? LucideIcons.Activity;

  const numericMatch = !isSkeleton ? insight.value.trim().match(NUMERIC_KPI_RE) : null;

  return (
    <motion.div
      className={`smart-insight-card ${isSkeleton ? "is-loading" : ""} ${
        !isSkeleton && onClick ? "smart-insight-card--clickable" : ""
      }`}
      style={{ "--insight-color": insight.color || "var(--accent)" } as CSSProperties}
      whileTap={!isSkeleton && onClick ? { scale: 0.985 } : undefined}
      transition={SPRING_TACTILE}
      onClick={!isSkeleton ? onClick : undefined}
      role={!isSkeleton && onClick ? "button" : undefined}
      tabIndex={!isSkeleton && onClick ? 0 : undefined}
      onKeyDown={
        !isSkeleton && onClick
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
    >
      <AnimatePresence mode="wait" initial={false}>
        {isSkeleton ? (
          <motion.div
            key="skeleton"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="sic-skeleton-wrap"
          >
            <SkeletonCard rows={2} />
          </motion.div>
        ) : (
          <motion.div
            key={insight.id}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="sic-inner"
          >
            <div className="sic-header">
              <span className="t-meta sic-title">[{insight.title}]</span>
              <Icon size={16} className="sic-icon" aria-hidden="true" />
            </div>
            <div className="sic-body">
              <div className="t-body sic-value">
                {numericMatch ? (
                  <OdometerNumber value={numericMatch[1]} suffix={numericMatch[2]} />
                ) : (
                  insight.value
                )}
              </div>
              <div className="t-meta sic-sub">{insight.subValue}</div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
