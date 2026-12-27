import "./Skeleton.css";

interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  radius?: string | number;
  className?: string;
}

/**
 * Ghost-elevated shimmer placeholder. Respects body.low-graphics and reduced-motion.
 */
export function Skeleton({
  width = "100%",
  height = 16,
  radius = 4,
  className = "",
}: SkeletonProps) {
  return (
    <span
      aria-hidden="true"
      className={`w-skeleton ${className}`}
      style={{
        width,
        height,
        borderRadius: radius,
      }}
    />
  );
}

interface SkeletonCardProps {
  rows?: number;
  height?: number;
  className?: string;
}

export function SkeletonCard({ rows = 2, height, className = "" }: SkeletonCardProps) {
  return (
    <div
      role="status"
      className={`w-skeleton-card ${className}`}
      aria-busy="true"
      aria-label="Loading content"
      style={height ? { minHeight: height } : undefined}
    >
      <Skeleton width="42%" height={10} />
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} width={i === rows - 1 ? "68%" : "94%"} height={12} />
      ))}
    </div>
  );
}
