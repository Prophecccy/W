import {
  useState,
  useRef,
  useCallback,
  useEffect,
  type RefObject,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { motion } from "framer-motion";
import { OdometerNumber } from "../OdometerNumber/OdometerNumber";
import { ORIGIN_MENU_VARIANTS } from "../../constants/motion";
import { playMechanicalClick } from "../../services/tactileAudioService";
import "./RadialTimePicker.css";

interface RadialTimePickerProps {
  value: string; // "HH:MM"
  onChange: (val: string) => void;
  onClose: () => void;
  triggerRef?: RefObject<HTMLElement | null>;
  origin?: string;
}

type Mode = "HOURS" | "MINUTES";

const DIAL_SIZE = 220;
const CENTER = DIAL_SIZE / 2;
const OUTER_R = 82;
const INNER_R = 52;
const DOT_R = 14;

function angleFromCenter(dx: number, dy: number): number {
  let deg = Math.atan2(dy, dx) * (180 / Math.PI) + 90;
  if (deg < 0) deg += 360;
  return deg;
}

function polarToXY(angle: number, radius: number): { x: number; y: number } {
  const rad = ((angle - 90) * Math.PI) / 180;
  return {
    x: CENTER + radius * Math.cos(rad),
    y: CENTER + radius * Math.sin(rad),
  };
}

export function RadialTimePicker({
  value,
  onChange,
  onClose,
  triggerRef,
  origin = "top right",
}: RadialTimePickerProps) {
  const [hStr, mStr] = (value || "00:00").split(":");
  const parsedH = parseInt(hStr, 10);
  const parsedM = parseInt(mStr, 10);
  const clampH = (n: number) => (Number.isFinite(n) ? Math.min(23, Math.max(0, n)) : 0);
  const clampM = (n: number) => (Number.isFinite(n) ? Math.min(59, Math.max(0, n)) : 0);
  const initH = clampH(parsedH);
  const initM = clampM(parsedM);

  const [hours, setHours] = useState(initH);
  const [minutes, setMins] = useState(initM);
  const [mode, setMode] = useState<Mode>("HOURS");
  const [dragging, setDragging] = useState(false);

  const svgRef = useRef<SVGSVGElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  // Sync external value updates when not actively dragging
  useEffect(() => {
    if (dragging) return;
    const [nhStr, nmStr] = (value || "00:00").split(":");
    setHours(clampH(parseInt(nhStr, 10)));
    setMins(clampM(parseInt(nmStr, 10)));
  }, [value, dragging]);

  const switchMode = useCallback((next: Mode) => {
    setMode((prev) => {
      if (prev !== next) playMechanicalClick();
      return next;
    });
  }, []);

  const handleConfirm = useCallback(() => {
    playMechanicalClick();
    const h = String(hours).padStart(2, "0");
    const m = String(minutes).padStart(2, "0");
    onChange(`${h}:${m}`);
    onClose();
  }, [hours, minutes, onChange, onClose]);

  // Close on outside click (ignoring trigger button so click toggles cleanly) & Escape
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef?.current && triggerRef.current.contains(target)) {
        return;
      }
      if (overlayRef.current && !overlayRef.current.contains(target)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        playMechanicalClick();
        onClose();
      }
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [onClose, triggerRef]);

  const computeFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      if (!svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      const dx = clientX - (rect.left + CENTER * (rect.width / DIAL_SIZE));
      const dy = clientY - (rect.top + CENTER * (rect.height / DIAL_SIZE));
      const angle = angleFromCenter(dx, dy);

      if (mode === "HOURS") {
        const dist = Math.sqrt(dx * dx + dy * dy);
        const scaleFactor = rect.width / DIAL_SIZE;
        let h = Math.round(angle / 30) % 12;
        if (dist < (INNER_R + 18) * scaleFactor) {
          h = h === 0 ? 0 : h + 12;
        } else {
          h = h === 0 ? 12 : h;
        }
        setHours(h);
      } else {
        const snap = Math.round(angle / 6) % 60;
        setMins(snap < 0 ? snap + 60 : snap);
      }
    },
    [mode]
  );

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    computeFromPointer(e.clientX, e.clientY);
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragging) return;
    computeFromPointer(e.clientX, e.clientY);
  };

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
    if (mode === "HOURS") {
      switchMode("MINUTES");
    } else {
      handleConfirm();
    }
  };

  const onPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
  };

  const handleKeyAdjust = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowUp" || e.key === "ArrowRight") {
      e.preventDefault();
      playMechanicalClick();
      if (mode === "HOURS") {
        setHours((h) => (h + 1) % 24);
      } else {
        const step = e.shiftKey ? 5 : 1;
        setMins((m) => (m + step) % 60);
      }
    } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
      e.preventDefault();
      playMechanicalClick();
      if (mode === "HOURS") {
        setHours((h) => (h + 23) % 24);
      } else {
        const step = e.shiftKey ? 5 : 1;
        setMins((m) => (m + 60 - step) % 60);
      }
    } else if (e.key === "Enter" && e.target === e.currentTarget) {
      e.preventDefault();
      handleConfirm();
    }
  };

  type ClockNum = { label: string; value: number; x: number; y: number; ring: "outer" | "inner" };
  const clockNumbers: ClockNum[] = [];

  if (mode === "HOURS") {
    for (let i = 1; i <= 12; i++) {
      const { x, y } = polarToXY(i * 30, OUTER_R);
      clockNumbers.push({ label: String(i), value: i, x, y, ring: "outer" });
    }
    for (let i = 0; i <= 11; i++) {
      const v = i === 0 ? 0 : i + 12;
      const { x, y } = polarToXY((i === 0 ? 0 : i) * 30, INNER_R);
      clockNumbers.push({ label: i === 0 ? "00" : String(v), value: v, x, y, ring: "inner" });
    }
  } else {
    for (let i = 0; i < 12; i++) {
      const v = i * 5;
      const { x, y } = polarToXY(i * 30, OUTER_R);
      clockNumbers.push({ label: String(v).padStart(2, "0"), value: v, x, y, ring: "outer" });
    }
  }

  let handAngle: number;
  let handRadius: number;

  if (mode === "HOURS") {
    if (hours === 0 || (hours >= 13 && hours <= 23)) {
      const h = hours === 0 ? 0 : hours - 12;
      handAngle = h * 30;
      handRadius = INNER_R;
    } else {
      handAngle = hours * 30;
      handRadius = OUTER_R;
    }
  } else {
    handAngle = (minutes / 60) * 360;
    handRadius = OUTER_R;
  }

  const handTip = polarToXY(handAngle, handRadius);
  const handMid = polarToXY(handAngle, handRadius - DOT_R);
  const readoutH = String(hours).padStart(2, "0");
  const readoutM = String(minutes).padStart(2, "0");

  return (
    <motion.div
      ref={overlayRef}
      role="dialog"
      aria-label="Time picker"
      className="rtp-overlay"
      style={{ transformOrigin: origin }}
      variants={ORIGIN_MENU_VARIANTS}
      initial="hidden"
      animate="visible"
      exit="exit"
      onKeyDown={handleKeyAdjust}
    >
      {/* ── Step Indicator ─────────────────────────────────────────────── */}
      <div className="rtp-steps" aria-live="polite">
        <span className={mode === "HOURS" ? "rtp-step--active" : ""}>1/2 HRS</span>
        <span aria-hidden="true">→</span>
        <span className={mode === "MINUTES" ? "rtp-step--active" : ""}>2/2 MIN</span>
      </div>

      {/* ── Digital Readout ─────────────────────────────────────────────── */}
      <div className="rtp-readout">
        <button
          type="button"
          aria-pressed={mode === "HOURS"}
          aria-label={`Select hours, currently ${readoutH}. Use arrow keys to adjust.`}
          className={`rtp-readout__seg ${mode === "HOURS" ? "rtp-readout__seg--active" : ""}`}
          onClick={() => switchMode("HOURS")}
        >
          <OdometerNumber value={readoutH} instant={dragging} />
        </button>
        <span className="rtp-readout__colon" aria-hidden="true">:</span>
        <button
          type="button"
          aria-pressed={mode === "MINUTES"}
          aria-label={`Select minutes, currently ${readoutM}. Use arrow keys to adjust.`}
          className={`rtp-readout__seg ${mode === "MINUTES" ? "rtp-readout__seg--active" : ""}`}
          onClick={() => switchMode("MINUTES")}
        >
          <OdometerNumber value={readoutM} instant={dragging} />
        </button>
        <span className="rtp-readout__label t-label">
          {mode === "HOURS" ? "HRS" : "MIN"}
        </span>
      </div>

      {/* ── Clock Face ──────────────────────────────────────────────────── */}
      <div className="rtp-dial-wrap">
        <svg
          ref={svgRef}
          className="rtp-dial"
          viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onLostPointerCapture={() => setDragging(false)}
          style={{ cursor: dragging ? "crosshair" : "pointer", touchAction: "none" }}
          aria-label={`Radial clock dial for ${mode.toLowerCase()}`}
        >
          <circle cx={CENTER} cy={CENTER} r={OUTER_R} className="rtp-track" />
          {mode === "HOURS" && (
            <circle cx={CENTER} cy={CENTER} r={INNER_R} className="rtp-track rtp-track--inner" />
          )}
          <circle cx={CENTER} cy={CENTER} r={3} className="rtp-pivot" />
          <line x1={CENTER} y1={CENTER} x2={handMid.x} y2={handMid.y} className="rtp-hand" />
          <circle cx={handTip.x} cy={handTip.y} r={DOT_R} className="rtp-hand-dot" />
          {clockNumbers.map((n) => {
            const isSelected = mode === "HOURS" ? n.value === hours : n.value === minutes;
            return (
              <text
                key={`${n.ring}-${n.value}`}
                x={n.x}
                y={n.y}
                className={`rtp-num ${n.ring === "inner" ? "rtp-num--inner" : ""} ${
                  isSelected ? "rtp-num--selected" : ""
                }`}
                dominantBaseline="central"
                textAnchor="middle"
              >
                {n.label}
              </text>
            );
          })}
        </svg>
      </div>

      {/* ── Footer Actions ───────────────────────────────────────────────── */}
      <div className="rtp-actions">
        <button
          type="button"
          className="rtp-btn rtp-btn--cancel"
          onClick={() => {
            playMechanicalClick();
            onClose();
          }}
        >
          CANCEL
        </button>
        <button type="button" className="rtp-btn rtp-btn--confirm" onClick={handleConfirm}>
          SET TIME
        </button>
      </div>
    </motion.div>
  );
}
