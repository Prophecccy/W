import { useEffect, useRef } from "react";
import { playMechanicalClick, playSubtleThud } from "../../services/tactileAudioService";
import "./TactileToggle.css";

interface TactileToggleProps {
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  ariaLabel: string;
  className?: string;
  /** Play subtle mechanical audio haptics on toggle (default true) */
  sound?: boolean;
}

/**
 * Accessible switch whose knob stretches horizontally mid-slide (toggle squash)
 * and settles back round, using GPU transforms only.
 */
export function TactileToggle({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
  className = "",
  sound = true,
}: TactileToggleProps) {
  const knobRef = useRef<HTMLSpanElement>(null);
  const prevCheckedRef = useRef<boolean>(checked);

  useEffect(() => {
    if (prevCheckedRef.current === checked) {
      return;
    }
    prevCheckedRef.current = checked;
    const el = knobRef.current;
    if (!el) return;
    el.classList.remove("tactile-toggle__knob--squash");
    // Restart animation cleanly for rapid toggles
    void el.offsetWidth;
    el.classList.add("tactile-toggle__knob--squash");
  }, [checked]);

  const handleClick = () => {
    if (disabled) return;
    if (sound) {
      if (checked) playSubtleThud();
      else playMechanicalClick();
    }
    onChange();
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={handleClick}
      className={`tactile-toggle ${checked ? "tactile-toggle--on" : ""} ${className}`}
    >
      <span
        ref={knobRef}
        className="tactile-toggle__knob"
        onAnimationEnd={(e) => e.currentTarget.classList.remove("tactile-toggle__knob--squash")}
      />
    </button>
  );
}
