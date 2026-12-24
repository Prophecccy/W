import { ReactNode } from "react";
import "./EmptyState.css";

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

/**
 * Teaching empty state: explains why the area is empty and offers one clear next action.
 */
export function EmptyState({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  className = "",
}: EmptyStateProps) {
  return (
    <div className={`w-empty-state ${className}`} role="status">
      {icon && <div className="w-empty-state__icon" aria-hidden="true">{icon}</div>}
      <div className="w-empty-state__title t-label">{title}</div>
      {description && <p className="w-empty-state__desc t-body">{description}</p>}
      {actionLabel && onAction && (
        <button
          type="button"
          className="btn-action btn-action--secondary w-empty-state__cta"
          onClick={onAction}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
