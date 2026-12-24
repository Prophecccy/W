import { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence } from "framer-motion";
import { RadialTimePicker } from "./RadialTimePicker";
import { playMechanicalClick } from "../../services/tactileAudioService";

interface TimeInputProps {
  value: string;
  onChange: (val: string) => void;
  id?: string;
}

interface PopoverPos {
  top: number;
  left: number;
  origin: string;
}

const GAP = 6;
const EST_W = 268;
const EST_H = 368;

export function TimeInput({ value, onChange, id }: TimeInputProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPos | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const calcPos = useCallback((pw = EST_W, ph = EST_H): PopoverPos | null => {
    if (!triggerRef.current) return null;
    const rect = triggerRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let top = rect.bottom + GAP;
    let left = rect.right - pw;
    let originY: "top" | "bottom" = "top";

    if (left < 8) left = Math.max(8, rect.left);
    if (left + pw > vw - 8) left = Math.max(8, vw - pw - 8);

    if (top + ph > vh - 8) {
      const aboveTop = rect.top - ph - GAP;
      if (aboveTop >= 8) {
        top = aboveTop;
        originY = "bottom";
      } else {
        top = Math.max(8, vh - ph - 8);
      }
    }

    if (top < 8) top = 8;

    return { top, left, origin: `${originY} right` };
  }, []);

  const handleToggle = () => {
    playMechanicalClick();
    if (open) {
      setOpen(false);
      return;
    }
    setPos(calcPos());
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open || !popoverRef.current) return;
    const popoverRect = popoverRef.current.getBoundingClientRect();
    const next = calcPos(popoverRect.width, popoverRect.height);
    if (!next) return;
    setPos((prev) =>
      prev && prev.top === next.top && prev.left === next.left && prev.origin === next.origin
        ? prev
        : next
    );
  }, [open, calcPos]);

  useEffect(() => {
    if (!open) return;
    const handler = () => {
      const rect = popoverRef.current?.getBoundingClientRect();
      const next = calcPos(rect?.width, rect?.height);
      if (next) {
        setPos((prev) =>
          prev && prev.top === next.top && prev.left === next.left && prev.origin === next.origin
            ? prev
            : next
        );
      }
    };
    window.addEventListener("scroll", handler, true);
    window.addEventListener("resize", handler);
    return () => {
      window.removeEventListener("scroll", handler, true);
      window.removeEventListener("resize", handler);
    };
  }, [open, calcPos]);

  const handleChange = (val: string) => {
    onChange(val);
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const handleClose = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`rtp-trigger t-data ${open ? "rtp-trigger--open" : ""}`}
        onClick={handleToggle}
        aria-label={`Select time, current value: ${value || "unset"}`}
      >
        {value || "--:--"}
      </button>

      {createPortal(
        <AnimatePresence>
          {open && pos && (
            <div
              ref={popoverRef}
              className="rtp-portal-popover"
              style={{ top: pos.top, left: pos.left }}
            >
              <RadialTimePicker
                value={value || "00:00"}
                onChange={handleChange}
                onClose={handleClose}
                triggerRef={triggerRef}
                origin={pos.origin}
              />
            </div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
}
