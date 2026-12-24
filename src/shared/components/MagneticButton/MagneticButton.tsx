import { PointerEvent, ReactNode, useRef } from "react";

interface MagneticButtonProps {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
  title?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  /** Max outer translation in px (default 5px — restrained tactical pull) */
  strength?: number;
}

/**
 * Subtle cursor-tracking magnetic button for rare hero CTAs (desktop pointer only).
 * Zero React re-renders during pointer move; disabled on touch, low-graphics, and reduced motion.
 */
export function MagneticButton({
  children,
  className = "",
  onClick,
  disabled = false,
  type = "button",
  title,
  ariaLabel,
  ariaDescribedBy,
  strength = 5,
}: MagneticButtonProps) {
  const outerRef = useRef<HTMLButtonElement>(null);
  const innerRef = useRef<HTMLSpanElement>(null);

  const canMagnetize = (pointerType: string) => {
    if (disabled || pointerType !== "mouse") return false;
    if (typeof document !== "undefined" && document.body.classList.contains("low-graphics")) {
      return false;
    }
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return false;
    }
    return true;
  };

  const handleMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!canMagnetize(e.pointerType)) return;
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const rect = outer.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    outer.style.transform = `translate3d(${(nx * strength).toFixed(2)}px, ${(ny * strength).toFixed(2)}px, 0)`;
    inner.style.transform = `translate3d(${(nx * strength * 0.6).toFixed(2)}px, ${(ny * strength * 0.6).toFixed(2)}px, 0)`;
  };

  const handleReset = () => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (outer) outer.style.transform = "";
    if (inner) inner.style.transform = "";
  };

  return (
    <button
      ref={outerRef}
      type={type}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      onClick={onClick}
      onPointerMove={handleMove}
      onPointerLeave={handleReset}
      onPointerCancel={handleReset}
      onBlur={handleReset}
      className={`magnetic-btn ${className}`}
      style={{
        transition: "transform 0.22s cubic-bezier(0.16, 1, 0.3, 1)",
        willChange: "transform",
      }}
    >
      <span
        ref={innerRef}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "inherit",
          transition: "transform 0.22s cubic-bezier(0.16, 1, 0.3, 1)",
          willChange: "transform",
          pointerEvents: "none",
        }}
      >
        {children}
      </span>
    </button>
  );
}
